// Two terminals joined to one daemon (SPEC #19: Routing and retries), through
// the production bridge, daemon and HTTP/SSE with independently killable
// parents: each keeps its own commands, results and credentials.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bootstrapSecret, handshake, paths } from '../server/discovery.mjs'
import { isAlive, terminals } from './clients.mjs'

const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 50)) }
  return false
}

// Terminals A and B joined, one after the other, each with its own session id,
// under the saved defaults `settings`.
async function joinTwo(t, settings) {
  const folder = mkdtempSync(join(tmpdir(), 'sc-cwd-'))
  if (settings) {
    mkdirSync(join(t.tmp, 'config'), { recursive: true })
    writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify(settings))
  }
  const a = await t.start({}, ['--session', 'session-a', '--cwd', folder])
  const b = await t.start({}, ['--session', 'session-b', '--cwd', folder])
  assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
  assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
  return [a, b]
}

const modPost = (c, path, body = {}) =>
  fetch(`${c.result.url}${path}`, { method: 'POST', headers: { 'x-sidechat-token': c.result.token }, body: JSON.stringify(body) })

// The browser's cookie, from a launch code the terminal `c` asked for. The page names c's tab.
async function cookieOf(c) {
  const url = await (await modPost(c, '/launch-code')).text()
  const page = await fetch(url)
  assert.equal(page.status, 200)
  assert.match(await page.text(), new RegExp(`let tab = '${c.result.tab}'`), 'the window opens on the tab that launched it')
  return page.headers.get('set-cookie').split(';')[0]
}

// An open window: every SSE frame as it arrives. `tab(id)` is that tab's frames, unwrapped.
async function openWindow(url, cookie) {
  const res = await fetch(`${url}/events`, { headers: { cookie } })
  assert.equal(res.status, 200)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; text += decoder.decode(value, { stream: true }) } } catch {} })()
  const frames = () => text.split('\n\n').slice(0, -1).filter(f => f.startsWith('event:')).map(f => ({ event: f.match(/^event: (.*)/)[1], data: JSON.parse(f.match(/\ndata: (.*)/)[1]) }))
  const tab = id => frames().filter(f => f.data?.tab === id).map(f => ({ event: f.event, data: f.data.data }))
  return { frames, tab, raw: () => text, snapshot: id => tab(id).filter(f => f.event === 'snapshot').at(-1)?.data, close: () => reader.cancel() }
}
const prompt = (uuid, text) => ({ kind: 'prompt', uuid, index: 0, text })

test('two terminals share one window, each with its own credential, and each tab holds only its own session', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    assert.equal(a.result.url, b.result.url, 'one window server')
    assert.match(a.result.token, /^[0-9a-f]{64}$/)
    assert.notEqual(a.result.token, b.result.token, 'a credential per attachment')
    assert.notEqual(a.result.tab, b.result.tab)
    assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [prompt('pa', 'GOAL-A')], isOpening: true })).status, 204)
    assert.equal((await modPost(b, '/mirror', { session: 'session-b', blocks: [prompt('pb', 'GOAL-B')], isOpening: true })).status, 204)

    const w = await openWindow(a.result.url, await cookieOf(a))
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)), w.raw())
      assert.deepEqual(w.frames().find(f => f.event === 'tabs').data.map(x => x.tab), [a.result.tab, b.result.tab])
      assert.deepEqual(w.snapshot(a.result.tab).mirror.blocks.map(x => x.text), ['GOAL-A'])
      assert.deepEqual(w.snapshot(b.result.tab).mirror.blocks.map(x => x.text), ['GOAL-B'])
    } finally { await w.close() }
  } finally { t.cleanup() }
})

const haikuCommands = c => c.lines.filter(m => m.type === 'haiku')
const browserPost = (c, cookie, path, tab, body) =>
  fetch(`${c.result.url}${path}?tab=${tab}`, { method: 'POST', headers: { cookie, origin: c.result.url }, body: JSON.stringify(body) })
const askHaiku = (c, cookie, tab, question) => browserPost(c, cookie, '/ask', tab, { question, engine: { id: 'claude-haiku' } })
const answers = (w, tab) => w.tab(tab).filter(f => f.event === 'msg' && f.data.kind === 'answer' && f.data.done).map(f => f.data)
const usageOf = (w, tab) => w.tab(tab).filter(f => f.event === 'usage').at(-1)?.data

