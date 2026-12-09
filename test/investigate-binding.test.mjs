// Investigate stays with the tab that started it (SPEC #19: an explicit Ask or
// Investigate finishes in its original tab), through the production bridge,
// daemon and HTTP/SSE with two independently killable terminals and the
// stand-in Claude (test/stub-investigate.mjs): no paid calls. Each terminal
// works in its own folder, so where an Investigate ran is where its stub wrote.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { browserPost, cookieOf, isAlive, modPost, openWindow, terminals, waitFor } from './clients.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const folders = []
const folder = () => { const f = mkdtempSync(join(tmpdir(), 'sc-cwd-')); folders.push(f); return f }
const quiet = (ms = 400) => new Promise(r => setTimeout(r, ms))

// Terminals A and B, each in its own folder, asking Claude Haiku by default, and
// an open window. Every Investigate holds its answer until `release(cwd)`.
async function joinTwo(t) {
  const [cwdA, cwdB] = [folder(), folder()]
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({ askEngine: 'claude-haiku' }))
  const a = await t.start({}, ['--session', 'session-a', '--cwd', cwdA])
  const b = await t.start({}, ['--session', 'session-b', '--cwd', cwdB])
  assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
  assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
  const cookie = await cookieOf(a)
  const w = await openWindow(a.result.url, cookie)
  assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)), w.raw())
  return { a, b, cookie, w, cwdA, cwdB }
}
const release = cwd => writeFileSync(join(cwd, 'release'), '')
// Cleanup also releases every folder's held stand-in, which then exits by itself
// (its answer goes nowhere): no helper is ever killed by a pid that may be reused.
function investigateTerminals() {
  const t = terminals({ SIDECHAT_STUB_CLAUDE: join(here, 'stub-investigate.mjs'), SIDECHAT_INVESTIGATE_GATE: '1' })
  return { ...t, cleanup: () => { t.cleanup(); for (const f of folders.splice(0)) release(f) } }
}
// The pid of the stand-in Claude holding its answer in `cwd`, once it is there.
async function heldIn(cwd) {
  assert.ok(await waitFor(() => existsSync(join(cwd, 'investigating.pid')) && readFileSync(join(cwd, 'investigating.pid'), 'utf8')), `an Investigate is held in ${cwd}`)
  return Number(readFileSync(join(cwd, 'investigating.pid'), 'utf8'))
}

// Quotes and confirms an Investigate in `c`'s tab.
async function investigate(c, cookie, question = 'which files?') {
  const quote = await browserPost(c, cookie, '/investigate', c.result.tab, { question })
  assert.equal(quote.status, 200)
  const { confirmation } = await quote.json()
  assert.equal((await browserPost(c, cookie, '/investigate', c.result.tab, { question, confirmation })).status, 204)
  return confirmation
}
const items = (w, c) => w.tab(c.result.tab).filter(f => f.event === 'msg').map(f => f.data)
const investigation = (w, c) => items(w, c).filter(m => m.investigate && m.kind === 'answer').at(-1)
const snapshotOf = async (c, cookie) => {
  const w = await openWindow(c.result.url, cookie)
  try { assert.ok(await waitFor(() => w.snapshot(c.result.tab))); return w.snapshot(c.result.tab) } finally { await w.close() }
}

