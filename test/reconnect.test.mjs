// Brief interruptions (SPEC #19: Heartbeats; Routing and retries), through the
// production daemon, HTTP/SSE and independently killable terminals, on
// shortened heartbeat and grace times. A terminal the test plays itself holds
// its control connection directly, so it can stop heartbeating, break and resume.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { bootstrapSecret, handshake, paths, sendLine } from '../server/discovery.mjs'
import { browserPost, cookieOf, isAlive, modPost, openWindow, terminals, waitFor } from './clients.mjs'
import { startFakeOpenAI } from './fake-openai.mjs'

const HEARTBEAT = 250
const GRACE = 1500
const FAST = { SIDECHAT_HEARTBEAT_MS: String(HEARTBEAT), SIDECHAT_GRACE_MS: String(GRACE) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

// A terminal whose bridge the test plays: attached over its own control connection.
async function playBridge(t, session = 'session-x') {
  const p = paths(t.runtime)
  const secret = bootstrapSecret(p)
  const { socket, welcome } = await handshake(p.endpoint, secret, { joining: { session, cwd: t.tmp } })
  let isClosed = false
  socket.on('close', () => { isClosed = true })
  return { socket, result: welcome, p, secret, isClosed: () => isClosed, heartbeat: () => sendLine(socket, { type: 'heartbeat' }) }
}
const stateOf = (list, tab) => list?.find(e => e.tab === tab)?.state
const ends = (t, why) => readFileSync(join(t.runtime, 'daemon.log'), 'utf8').split('\n').filter(l => l.includes(`ended (${why})`)).length

test('an attachment whose heartbeats stop is Reconnecting, then expires exactly once: its credential is revoked and its tab is Ended', async () => {
  const t = terminals(FAST)
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
    const x = await playBridge(t)
    const w = await openWindow(a.result.url, await cookieOf(a))
    try {
      assert.ok(await waitFor(() => w.tabs().some(l => stateOf(l, x.result.tab) === 'reconnecting')), w.raw())
      assert.equal((await modPost(x, '/transcript', { messages: [] })).status, 204, 'still its attachment while Reconnecting')
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), x.result.tab) === 'ended'), 'the tab is Ended once the grace is over')
      assert.ok(await waitFor(() => x.isClosed()), 'its connection is closed')
      assert.equal((await modPost(x, '/transcript', { messages: [] })).status, 403, 'its credential is revoked')
      assert.equal((await modPost(x, '/end')).status, 403, 'a late end ends nothing')
      await sleep(GRACE)
      assert.equal(ends(t, 'expired'), 1, 'it ended once')
      assert.ok(w.tabs().every(l => stateOf(l, a.result.tab) === 'live'), 'the heartbeating terminal stayed live')
      assert.equal((await modPost(a, '/transcript', { messages: [] })).status, 204)
    } finally { await w.close() }
  } finally { t.cleanup() }
})

// Claude Code's /exit SIGTERMs the bridge before the mod's session end runs,
// and closing the window hangs it up (#49's macOS probe): either is the
// terminal's confirmed end, never a break to wait out. Windows has no such
// signals: a kill there is TerminateProcess, which no handler sees.
for (const signal of ['SIGTERM', 'SIGHUP']) {
  test(`a bridge sent ${signal} ends its attachment at once, without waiting out the grace`, { skip: process.platform === 'win32' && 'no catchable signals on Windows' }, async () => {
    const t = terminals() // the real 30 s grace: only a confirmed end is this quick
    try {
      const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
      const b = await t.start({}, ['--session', 'session-b', '--cwd', t.tmp])
      assert.equal(b.result?.pid, a.result?.pid)
      process.kill(a.bridgePid, signal)
      assert.ok(await waitFor(() => ends(t, 'terminal ended') === 1, 3000), readFileSync(join(t.runtime, 'daemon.log'), 'utf8'))
      assert.equal(ends(t, 'expired'), 0)
      assert.equal((await modPost(a, '/transcript', { messages: [] })).status, 403, 'its credential is revoked')
      assert.equal((await modPost(b, '/transcript', { messages: [] })).status, 204, 'the other terminal is still served')
    } finally { t.cleanup() }
  })
}