test("a tab's Claude call goes to its own terminal only, and only that terminal's credential delivers its result, once", async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t, { askEngine: 'claude-haiku' })
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(b.result.tab)))
      // The fake terminal answers a question ending in SLOW after 3 s, leaving time to try injecting.
      assert.equal((await askHaiku(b, cookie, b.result.tab, 'question for B SLOW')).status, 204)
      assert.ok(await waitFor(() => haikuCommands(b).length === 1), 'the command reached B')
      const [command] = haikuCommands(b)
      assert.equal(haikuCommands(a).length, 0, 'A never sees B\'s command')

      const injected = { id: command.id, ok: true, text: 'INJECTED', usage: { input_tokens: 1000, output_tokens: 1000 } }
      assert.equal((await modPost(a, '/model-result', injected)).status, 409, "A cannot deliver B's result")
      assert.ok(await waitFor(() => answers(w, b.result.tab).length === 1), 'B answered')
      assert.equal(answers(w, b.result.tab)[0].text, 'claude haiku answer')
      assert.equal(usageOf(w, b.result.tab).claudeQuota, 107)

      // The same result again, as a retried post would send it: its usage counts once.
      const again = { id: command.id, ok: true, text: 'again', usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } }
      assert.equal((await modPost(b, '/model-result', again)).status, 409)
      await new Promise(r => setTimeout(r, 200))
      assert.equal(usageOf(w, b.result.tab).claudeQuota, 107)
      assert.equal(haikuCommands(b).length, 1, 'the call was launched once')
      assert.equal(usageOf(w, a.result.tab), undefined, 'A spent nothing')
      assert.ok(!w.raw().includes('INJECTED'))
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('browser writes name their tab and keep the cookie, Host and origin checks; one tab cannot cancel or change another', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t, { askEngine: 'claude-haiku' })
    const cookie = await cookieOf(a)
    const url = a.result.url
    const raw = (path, headers) => fetch(url + path, { method: 'POST', headers, body: '{"scope":"full"}' })
    assert.equal((await raw('/settings', { cookie, origin: url })).status, 404, 'no tab named')
    assert.equal((await raw('/settings?tab=nope', { cookie, origin: url })).status, 404, 'no such tab')
    assert.equal((await raw(`/settings?tab=${a.result.tab}`, { origin: url })).status, 403, 'no cookie')
    assert.equal((await raw(`/settings?tab=${a.result.tab}`, { cookie, origin: 'http://other.test' })).status, 403, 'foreign origin')
    assert.equal((await raw(`/settings?tab=${a.result.tab}`, { 'x-sidechat-token': a.result.token })).status, 403, 'a terminal credential is no cookie')
    for (const path of ['/transcript', '/model-result', '/end', '/commands', '/launch-code']) {
      assert.equal((await raw(path, { cookie, origin: url })).status, 403, `${path} needs a terminal credential`)
    }
    const http = await import('node:http')
    const rebound = await new Promise(resolve => {
      const u = new URL(url)
      http.get({ host: u.hostname, port: u.port, path: '/events', headers: { cookie, host: 'evil.example' } }, r => { r.resume(); resolve(r.statusCode) })
    })
    assert.equal(rebound, 403, 'a foreign Host header is refused')

    const w = await openWindow(url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(b.result.tab)))
      assert.equal((await browserPost(b, cookie, '/settings', b.result.tab, { scope: 'full' })).status, 204)
      assert.ok(await waitFor(() => w.tab(b.result.tab).some(f => f.event === 'settings' && f.data.settings.scope === 'full')))
      assert.ok(!w.tab(a.result.tab).some(f => f.event === 'settings' && f.data.settings.scope === 'full'), "B's setting left A alone")

      assert.equal((await askHaiku(a, cookie, a.result.tab, 'question for A SLOW')).status, 204)
      assert.ok(await waitFor(() => haikuCommands(a).length === 1))
      const running = w.tab(a.result.tab).find(f => f.event === 'msg' && f.data.kind === 'answer').data
      assert.equal((await browserPost(b, cookie, '/cancel', b.result.tab, { id: running.id })).status, 204)
      assert.ok(await waitFor(() => answers(w, a.result.tab).length === 1), 'A answered')
      assert.equal(answers(w, a.result.tab)[0].text, 'claude haiku answer', "a cancel sent to B's tab did not stop A's answer")
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test("a target language chosen in one terminal's tab shows as chosen in another terminal's tab joined before it", async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    const cookie = await cookieOf(a)
    const before = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => before.snapshot(b.result.tab)))
      assert.equal(before.snapshot(b.result.tab).languageChosen, false)
    } finally { await before.close() }
    assert.equal((await browserPost(a, cookie, '/settings', a.result.tab, { language: 'zh' })).status, 204)
    const after = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => after.snapshot(b.result.tab)))
      assert.equal(after.snapshot(b.result.tab).languageChosen, true)
    } finally { await after.close() }
  } finally { t.cleanup() }
})