test("an Investigate runs in its own tab's directory and session, and its progress, answer and usage reach only that tab, after the window switches away and hides", async () => {
  const t = investigateTerminals()
  try {
    const { a, b, cookie, w, cwdA, cwdB } = await joinTwo(t)
    await modPost(b, '/transcript', { session: 'session-b', messages: [{ role: 'user', text: 'x'.repeat(400), isPrompt: true, tools: [] }] })
    assert.equal((await w.view(a.result.tab)).status, 204)
    await investigate(a, cookie)
    await heldIn(cwdA)
    assert.ok(await waitFor(() => investigation(w, a)?.files?.includes('notes.md')), 'file activity streams to A')

    // The window switches to B, then hides: the run is explicit, so it goes on.
    assert.equal((await w.view(b.result.tab)).status, 204)
    assert.equal((await w.view(b.result.tab, false)).status, 204)
    release(cwdA)
    assert.ok(await waitFor(() => investigation(w, a)?.done), w.raw())
    const answer = investigation(w, a)
    assert.equal(answer.text, 'Final answer')
    assert.equal(answer.error, undefined)
    assert.deepEqual(answer.files, ['notes.md'])
    assert.equal(answer.meta.claudeQuota, 6, 'its usage is on its own answer')

    const invocation = JSON.parse(readFileSync(join(cwdA, 'invocation.json'), 'utf8'))
    assert.equal(invocation.args[invocation.args.indexOf('--resume') + 1], 'session-a', "A's session is forked")
    assert.ok(!existsSync(join(cwdB, 'invocation.json')), "nothing ran in B's folder")
    assert.ok(!items(w, b).length, 'B is told nothing of it')
    assert.deepEqual((await snapshotOf(a, cookie)).chat.filter(m => m.investigate).map(m => m.kind), ['user', 'answer'], "the exchange stays in A's thread")
    assert.deepEqual((await snapshotOf(b, cookie)).chat, [])

    // Its usage sizes only A's next estimate, and stays out of both tabs' mod counters.
    const quote = async c => (await browserPost(c, cookie, '/investigate', c.result.tab, { question: 'more?' })).json()
    assert.deepEqual([(await quote(a)).estimate, (await quote(b)).estimate], [4, 100])
    for (const c of [a, b]) assert.deepEqual((await snapshotOf(c, cookie)).usage, { claudeQuota: 0, estimatedBudgetTokens: 0 })
    await w.close()
  } finally {
    t.cleanup()
  }
})

test("a quote goes stale when its own tab starts a new thread, clears or moves folder, and never because the other tab did", async () => {
  const t = investigateTerminals()
  try {
    const { a, b, cookie, w, cwdA, cwdB } = await joinTwo(t)
    const quote = async (c, question) => (await (await browserPost(c, cookie, '/investigate', c.result.tab, { question })).json()).confirmation
    const confirm = (c, question, confirmation) => browserPost(c, cookie, '/investigate', c.result.tab, { question, confirmation })

    const [inA, inB] = [await quote(a, 'one'), await quote(b, 'one')]
    assert.equal((await browserPost(a, cookie, '/new-chat', a.result.tab, {})).status, 204)
    assert.equal((await confirm(a, 'one', inA)).status, 409, "A's quote is for A's previous thread")

    const again = await quote(a, 'two')
    assert.equal((await modPost(a, '/boundary', { session: 'session-a', reason: 'clear' })).status, 204)
    assert.equal((await modPost(a, '/session', { session: 'session-a2', cwd: cwdA })).status, 204)
    assert.equal((await confirm(a, 'two', again)).status, 409, "A's quote is for A's previous session")

    const moved = await quote(a, 'three')
    assert.equal((await modPost(a, '/session', { session: 'session-a2', cwd: folder() })).status, 204)
    assert.equal((await confirm(a, 'three', moved)).status, 409, "A's quote is for A's previous folder")

    assert.equal((await confirm(b, 'one', inB)).status, 204, "B's quote outlived A's new thread, clear and move")
    assert.equal((await confirm(b, 'one', inB)).status, 409, 'once')
    await heldIn(cwdB)
    release(cwdB)
    assert.ok(await waitFor(() => investigation(w, b)?.done && investigation(w, b).text === 'Final answer'), w.raw())
    await w.close()
  } finally {
    t.cleanup()
  }
})