const askHaiku = (c, cookie, question) =>
  fetch(`${c.result.url}/ask?tab=${c.result.tab}`, { method: 'POST', headers: { cookie, origin: c.result.url }, body: JSON.stringify({ question, engine: { id: 'claude-haiku' } }) })
const answers = (w, tab) => w.tab(tab).filter(f => f.event === 'msg' && f.data.kind === 'answer' && f.data.done).map(f => f.data)
function withHaiku(t) {
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({ askEngine: 'claude-haiku' }))
}

test('a terminal stays live through a model call longer than its grace: its heartbeat does not wait on the call', async () => {
  const t = terminals(FAST)
  withHaiku(t)
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      // The fake terminal answers a question ending in SLOW after 3 s: longer than two heartbeats and the grace.
      assert.equal((await askHaiku(a, cookie, 'question SLOW')).status, 204)
      assert.ok(await waitFor(() => answers(w, a.result.tab).length === 1), w.raw())
      assert.equal(answers(w, a.result.tab)[0].text, 'claude haiku answer')
      assert.ok(w.tabs().length && w.tabs().every(l => stateOf(l, a.result.tab) === 'live'), JSON.stringify(w.tabs()))
    } finally { await w.close() }
  } finally { t.cleanup() }
})

// Heartbeats on `socket` until stopped.
const beating = socket => {
  const timer = setInterval(() => { if (!socket.destroyed) sendLine(socket, { type: 'heartbeat' }) }, HEARTBEAT)
  return () => clearInterval(timer)
}
const prompt = (uuid, text) => ({ kind: 'prompt', uuid, index: 0, text })

test('a broken connection is Reconnecting; the same attachment resumes with its credential, keeping its tab, history and credential', async () => {
  const t = terminals(FAST)
  const stops = []
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const x = await playBridge(t)
    const { tab, token, generation } = x.result
    assert.equal((await modPost(x, '/mirror', { session: 'session-x', blocks: [prompt('p1', 'GOAL-X')], isOpening: true })).status, 204)
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(tab)))
      x.socket.destroy()
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), tab) === 'reconnecting'), w.raw())

      const resume = credential => handshake(x.p.endpoint, x.secret, { resume: { tab, token: credential, generation } })
      await assert.rejects(resume('0'.repeat(64)), { code: 'gone' }, 'another credential cannot take it over')
      const back = await resume(token)
      stops.push(beating(back.socket))
      assert.equal(back.welcome.tab, tab, 'the same tab')
      assert.equal(back.welcome.token, undefined, 'the credential is never sent again')
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), tab) === 'live'))
      assert.equal((await modPost(x, '/transcript', { messages: [] })).status, 204, 'the same credential works')
      const reopened = await openWindow(a.result.url, cookie)
      try {
        assert.ok(await waitFor(() => reopened.snapshot(tab)))
        assert.deepEqual(reopened.snapshot(tab).mirror.blocks.map(b => b.text), ['GOAL-X'], 'its history stays')
      } finally { await reopened.close() }

      // Resuming again replaces the connection; the old one's late close ends nothing.
      let backClosed = false
      back.socket.on('close', () => { backClosed = true })
      const third = await resume(token)
      stops.push(beating(third.socket))
      assert.ok(await waitFor(() => backClosed), 'the replaced connection is dropped')
      await sleep(3 * HEARTBEAT)
      assert.equal(stateOf(w.tabs().at(-1), tab), 'live', 'its late close left the replacement live')
      assert.equal(ends(t, 'expired') + ends(t, 'terminal ended'), 0)

      stops.forEach(stop => stop())
      third.socket.destroy()
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), tab) === 'ended'), 'expired after its grace')
      await assert.rejects(resume(token), { code: 'gone' }, 'an expired attachment cannot be resumed')
    } finally { await w.close() }
  } finally { stops.forEach(stop => stop()); t.cleanup() }
})