test("the bridge's command poll is held for a bounded time, sends a command again until acknowledged, and only to its own credential", async () => {
  const t = terminals()
  let socket
  try {
    const [a] = await joinTwo(t, { askEngine: 'claude-haiku' })
    // This test plays a second terminal's bridge itself, so its commands stay unacknowledged.
    const p = paths(t.runtime)
    const joined = await handshake(p.endpoint, bootstrapSecret(p), { joining: { session: 'session-x', cwd: t.tmp } })
    socket = joined.socket
    const x = { result: joined.welcome }
    const poll = (c, body) => modPost(c, '/commands', body).then(r => r.json())

    const started = Date.now()
    assert.deepEqual(await poll(x, { after: 0, waitMs: 300 }), { commands: [] })
    assert.ok(Date.now() - started >= 250, 'an idle poll is held')
    assert.equal((await fetch(`${x.result.url}/commands`, { method: 'POST', body: '{}' })).status, 403, 'a poll needs a credential')

    const cookie = await cookieOf(a)
    const waiting = poll(x, { after: 0 })
    assert.equal((await askHaiku(x, cookie, x.result.tab, 'question for X')).status, 204)
    const first = await waiting
    assert.equal(first.commands.length, 1, 'a held poll answers when a command comes')
    const [{ seq, command }] = first.commands
    assert.equal(command.type, 'haiku')
    assert.deepEqual(await poll(x, { after: 0, waitMs: 100 }), first, 'sent again until acknowledged')
    assert.deepEqual(await poll(x, { after: seq, waitMs: 100 }), { commands: [] })
    assert.ok(!a.lines.some(m => m.id === command.id), "the other terminal's bridge never got it")
  } finally { socket?.destroy(); t.cleanup() }
})

test("a terminal killed mid-call ends its tab, interrupts its call for a deliberate retry and hands nothing to the other terminal, which keeps working", async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t, { askEngine: 'claude-haiku' })
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(b.result.tab)))
      assert.equal((await askHaiku(a, cookie, a.result.tab, 'question for A SLOW')).status, 204)
      assert.ok(await waitFor(() => haikuCommands(a).length === 1))
      a.kill()
      assert.ok(await waitFor(() => answers(w, a.result.tab).length === 1), 'the answer settled')
      const [interrupted] = answers(w, a.result.tab)
      assert.match(interrupted.error ?? '', /interrupted.*ask again/i, JSON.stringify(interrupted))
      const states = () => w.frames().filter(f => f.event === 'tabs').at(-1).data.map(x => [x.tab, x.state])
      assert.ok(await waitFor(() => states()[0][1] === 'ended'), 'the tab is Ended')
      assert.deepEqual(states(), [[a.result.tab, 'ended'], [b.result.tab, 'live']])
      assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'more' })).status, 410, 'an ended tab takes no writes')
      assert.equal((await modPost(a, '/transcript', { messages: [] })).status, 403, "the ended terminal's credential is revoked")

      assert.equal((await askHaiku(b, cookie, b.result.tab, 'question for B')).status, 204)
      assert.ok(await waitFor(() => answers(w, b.result.tab).length === 1), 'B still answers')
      assert.equal(answers(w, b.result.tab)[0].text, 'claude haiku answer')
      assert.deepEqual(haikuCommands(b).map(m => m.prompt.includes('question for B')), [true], "B ran only its own call, never A's")
    } finally { await w.close() }
    b.kill()
    assert.ok(await waitFor(() => !isAlive(a.result.pid)), 'the daemon exits after the last terminal')
    assert.ok(await waitFor(() => !isAlive(a.bridgePid) && !isAlive(b.bridgePid)), 'no bridge survives')
  } finally { t.cleanup() }
})

// A running process's full command line.
const commandLine = pid => process.platform === 'win32'
  ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' })
  : execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })

test('attachment credentials stay out of URLs, command lines and logs', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t, { askEngine: 'claude-haiku' })
    const secrets = [a.result.token, b.result.token, readFileSync(join(t.runtime, 'bootstrap'), 'utf8')]
    const launch = await (await modPost(a, '/launch-code')).text()
    const cookie = (await fetch(launch)).headers.get('set-cookie')
    const w = await openWindow(a.result.url, cookie.split(';')[0])
    try {
      assert.equal((await askHaiku(a, cookie.split(';')[0], a.result.tab, 'question')).status, 204)
      assert.ok(await waitFor(() => answers(w, a.result.tab).length === 1))
      const seen = [launch, cookie, w.raw(), ...[a.result.pid, a.bridgePid, b.bridgePid].map(commandLine)]
      const logs = [join(t.runtime, 'daemon.log'), ...readdirSync(t.tmp).filter(n => n.startsWith('sidechat-')).map(n => join(t.tmp, n, 'server.log'))]
      assert.equal(logs.length, 2, 'the daemon log and the window server log')
      seen.push(...logs.map(f => readFileSync(f, 'utf8')))
      for (const text of seen) for (const secret of secrets) assert.ok(!text.includes(secret), `no credential in ${text.slice(0, 200)}`)
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('a terminal that ends its session leaves at once, and the daemon stays for the other', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    assert.equal((await modPost(a, '/end')).status, 204)
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'ended')), JSON.stringify(a.lines))
    assert.ok(await waitFor(() => !isAlive(a.bridgePid)), "A's bridge exits")
    assert.equal((await modPost(a, '/transcript', { messages: [] })).status, 403, "A's credential is revoked")
    assert.equal((await modPost(b, '/transcript', { messages: [] })).status, 204, 'B keeps working')
    assert.ok(isAlive(a.result.pid))
    assert.equal((await modPost(b, '/end')).status, 204)
    assert.ok(await waitFor(() => !isAlive(a.result.pid)), 'the last end stops the daemon')
  } finally { t.cleanup() }
})