test('a confirmed Investigate waiting behind an Ask keeps the thread it was asked in when its tab starts a new one', async () => {
  const t = investigateTerminals()
  try {
    const { a, b, cookie, w, cwdA } = await joinTwo(t)
    // The fake terminal answers a question ending in SLOW after 3 s: the Investigate waits behind it.
    assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'first SLOW', engine: { id: 'claude-haiku' } })).status, 204)
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'haiku')))
    await investigate(a, cookie)
    assert.ok(await waitFor(() => investigation(w, a)?.queued), 'it waits its turn')
    assert.equal((await browserPost(a, cookie, '/new-chat', a.result.tab, {})).status, 204)

    await heldIn(cwdA)
    release(cwdA)
    assert.ok(await waitFor(() => investigation(w, a)?.done), w.raw())
    assert.equal(investigation(w, a).error, undefined, 'it was confirmed: a new thread does not refuse it')
    assert.equal(investigation(w, a).text, 'Final answer')
    const { chat } = await snapshotOf(a, cookie)
    const at = id => chat.findIndex(m => m.id === id)
    assert.ok(at(investigation(w, a).id) < chat.findIndex(m => m.kind === 'divider' && m.text === 'new thread'), 'it finished above the divider, in its own thread')
    assert.ok(!items(w, b).length)
    await w.close()
  } finally {
    t.cleanup()
  }
})

test('a confirmed Investigate waiting its turn never runs once its tab has moved to another folder', async () => {
  const t = investigateTerminals()
  try {
    const { a, cookie, w, cwdA } = await joinTwo(t)
    assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'first SLOW', engine: { id: 'claude-haiku' } })).status, 204)
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'haiku')))
    await investigate(a, cookie)
    const elsewhere = folder()
    assert.equal((await modPost(a, '/session', { session: 'session-a', cwd: elsewhere })).status, 204)
    assert.ok(await waitFor(() => investigation(w, a)?.done), w.raw())
    assert.equal(investigation(w, a).error.key, 'staleInvestigate', 'a deliberate retry gets a fresh quote for the new folder')
    assert.ok(![cwdA, elsewhere].some(cwd => existsSync(join(cwd, 'invocation.json'))), 'it ran nowhere')
    await w.close()
  } finally {
    t.cleanup()
  }
})

test("a terminal that dies mid-Investigate kills only its own run, which ends Interrupted and is never run again; the other tab's run, which its Cancel cannot reach, finishes", async () => {
  const t = investigateTerminals()
  try {
    const { a, b, cookie, w, cwdA, cwdB } = await joinTwo(t)
    await investigate(a, cookie)
    const ofA = await heldIn(cwdA)
    const confirmation = await investigate(b, cookie)
    const ofB = await heldIn(cwdB)
    // A confirmation whose answer was lost and is sent again starts nothing more.
    assert.equal((await browserPost(b, cookie, '/investigate', b.result.tab, { question: 'which files?', confirmation })).status, 409)

    // The window addresses each run by its tab: B's tab cannot cancel A's.
    assert.ok(await waitFor(() => investigation(w, a)))
    assert.equal((await browserPost(b, cookie, '/cancel', b.result.tab, { id: investigation(w, a).id })).status, 204)
    await quiet()
    assert.ok(isAlive(ofA) && !investigation(w, a).done, "A's run goes on")

    rmSync(join(cwdA, 'invocation.json'))
    a.kill()
    assert.ok(await waitFor(() => w.tabs().at(-1)?.find(e => e.tab === a.result.tab)?.state === 'ended'), w.raw())
    assert.ok(await waitFor(() => !isAlive(ofA)), "A's run died with its attachment")
    assert.ok(await waitFor(() => investigation(w, a)?.done), w.raw())
    assert.equal(investigation(w, a).error.key, 'askInterrupted', 'whether it finished is unknown, so it says so')
    assert.equal(investigation(w, a).meta.claudeQuota, undefined, 'its usage is unknown, not zero')
    assert.ok(isAlive(ofB) && !investigation(w, b)?.done, "B's run is untouched")
    for (const path of ['/investigate', '/cancel']) {
      assert.equal((await browserPost(a, cookie, path, a.result.tab, { question: 'which files?', id: investigation(w, a).id })).status, 410, `${path} on the ended tab`)
    }

    release(cwdB)
    assert.ok(await waitFor(() => investigation(w, b)?.done), w.raw())
    assert.equal(investigation(w, b).text, 'Final answer')
    await quiet()
    assert.ok(!existsSync(join(cwdA, 'invocation.json')), "A's run is not started again")
    assert.equal(items(w, a).filter(m => m.investigate && m.kind === 'answer' && m.done).length, 1)
    assert.equal(items(w, b).filter(m => m.investigate && m.kind === 'user').length, 1, 'B ran one Investigate')
    await w.close()
  } finally {
    t.cleanup()
  }
})