test("a terminal's bridge whose connection breaks resumes its own attachment and keeps relaying its commands", async () => {
  const t = terminals(FAST)
  withHaiku(t)
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const { tab, token, generation } = a.result
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      // Taking the attachment over drops the bridge's connection, as a break would.
      const p = paths(t.runtime)
      const other = await handshake(p.endpoint, bootstrapSecret(p), { resume: { tab, token, generation } })
      let otherClosed = false
      other.socket.on('close', () => { otherClosed = true })
      assert.ok(await waitFor(() => a.lines.some(m => m.type === 'reconnected')), JSON.stringify(a.lines))
      assert.ok(await waitFor(() => otherClosed), 'the bridge took its attachment back')
      assert.ok(!a.lines.some(m => m.type === 'daemon-lost' || m.type === 'ended'))
      assert.equal((await askHaiku(a, cookie, 'after the break')).status, 204)
      assert.ok(await waitFor(() => answers(w, tab).length === 1), w.raw())
      assert.equal(answers(w, tab)[0].text, 'claude haiku answer')
      await sleep(3 * HEARTBEAT)
      assert.equal(stateOf(w.tabs().at(-1), tab), 'live')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('while Reconnecting, dispatch pauses: commands wait and new blocks start no automatic work, until the attachment is back', async () => {
  const t = terminals(FAST)
  withHaiku(t)
  const stops = []
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const x = await playBridge(t)
    const { tab, token, generation } = x.result
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      x.socket.destroy()
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), tab) === 'reconnecting'))
      assert.equal((await askHaiku(x, cookie, 'asked while away')).status, 204)
      const poll = body => modPost(x, '/commands', body).then(r => r.json())
      assert.deepEqual(await poll({ after: 0, waitMs: 300 }), { commands: [] }, 'no command goes out while Reconnecting')
      assert.equal((await modPost(x, '/mirror', { session: 'session-x', blocks: [{ kind: 'reply', uuid: 'r1', index: 0, text: 'while away' }] })).status, 204)
      assert.ok(await waitFor(() => w.tab(tab).some(f => f.event === 'block' && f.data.uuid === 'r1')))
      assert.equal(w.tab(tab).find(f => f.event === 'block' && f.data.uuid === 'r1').data.isEarlier, true, 'kept as an earlier original')

      const waiting = poll({ after: 0 })
      const back = await handshake(x.p.endpoint, x.secret, { resume: { tab, token, generation } })
      stops.push(beating(back.socket))
      const { commands } = await waiting
      assert.equal(commands.length, 1, 'the held command goes out once the attachment is back')
      assert.match(commands[0].command.prompt, /asked while away/)
    } finally { await w.close() }
  } finally { stops.forEach(stop => stop()); t.cleanup() }
})

test('after a daemon crash the terminal command starts a fresh attachment: the lost call is never run again, and a new one runs once', async () => {
  const t = terminals(FAST)
  withHaiku(t)
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    assert.equal((await askHaiku(a, cookie, 'lost question SLOW')).status, 204)
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'haiku')))
    const lost = a.lines.find(m => m.type === 'haiku')
    process.kill(a.result.pid, 'SIGKILL')
    await w.close()
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'daemon-lost')), JSON.stringify(a.lines))
    assert.ok(!a.lines.some(m => m.type === 'reconnected'), 'nothing to resume in a new daemon')
    assert.ok(await waitFor(() => !isAlive(a.bridgePid)), 'the bridge leaves')

    // /sidechat again in the same terminal: a new bridge, daemon generation and attachment.
    const again = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    assert.equal(again.result?.type, 'attached', JSON.stringify(again.lines))
    assert.notEqual(again.result.generation, a.result.generation)
    const cookie2 = await cookieOf(again)
    const w2 = await openWindow(again.result.url, cookie2)
    try {
      assert.ok(await waitFor(() => w2.snapshot(again.result.tab)))
      assert.deepEqual(w2.snapshot(again.result.tab).chat, [], 'daemon-resident history went with the daemon')
      assert.equal((await askHaiku(again, cookie2, 'fresh question')).status, 204)
      assert.ok(await waitFor(() => answers(w2, again.result.tab).length === 1), w2.raw())
      await sleep(3 * HEARTBEAT)
      const runs = again.lines.filter(m => m.type === 'haiku')
      assert.equal(runs.length, 1, 'one call for one question')
      assert.match(runs[0].prompt, /fresh question/)
      assert.ok(!again.lines.some(m => m.id === lost.id), 'the lost call is not sent again')
    } finally { await w2.close() }
  } finally { t.cleanup() }
})

