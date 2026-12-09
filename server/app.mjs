// The window's local HTTP server, run inside the user's daemon (SPEC #19):
// one per daemon, serving every joined terminal's session tab on 127.0.0.1.
// It streams every tab to the window over one SSE stream, calls
// OpenAI-compatible APIs directly (a plain model call: no tools, no files),
// and hands each attachment's Claude calls to that terminal's bridge, which
// long-polls for them. Through the same bridge it delivers an approved Send,
// the one write to the main session (ADR 0001). Each session's data and work
// live in its attachment (attachment.mjs); what the OS user shares lives in
// the user scope (user-scope.mjs).
//
// Credentials: the browser holds a cookie got through a single-use launch
// code; each attachment holds its own token (the `x-sidechat-token` header),
// which reaches only that attachment's routes and commands. Browser writes
// name their tab (`?tab=`); a tab id is an address, not a credential.

import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApple } from './apple.mjs'
import { createAttachment } from './attachment.mjs'
import { profileStore, validEndpoint } from './profile-store.mjs'
import { validApiKey } from './openai.mjs'
import { configDir, launch, launchCommands, tempDir } from './platform.mjs'
import { labelSpaces, sessionLabels } from './space.mjs'
import { createUserScope } from './user-scope.mjs'

const UI = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ui.html'), 'utf8')
const POLL_MS = 20_000 // the longest a bridge's command poll is held open
// The longest a launch holds the next one while its window connects; tests shorten it.
const LAUNCH_WAIT_MS = Number(process.env.SIDECHAT_LAUNCH_WAIT_MS) || 10_000

const readJson = req =>
  new Promise(resolve => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', c => {
      body += c
      if (body.length > 20_000_000) req.destroy()
    })
    // Always an object: `null` or a bare value from a caller reads as an empty body.
    req.on('end', () => { try { const v = JSON.parse(body || '{}'); resolve(v && typeof v === 'object' ? v : {}) } catch { resolve({}) } })
  })

const escapeHtml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

const modPosts = new Set(['/launch-code', '/open', '/end', '/transcript', '/mirror', '/session', '/turn', '/boundary', '/send-result', '/model-result', '/reset', '/commands'])
const tabPosts = new Set(['/ask', '/investigate', '/cancel', '/settings', '/translate', '/send-draft', '/send-approve', '/send-cancel', '/send-resend', '/send-discard', '/new-chat', '/dismiss'])
const userPosts = new Set(['/profiles', '/models', '/view'])
// Tab posts a Reconnecting tab refuses: they start a Send it could not deliver.
const livePosts = new Set(['/send-draft', '/send-approve', '/send-resend'])