// Terminals A and B with their own PATH and Claude config folder, each in its
// own folder, and an open window. A starts the daemon, so the daemon's own
// environment is A's. `env(n)` is terminal n's environment additions.
async function joinTwoWith(t, env) {
  const [cwdA, cwdB] = [folder(), folder()]
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({ askEngine: 'claude-haiku' }))
  const a = await t.start(env('a'), ['--session', 'session-a', '--cwd', cwdA])
  const b = await t.start(env('b'), ['--session', 'session-b', '--cwd', cwdB])
  assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
  assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
  const cookie = await cookieOf(a)
  const w = await openWindow(a.result.url, cookie)
  assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)), w.raw())
  return { a, b, cookie, w, cwdA, cwdB }
}
const invocationIn = cwd => JSON.parse(readFileSync(join(cwd, 'invocation.json'), 'utf8'))
const pathOf = dir => `${dir}${delimiter}${process.env.PATH}`

test("an Investigate runs with its own terminal's PATH and Claude config folder, not those of the terminal that started the daemon", async () => {
  const t = investigateTerminals()
  try {
    const [binA, binB, configA] = [folder(), folder(), folder()]
    // B has no CLAUDE_CONFIG_DIR of its own: its Investigate must not get A's.
    const { a, b, cookie, w, cwdA, cwdB } = await joinTwoWith(t, n => (n === 'a'
      ? { PATH: pathOf(binA), CLAUDE_CONFIG_DIR: configA }
      : { PATH: pathOf(binB), CLAUDE_CONFIG_DIR: undefined }))
    await investigate(b, cookie)
    await investigate(a, cookie)
    for (const cwd of [cwdA, cwdB]) { await heldIn(cwd); release(cwd) }
    assert.ok(await waitFor(() => investigation(w, a)?.done && investigation(w, b)?.done), w.raw())

    const [inA, inB] = [invocationIn(cwdA).env, invocationIn(cwdB).env]
    assert.equal(inA.CLAUDE_CONFIG_DIR, configA)
    assert.equal(inB.CLAUDE_CONFIG_DIR, undefined, "B's run has no config folder of A's")
    assert.equal(inA.PATH.split(delimiter)[0], binA)
    assert.equal(inB.PATH.split(delimiter)[0], binB)
    assert.ok(!inB.PATH.split(delimiter).includes(binA), "B's run has none of A's PATH")
    await w.close()
  } finally {
    t.cleanup()
  }
})

// Windows has no script a bare `claude.exe` can be: there, the test above covers the environment.
test("an Investigate runs the claude found on its own terminal's PATH", { skip: process.platform === 'win32' }, async () => {
  const t = investigateTerminals()
  try {
    // A `claude` per terminal, each running the stand-in.
    const fakeClaude = () => {
      const bin = folder()
      writeFileSync(join(bin, 'claude'), `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(join(here, 'stub-investigate.mjs')).href)})\n`, { mode: 0o755 })
      return bin
    }
    const [binA, binB] = [fakeClaude(), fakeClaude()]
    const { a, b, cookie, w, cwdA, cwdB } = await joinTwoWith(t, n => ({ PATH: pathOf(n === 'a' ? binA : binB), SIDECHAT_STUB_CLAUDE: undefined }))
    await investigate(b, cookie)
    await investigate(a, cookie)
    for (const cwd of [cwdA, cwdB]) { await heldIn(cwd); release(cwd) }
    assert.ok(await waitFor(() => investigation(w, a)?.done && investigation(w, b)?.done), w.raw())
    assert.equal(investigation(w, b).error, undefined)
    assert.equal(realpathSync(invocationIn(cwdA).program), realpathSync(join(binA, 'claude')))
    assert.equal(realpathSync(invocationIn(cwdB).program), realpathSync(join(binB, 'claude')), "B ran B's claude")
    await w.close()
  } finally {
    t.cleanup()
  }
})