test('after a gap, missed keyed blocks replay in order as earlier originals before the live one; translations stay and duplicates re-run nothing', async () => {
  const api = await startFakeOpenAI()
  const t = terminals(FAST)
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({
    profiles: { test: { type: 'openai-compatible', label: 'Test API', baseUrl: api.url, model: 'test-model' } },
    smartEngine: 'test', language: 'he', mirrorMode: 'smart',
  }))
  writeFileSync(join(t.tmp, 'config', 'keys.json'), JSON.stringify({ test: 'test-key' }))
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const { tab } = a.result
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      const browser = (path, body) => fetch(`${a.result.url}${path}?tab=${tab}`, { method: 'POST', headers: { cookie, origin: a.result.url }, body: JSON.stringify(body) })
      assert.equal((await browser('/settings', { autoTranslate: true })).status, 204)
      assert.equal((await w.view(tab)).status, 204, 'the window shows the tab')
      const block = (n, kind, uuid, text) => ({ kind, uuid, index: 0, text, n })
      const mirror = body => modPost(a, '/mirror', { session: 'session-a', ...body })
      const shown = uuid => w.tab(tab).filter(f => f.event === 'block' && f.data.uuid === uuid).map(f => f.data)
      const translated = uuid => shown(uuid).some(b => b.translation && !b.isTranslating)

      assert.equal((await mirror({ isOpening: true, blocks: [block(1, 'prompt', 'p1', 'first')], history: [{ kind: 'reply', text: 'before the mod' }] })).status, 204)
      assert.equal((await mirror({ blocks: [block(2, 'reply', 'r1', 'live one')] })).status, 204)
      assert.ok(await waitFor(() => translated('r1')), w.raw())
      const before = api.requests.length

      // Blocks 3 and 4 never arrived; the next push carries them, and 2 again, ahead of the live 5.
      const replay = { replayThrough: 4, blocks: [block(2, 'reply', 'r1', 'live one'), block(3, 'prompt', 'p2', 'missed prompt'), block(4, 'reply', 'r2', 'missed reply'), block(5, 'reply', 'r3', 'live again')] }
      assert.equal((await mirror(replay)).status, 204)
      assert.ok(await waitFor(() => translated('r3')), w.raw())
      await sleep(200)
      assert.equal(api.requests.length, before + 1, 'only the live block was translated')
      const order = w.tab(tab).filter(f => f.event === 'block' && f.data.uuid !== undefined && f.data.uuid !== 'p1' && f.data.uuid !== 'r1').map(f => f.data.uuid)
      assert.deepEqual([...new Set(order)], ['p2', 'r2', 'r3'], 'the replay lands before the live block')
      for (const uuid of ['p2', 'r2']) {
        assert.equal(shown(uuid)[0].isEarlier, true, `${uuid} is an earlier original`)
        assert.equal(shown(uuid).at(-1).translation, undefined)
      }

      // The same push again, as a retried post sends it: nothing new, nothing re-run.
      const frames = w.frames().length
      assert.equal((await mirror(replay)).status, 204)
      await sleep(200)
      assert.equal(w.frames().length, frames, 'a duplicate push shows nothing')
      assert.equal(api.requests.length, before + 1)

      // A missed block is still translatable by hand.
      const r2 = shown('r2')[0]
      const engine = w.snapshot(tab).engines.find(e => e.id === 'test')
      assert.equal((await browser('/translate', { keys: [r2.key], engine: { id: 'test', revision: engine.revision } })).status, 204)
      assert.ok(await waitFor(() => translated('r2')))

      const reopened = await openWindow(a.result.url, cookie)
      try {
        assert.ok(await waitFor(() => reopened.snapshot(tab)))
        const { mirror: m } = reopened.snapshot(tab)
        assert.deepEqual(m.blocks.map(b => b.text), ['before the mod', 'first', 'live one', 'missed prompt', 'missed reply', 'live again'], 'the Earlier turn stays first, once')
        assert.equal(m.blocks.find(b => b.uuid === 'r1').translation, 'שלום `code`', 'the earlier translation stays')
      } finally { await reopened.close() }
    } finally { await w.close() }
  } finally { t.cleanup(); api.close() }
})