// Resolves { url, attach, setLive, detach, close } once it listens. `startHelper`
// spawns a child the daemon owns; `onEnd(tab, why)` is told when a terminal
// ends its attachment (POST /end) or the window dismisses a live one, so the
// daemon ends it (its bridge goes) and detaches it.
export async function startApp({ startHelper, onEnd }) {
  // Only the log lives on disk; a fresh folder per daemon, so two never collide.
  const dir = mkdtempSync(join(process.env.SIDECHAT_TMP ?? tempDir(), 'sidechat-'))
  const log = line => { try { appendFileSync(join(dir, 'server.log'), `${new Date().toISOString()} ${line}\n`) } catch {} }
  const store = profileStore(process.env.SIDECHAT_CONFIG ?? configDir())
  const user = createUserScope({ store, stored: store.settings(), log })
  const apple = createApple({ start: startHelper, log })

  // Each open window stream, with what that window last said it shows: the
  // selected `tab` and whether the page is `visible` (`n` orders its reports).
  // Until it says, it shows nothing.
  const clients = new Map() // res -> { stream, tab, visible, n }
  // tab id -> { tab, token, attachment, outbox, seq, poll, isLive, isWatched, isEnded }.
  // An ended tab stays, read-only and never watched, until it is dismissed or the daemon exits.
  const tabs = new Map()
  const byToken = new Map()

  const broadcast = text => {
    let isPruned = false
    for (const res of clients.keys()) {
      if (res.destroyed) { clients.delete(res); isPruned = true }
      else res.write(text)
    }
    if (isPruned) rewatch()
  }

  // ---- watching: auto-mirror only in the selected visible tab --------------
  // A tab is watched while it is live and some window shows it selected and
  // visible; losing keyboard focus is not reported, so it changes nothing. A
  // tab that stops being watched (switch, hide, close, stream loss,
  // Reconnecting, Ended) pauses: its queued automatic calls never go out.
  const isWatched = entry => entry.isLive && !entry.isEnded && [...clients].some(([res, v]) => !res.destroyed && v.visible && v.tab === entry.tab)
  function rewatch() {
    for (const entry of tabs.values()) {
      const now = isWatched(entry)
      if (entry.isWatched && !now) entry.attachment.pause()
      entry.isWatched = now
    }
  }
  // Each tab with its space ({ id, label }) and session label, once its directory is looked up.
  const labels = sessionLabels()
  const tabList = () => {
    const entries = [...tabs.values()]
    const spaces = [...new Map(entries.map(e => e.attachment.space()).filter(Boolean).map(s => [s.id, s])).values()]
    const names = new Map(labelSpaces(spaces).map((label, i) => [spaces[i].id, label]))
    return entries.map(e => {
      const space = e.attachment.space()
      const entry = { tab: e.tab, title: e.attachment.title(), state: e.isEnded ? 'ended' : e.isLive ? 'live' : 'reconnecting' }
      if (!space) return entry
      return {
        ...entry, space: { id: space.id, label: names.get(space.id) }, label: labels.label(e.tab),
        keyedLabel: space.branch ? undefined : labels.keyedLabel(e.tab),
      }
    })
  }
  setInterval(() => {
    if (clients.size) {
      try { user.refresh() } catch { /* The next request retries reading the config. */ }
    }
  }, 1000).unref()
  // Prunes dead connections, so a closed window stops auto-translate.
  setInterval(() => broadcast(frame('ping', {})), 15_000).unref()

  // ---- commands: the bridge's long poll ------------------------------------
  // Each command waits in its attachment's outbox, numbered, until a poll
  // acknowledges it (`after`): a poll whose answer was lost gets it again,
  // and the bridge prints each number once. While its attachment is
  // Reconnecting, dispatch pauses: commands wait in the outbox.
  const answerPoll = entry => {
    const poll = entry.poll
    if (!poll) return
    entry.poll = undefined
    clearTimeout(poll.timer)
    poll.res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ commands: entry.isLive ? entry.outbox : [] }))
  }
  function poll(entry, body, res) {
    const after = Number.isSafeInteger(body.after) ? body.after : 0
    entry.outbox = entry.outbox.filter(c => c.seq > after)
    answerPoll(entry) // a newer poll replaces one still held
    entry.poll = { res, timer: setTimeout(() => answerPoll(entry), Math.min(Number(body.waitMs) || POLL_MS, POLL_MS)) }
    res.on('close', () => { if (entry.poll?.res === res) { clearTimeout(entry.poll.timer); entry.poll = undefined } })
    if (entry.outbox.length && entry.isLive) answerPoll(entry)
  }

  // ---- attachments ---------------------------------------------------------
  // `env` is the terminal's PATH and Claude config folder, for its helpers.
  function attach({ session, cwd, env }) {
    const entry = { tab: randomBytes(16).toString('hex'), token: randomBytes(32).toString('hex'), outbox: [], seq: 0, poll: undefined, isLive: true, isWatched: false }
    entry.attachment = createAttachment({
      // The saved defaults as they are now: each join snapshots them.
      user, session, cwd, env, token: entry.token, defaults: store.settings(), dir,
      send: (event, data) => broadcast(frame(event, { tab: entry.tab, data })),
      // A Reconnecting attachment starts no automatic work.
      isWatched: () => isWatched(entry),
      isLive: () => entry.isLive && !entry.isEnded,
      deliver: command => {
        entry.outbox.push({ seq: ++entry.seq, command })
        if (entry.isLive) answerPoll(entry)
      },
      startHelper, apple, log,
      // A new directory or branch: the tab may change space and label.
      moved: () => {
        if (!tabs.has(entry.tab)) return
        const space = entry.attachment.space()
        labels.set(entry.tab, space.id, space.branch)
        broadcast(frame('tabs', tabList()))
      },
    })
    tabs.set(entry.tab, entry)
    byToken.set(entry.token, entry)
    broadcast(frame('tabs', tabList()))
    broadcast(frame('snapshot', { tab: entry.tab, data: entry.attachment.snapshot() }))
    log(`attached, ${tabs.size} now`)
    return { tab: entry.tab, token: entry.token }
  }

  // Reconnecting (not live) or back: the window shows it, and held commands go out.
  function setLive(tab, isLive, { resumed = false } = {}) {
    const entry = tabs.get(tab)
    if (!entry || (entry.isLive === isLive && !resumed)) return
    if (entry.isLive !== isLive) {
      entry.isLive = isLive
      rewatch()
      broadcast(frame('tabs', tabList()))
    }
    if (isLive) {
      entry.attachment.reconnected()
      if (entry.outbox.length) answerPoll(entry)
    }
  }

  // Ends one attachment: its credential stops working at once, then its work
  // is cancelled and its helpers die. Its tab stays Ended, its timeline
  // readable and its actions refused, until it is dismissed. Idempotent.
  async function detach(tab) {
    const entry = tabs.get(tab)
    if (!entry || entry.isEnded) return
    entry.isEnded = true
    rewatch()
    byToken.delete(entry.token)
    if (entry.poll) { clearTimeout(entry.poll.timer); entry.poll.res.writeHead(410).end(); entry.poll = undefined }
    await entry.attachment.close()
    if (entry.isDismissed) remove(entry)
    else broadcast(frame('tabs', tabList()))
    log(`detached, ${[...tabs.values()].filter(e => !e.isEnded).length} left`)
  }

  // A dismissed tab goes, history and all; the window selects its nearest sibling.
  function remove(entry) {
    if (tabs.get(entry.tab) !== entry) return
    tabs.delete(entry.tab)
    labels.remove(entry.tab)
    broadcast(frame('tabs', tabList()))
  }

  // ---- HTTP ----------------------------------------------------------------
  const browserSecret = randomBytes(32).toString('hex')
  const launchCodes = new Map() // code -> { expires, tab }
  function launchUrl(base, tab) {
    const code = randomBytes(32).toString('hex')
    launchCodes.set(code, { expires: Date.now() + 60_000, tab })
    setTimeout(() => launchCodes.delete(code), 60_000).unref()
    return `${base}/?code=${code}`
  }

  // One window: a connected one is never duplicated, and the caller's tab is
  // selected in it (`select`); the OS focus stays where the developer put it.
  // Launches take turns: one that started a browser holds the next caller
  // until its window connects or the wait runs out.
  const isOpen = () => [...clients.keys()].some(c => !c.destroyed)
  let launching // settles when the launched window connects, or the wait is over
  let connected = () => {}
  async function open(entry, base) {
    while (launching) await launching
    if (isOpen()) {
      broadcast(frame('select', { tab: entry.tab }))
      return 'already-open'
    }
    const { promise, resolve } = Promise.withResolvers()
    let timer
    const settle = () => {
      clearTimeout(timer)
      if (launching === promise) { launching = undefined; connected = () => {} }
      resolve()
    }
    launching = promise
    connected = settle
    let state = 'failed'
    for (const cmd of launchCommands(launchUrl(base, entry.tab))) if (await launch(cmd)) { state = cmd.kind; break }
    if (state === 'failed') settle()
    else if (launching === promise) timer = setTimeout(settle, LAUNCH_WAIT_MS)
    return state
  }

  let port = 0
  const server = createServer(async (req, res) => {
    // Defense against DNS rebinding: only our own address.
    if (req.headers.host !== `127.0.0.1:${port}`) { res.writeHead(403).end('forbidden'); return }
    const base = `http://127.0.0.1:${port}`
    const url = new URL(req.url, base)
    const cookie = `sidechat_${port}=${browserSecret}`
    const hasCookie = req.headers.cookie?.split(';').some(part => part.trim() === cookie)
    const forbidden = () => res.writeHead(403).end('forbidden')

    if (req.method === 'GET' && url.pathname === '/') {
      const code = url.searchParams.get('code')
      let tab = ''
      if (code !== null) {
        const launched = launchCodes.get(code)
        if (!launchCodes.delete(code) || launched.expires <= Date.now()) return forbidden()
        tab = tabs.has(launched.tab) ? launched.tab : ''
        res.setHeader('set-cookie', `${cookie}; Path=/; HttpOnly; SameSite=Lax`)
      } else if (!hasCookie) return forbidden()
      const nonce = randomBytes(16).toString('base64')
      const title = tabs.get(tab)?.attachment.title() ?? [...tabs.values()].at(-1)?.attachment.title() ?? 'sidechat'
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
      })
      res.end(UI.replaceAll('__NONCE__', nonce).replaceAll('__TAB__', tab).replaceAll('__TITLE__', () => escapeHtml(title)))
      return
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      if (!hasCookie) return forbidden()
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
      try { user.refresh() } catch { return res.end() }
      // The window names this stream when it reports what it shows (POST /view).
      const stream = randomBytes(16).toString('hex')
      clients.set(res, { stream, tab: '', visible: false, n: 0 })
      res.write(frame('hello', { stream }))
      res.write(frame('tabs', tabList()))
      for (const entry of tabs.values()) {
        if (!entry.isEnded) entry.attachment.windowOpened()
        res.write(frame('snapshot', { tab: entry.tab, data: entry.attachment.snapshot() }))
      }
      req.on('close', () => { clients.delete(res); rewatch() })
      connected()
      return
    }
    if (req.method !== 'POST') { res.writeHead(404).end(); return }

    let entry
    if (modPosts.has(url.pathname)) {
      entry = byToken.get(req.headers['x-sidechat-token'])
      if (!entry) return forbidden()
    } else if (tabPosts.has(url.pathname) || userPosts.has(url.pathname)) {
      const sameOrigin = req.headers.origin === undefined ? req.headers['sec-fetch-site'] === 'same-origin' : req.headers.origin === base
      if (!hasCookie || !sameOrigin) return forbidden()
      if (tabPosts.has(url.pathname)) {
        entry = tabs.get(url.searchParams.get('tab'))
        if (!entry) { res.writeHead(404).end(); return }
        if (entry.isEnded && !['/dismiss', '/send-discard'].includes(url.pathname)) { res.writeHead(410).end(); return }
        if (!entry.isLive && livePosts.has(url.pathname)) { res.writeHead(409).end(); return }
      }
    } else { res.writeHead(404).end(); return }

    const body = await readJson(req)
    // A view report never waits on the config: a hide must always land.
    if (!modPosts.has(url.pathname) && url.pathname !== '/view') {
      try { user.refresh() } catch { return res.writeHead(503).end() }
    }
    const attachment = entry?.attachment
    let result
    switch (url.pathname) {
      case '/commands': return poll(entry, body, res)
      // What a window shows: its selected tab and whether the page is visible. A report older than one already taken is ignored.
      case '/view': {
        const view = [...clients.values()].find(v => v.stream === body.stream)
        if (!view || typeof body.stream !== 'string') return res.writeHead(404).end()
        if (typeof body.tab !== 'string' || typeof body.visible !== 'boolean' || !Number.isSafeInteger(body.n)) return res.writeHead(400).end()
        if (body.n > view.n) {
          Object.assign(view, { tab: body.tab, visible: body.visible, n: body.n })
          rewatch()
        }
        return res.writeHead(204).end()
      }
      case '/profiles': {
        try {
          const status = store.saveProfile(body, user.reserved())
          if (status === 204) user.refresh()
          return res.writeHead(status).end()
        } catch { return res.writeHead(503).end() }
      }
      case '/models': {
        if (!validEndpoint(body.baseUrl)) return res.writeHead(400).end()
        if (body.id !== undefined && typeof body.id !== 'string') return res.writeHead(400).end()
        const p = Object.hasOwn(user.profiles, body.id) ? user.profiles[body.id] : undefined
        const key = body.key !== undefined ? body.key : (p && p.baseUrl === body.baseUrl && p.revision === body.revision ? p.key : undefined)
        if (!validApiKey(key)) return res.writeHead(400).end()
        try {
          const upstream = await fetch(body.baseUrl.replace(/\/+$/, '') + '/models', {
            headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: 'error', signal: AbortSignal.timeout(5000),
          })
          if (!upstream.ok) { await upstream.body?.cancel(); return res.writeHead(502).end() }
          const { data } = await upstream.json()
          const models = data.map(m => m.id).filter(id => typeof id === 'string' && (!key || !id.includes(key)))
          return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(models))
        } catch { return res.writeHead(502).end() }
      }
      case '/transcript': result = attachment.receiveTranscript(body); break
      case '/mirror': result = attachment.receiveMirror(body); break
      case '/session': result = attachment.observe(body); break
      case '/turn': result = attachment.reportTurn(body); break
      case '/boundary': result = attachment.boundary(body); break
      case '/translate': result = attachment.translate(body); break
      case '/send-draft': result = await attachment.reviewSend(body); break
      case '/send-cancel': result = attachment.cancelSend(body); break
      case '/send-resend': result = attachment.resend(body); break
      case '/send-discard': result = attachment.discardSend(body); break
      case '/send-approve': result = attachment.approveSend(body); break
      case '/investigate': result = attachment.investigate(body); break
      case '/ask': result = attachment.ask(body); break
      case '/cancel': result = attachment.cancel(body); break
      case '/settings': result = attachment.updateSettings(body); break
      case '/new-chat':
      case '/reset': result = attachment.newThread(); break
      // Only the attachment that issued a call takes its result, and only once.
      case '/send-result': result = attachment.receiveSendResult(body); break
      case '/model-result': result = attachment.receiveModelResult(body) ? undefined : 409; break
      case '/launch-code':
        res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(launchUrl(base, entry.tab))
        return
      case '/open': {
        const state = await open(entry, base)
        log(`open: ${state}`)
        await attachment.located()
        const shown = tabList().find(e => e.tab === entry.tab)
        const selected = shown?.space && { space: shown.space.label, label: shown.label }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ state, url: base, ...(selected && { selected }) }))
        return
      }
      case '/end':
        res.writeHead(204).end()
        onEnd(entry.tab, 'terminal ended')
        return
      // An ended tab goes at once. A live one (the window confirmed it) is
      // ended first: its credential revoked, its work cancelled, its terminal
      // told; the terminal itself keeps running and may join again.
      case '/dismiss':
        res.writeHead(204).end()
        entry.isDismissed = true
        if (entry.isEnded) remove(entry)
        else onEnd(entry.tab, 'dismissed')
        return
      default:
        res.writeHead(404).end()
        return
    }
    if (typeof result === 'number') return res.writeHead(result).end()
    if (result?.json) return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(result.json))
    res.writeHead(204).end()
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port

  return {
    url: `http://127.0.0.1:${port}`,
    attach,
    setLive,
    detach,
    // Ends every stream with the final `shutdown` event, so the window keeps
    // what it shows read-only rather than taking a lost stream for an exit, and
    // removes the temp folder; the daemon kills the helpers. Settles once each
    // stream has flushed, or after a moment.
    async close() {
      const flushed = [...clients.keys()].filter(res => !res.destroyed).map(res => new Promise(resolve => {
        res.on('close', resolve)
        res.end(frame('shutdown', {}), resolve)
      }))
      await Promise.race([Promise.all(flushed), new Promise(resolve => setTimeout(resolve, 500))])
      server.close()
      server.closeAllConnections?.()
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    },
  }
}
