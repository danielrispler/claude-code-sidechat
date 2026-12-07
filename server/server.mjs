// sidechat server: one per Claude Code session, started by hooks/register.ts
// on the first /sidechat. Serves the UI on 127.0.0.1, streams answers over SSE,
// calls OpenAI-compatible APIs directly (a plain model call: no tools, no files),
// and asks the mod (over stdout) for Claude calls. Exits with its session.
// The session's data and work live in its attachment (attachment.mjs); what
// the OS user shares lives in the user scope (user-scope.mjs).

import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApple } from './apple.mjs'
import { createAttachment } from './attachment.mjs'
import { profileStore, validEndpoint } from './profile-store.mjs'
import { validApiKey } from './openai.mjs'
import { configDir, killTree, launch, launchCommands, spawnHelper, tempDir } from './platform.mjs'
import { createUserScope } from './user-scope.mjs'

const arg = name => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
const UI = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ui.html'), 'utf8')
const TOKEN = randomBytes(16).toString('hex')
const CONFIG_DIR = process.env.SIDECHAT_CONFIG ?? configDir()
const PING_MS = 2000

// Only the log lives on disk; a fresh folder per server, so two never collide.
const DIR = mkdtempSync(join(process.env.SIDECHAT_TMP ?? tempDir(), 'sidechat-'))
const log = line => { try { appendFileSync(join(DIR, 'server.log'), `${new Date().toISOString()} ${line}\n`) } catch {} }

const store = profileStore(CONFIG_DIR)
const stored = store.settings()
const user = createUserScope({ store, stored, log })

const clients = new Set()
const helpers = new Set() // child processes the server owns; each dies with it, tree and all

// ---- SSE -------------------------------------------------------------------
const send = (event, data) => {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const res of clients) {
    if (res.destroyed) clients.delete(res)
    else res.write(frame)
  }
}
setInterval(() => {
  if (clients.size) {
    try { user.refresh() } catch { /* The next request retries reading the config. */ }
  }
}, 1000).unref()
// Prunes dead connections, so a closed window stops auto-translate.
setInterval(() => send('ping', {}), 15_000).unref()

// ---- lifetime ------------------------------------------------------------
// Starts a helper the server owns, killed (tree and all) when the server exits.
function startHelper(command, args, options) {
  const child = spawnHelper(command, args, options)
  helpers.add(child)
  child.on('error', err => log(`helper ${command} failed: ${err}`))
  // What it left running dies now, and the entry goes: once the group is empty its pid may be reused.
  child.on('exit', () => void killTree(child).finally(() => helpers.delete(child)))
  return child
}
const apple = createApple({ start: startHelper, log })

// The one terminal attachment this server has. Its model commands go to the mod over stdout.
const attachment = createAttachment({
  user, session: arg('session') ?? 'dev', cwd: arg('cwd') ?? process.cwd(), defaults: stored, dir: DIR,
  send, isWatched: () => clients.size > 0,
  deliver: command => process.stdout.write(`${JSON.stringify(command)}\n`),
  startHelper, apple, log,
})

// ---- HTTP ----------------------------------------------------------------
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

const browserSecret = randomBytes(32).toString('hex')
const launchCodes = new Map()
const modPosts = new Set(['/launch-code', '/open', '/shutdown', '/transcript', '/mirror', '/model-result', '/reset'])
const browserPosts = new Set(['/ask', '/investigate', '/cancel', '/settings', '/translate', '/new-chat', '/profiles', '/models'])

function launchUrl(base) {
  const code = randomBytes(32).toString('hex')
  launchCodes.set(code, Date.now() + 60_000)
  setTimeout(() => launchCodes.delete(code), 60_000).unref()
  return `${base}/?code=${code}`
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
    if (code !== null) {
      const expires = launchCodes.get(code)
      if (!launchCodes.delete(code) || expires <= Date.now()) return forbidden()
      res.setHeader('set-cookie', `${cookie}; Path=/; HttpOnly; SameSite=Lax`)
    } else if (!hasCookie) return forbidden()
    const nonce = randomBytes(16).toString('base64')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
    })
    res.end(UI.replaceAll('__NONCE__', nonce).replaceAll('__TITLE__', () => escapeHtml(attachment.title())))
    return
  }
  if (req.method === 'GET' && url.pathname === '/events') {
    if (!hasCookie) return forbidden()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    try { user.refresh() } catch { return res.end() }
    clients.add(res)
    attachment.windowOpened()
    res.write(`event: snapshot\ndata: ${JSON.stringify(attachment.snapshot())}\n\n`)
    req.on('close', () => clients.delete(res))
    return
  }
  if (req.method !== 'POST') { res.writeHead(404).end(); return }

  if (modPosts.has(url.pathname)) {
    if (req.headers['x-sidechat-token'] !== TOKEN) return forbidden()
  } else if (browserPosts.has(url.pathname)) {
    const sameOrigin = req.headers.origin === undefined ? req.headers['sec-fetch-site'] === 'same-origin' : req.headers.origin === base
    if (!hasCookie || !sameOrigin) return forbidden()
  } else { res.writeHead(404).end(); return }

  const body = await readJson(req)
  if (browserPosts.has(url.pathname)) {
    try { user.refresh() } catch { return res.writeHead(503).end() }
  }
  let result
  switch (url.pathname) {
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
    case '/translate': result = attachment.translate(body); break
    case '/investigate': result = attachment.investigate(body); break
    case '/ask': result = attachment.ask(body); break
    case '/cancel': result = attachment.cancel(body); break
    case '/settings': result = attachment.updateSettings(body); break
    case '/new-chat':
    case '/reset': result = attachment.newThread(); break
    case '/model-result': attachment.receiveModelResult(body); break
    case '/launch-code':
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end(launchUrl(base))
      return
    case '/open': {
      // One window per session: a connected one is never duplicated.
      let state = 'failed'
      if ([...clients].some(c => !c.destroyed)) state = 'already-open'
      else for (const cmd of launchCommands(launchUrl(base))) if (await launch(cmd)) { state = cmd.kind; break }
      log(`open: ${state}`)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ state, url: base }))
      return
    }
    case '/shutdown':
      res.writeHead(204).end()
      shutdown()
      return
    default:
      res.writeHead(404).end()
      return
  }
  if (typeof result === 'number') return res.writeHead(result).end()
  if (result?.json) return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(result.json))
  res.writeHead(204).end()
})

let isShuttingDown = false
async function shutdown() {
  if (isShuttingDown) return
  isShuttingDown = true
  for (const res of clients) res.end()
  server.close()
  await Promise.all([...helpers].map(killTree))
  try { rmSync(DIR, { recursive: true, force: true }) } catch {}
  process.exit(0)
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, shutdown)
// The mod's spawn gives no stdin (SPEC: Further Notes), so the parent's death
// shows on stdout instead: a write to the closed pipe fails, and the server exits.
process.stdout.on('error', shutdown)
setInterval(() => process.stdout.write(`${JSON.stringify({ type: 'ping' })}\n`), PING_MS).unref()

server.listen(0, '127.0.0.1', () => {
  port = server.address().port
  process.stdout.write(`${JSON.stringify({ type: 'ready', url: `http://127.0.0.1:${port}`, token: TOKEN })}\n`)
})
// Tests stand a stub in for the helpers (Apple, CLI engines, Investigate) until those land.
if (process.env.SIDECHAT_STUB_HELPER) startHelper(process.execPath, [process.env.SIDECHAT_STUB_HELPER], { stdio: 'ignore' })