test('only live blocks reach the window as new activity: the opening load and a replay after a gap do not', async () => {
  const t = terminals(FAST)
  try {
    const a = await t.start({}, ['--session', 'session-a', '--cwd', t.tmp])
    const { tab } = a.result
    const w = await openWindow(a.result.url, await cookieOf(a))
    try {
      const block = (n, kind, uuid, text) => ({ kind, uuid, index: 0, text, n })
      const mirror = body => modPost(a, '/mirror', { session: 'session-a', ...body })
      assert.equal((await mirror({ isOpening: true, blocks: [block(1, 'prompt', 'p1', 'first')] })).status, 204)
      assert.equal((await mirror({ blocks: [block(2, 'reply', 'r1', 'live one')] })).status, 204)
      assert.equal((await mirror({ replayThrough: 3, blocks: [block(3, 'reply', 'r2', 'missed'), block(4, 'reply', 'r3', 'live again')] })).status, 204)
      const isNew = uuid => w.tab(tab).find(f => f.event === 'block' && f.data.uuid === uuid)?.data.isNew
      assert.ok(await waitFor(() => w.tab(tab).some(f => f.event === 'block' && f.data.uuid === 'r3')), w.raw())
      assert.deepEqual(['p1', 'r1', 'r2', 'r3'].map(isNew), [false, true, false, true])
      const r1 = w.tab(tab).find(f => f.event === 'block' && f.data.uuid === 'r1').data
      assert.equal(r1.isEarlier, true, 'a tab no window shows keeps live blocks as earlier originals (#54), yet they are new activity')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('a reconnect holds Queued Sends through late turn reports and resumes idle', async () => {
  const t = terminals()
  let socket
  try {
    const a = await t.start()
    const x = await playBridge(t)
    const { tab, token, generation, url } = x.result
    const cookie = await cookieOf(a)
    const w = await openWindow(url, cookie)
    try {
      const turn = (turnId, state) => modPost(x, '/turn', { session: 'session-x', turnId, state })
      const resume = async () => {
        const back = await handshake(x.p.endpoint, x.secret, { resume: { tab, token, generation } })
        socket = back.socket
      }
      const approve = async original => {
        const draft = await (await browserPost(x, cookie, '/send-draft', tab, { original })).json()
        assert.equal((await browserPost(x, cookie, '/send-approve', tab, { draft, english: draft.english })).status, 204)
        return draft.id
      }
      const delivered = async after => {
        const poll = await modPost(x, '/commands', { after, waitMs: 100 })
        return (await poll.json()).commands.map(c => c.command.id)
      }
      await turn('work', 'started')
      const first = await approve('After reconnect')
      assert.ok(await waitFor(() => w.tab(tab).some(f => f.event === 'send' && f.data.state === 'queued')))
      x.socket.destroy()
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), tab) === 'reconnecting'))
      for (const path of ['/send-draft', '/send-approve', '/send-resend']) {
        assert.equal((await browserPost(x, cookie, path, tab, { original: 'Later' })).status, 409, path)
      }
      await turn('work', 'completed')
      await turn('away', 'started')
      const reopened = await openWindow(url, cookie)
      try {
        assert.ok(await waitFor(() => reopened.snapshot(tab)))
        assert.equal(reopened.snapshot(tab).sends[0].state, 'queued')
      } finally { await reopened.close() }
      await resume()
      assert.deepEqual(await delivered(0), [first])

      const second = await approve('Second')
      await turn('during-reconnect', 'started')
      // The replacement can authenticate before the daemon notices the old socket broke.
      await resume()
      await modPost(x, '/send-result', { id: first, state: 'failed', reason: 'error' })
      assert.deepEqual(await delivered(1), [second])

      const third = await approve('Third')
      await resume()
      // Acceptance of the delivered Send can still precede its turn start.
      await modPost(x, '/send-result', { id: second, state: 'accepted', uuid: 'row-2' })
      assert.deepEqual(await delivered(2), [])
      await turn('second', 'started')
      await turn('second', 'completed')
      assert.deepEqual(await delivered(2), [third])

      // A timed-out Send holds the next until a reconnect, after which the session counts as idle.
      await modPost(x, '/send-result', { id: third, state: 'failed', reason: 'timeout' })
      const fourth = await approve('Fourth')
      assert.deepEqual(await delivered(3), [])
      await resume()
      assert.deepEqual(await delivered(3), [fourth])
    } finally { await w.close() }
  } finally { socket?.destroy(); t.cleanup() }
})
