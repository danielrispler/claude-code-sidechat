// A /clear or an in-place resume in one of two joined terminals (SPEC #19:
// clear and resume), through the production bridge, daemon and HTTP/SSE: the
// tab stays, starts over at a divider, and dispatches nothing until a later
// observation from its mod names the new session and its directory. Work for
// the previous context never lands in the new one, and its usage still counts.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { browserPost, cookieOf, modPost, openWindow, terminals, waitFor } from './clients.mjs'

const folder = () => mkdtempSync(join(tmpdir(), 'sc-cwd-'))

// Terminals A and B, joined in `cwdA` and `cwdB` under the saved defaults `settings`, and an open window.
async function joinTwo(t, settings, cwdA = folder(), cwdB = cwdA) {
  if (settings) {
    mkdirSync(join(t.tmp, 'config'), { recursive: true })
    writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify(settings))
  }
  const a = await t.start({}, ['--session', 'session-a', '--cwd', cwdA])
  const b = await t.start({}, ['--session', 'session-b', '--cwd', cwdB])
  assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
  assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
  const cookie = await cookieOf(a)
  const w = await openWindow(a.result.url, cookie)
  assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)), w.raw())
  return { a, b, cookie, w, cwdA, cwdB }
}

// What a window opened now gets for `c`'s tab.
async function current(c, cookie) {
  const w = await openWindow(c.result.url, cookie)
  try {
    assert.ok(await waitFor(() => w.snapshot(c.result.tab)))
    return w.snapshot(c.result.tab)
  } finally { await w.close() }
}

const prompt = (uuid, text) => ({ kind: 'prompt', uuid, index: 0, text })
const reply = (uuid, text) => ({ kind: 'reply', uuid, index: 0, text })
const commands = (c, type = 'haiku') => c.lines.filter(m => m.type === type)
const askHaiku = (c, cookie, question) => browserPost(c, cookie, '/ask', c.result.tab, { question, engine: { id: 'claude-haiku' } })
const answers = (w, c) => w.tab(c.result.tab).filter(f => f.event === 'msg' && f.data.kind === 'answer' && f.data.done).map(f => f.data)
const usageOf = (w, c) => w.tab(c.result.tab).filter(f => f.event === 'usage').at(-1)?.data
const quiet = (ms = 400) => new Promise(r => setTimeout(r, ms))

test('a clear keeps the tab, starts it over at a divider, and dispatches nothing until a later observation names the new session and directory; the other terminal goes on', async () => {
  const t = terminals()
  try {
    const { a, b, cookie, w, cwdA } = await joinTwo(t, { askEngine: 'claude-haiku' })
    for (const [c, session] of [[a, 'session-a'], [b, 'session-b']]) {
      assert.equal((await modPost(c, '/mirror', { session, cwd: cwdA, isOpening: true, blocks: [prompt(`p-${session}`, `GOAL ${session}`)] })).status, 204)
    }

    assert.equal((await modPost(a, '/boundary', { session: 'session-a', reason: 'clear' })).status, 204)
    const cleared = await current(a, cookie)
    assert.ok(await waitFor(() => w.snapshot(a.result.tab)?.boundary === true), 'the open window is told its markers start over here')
    assert.equal(cleared.boundary, undefined, "a stream's opening snapshot is no boundary")
    assert.deepEqual(cleared.mirror.blocks, [], 'the Mirror starts over')
    assert.equal(cleared.chat.at(-1)?.kind, 'divider')
    assert.equal(cleared.chat.at(-1)?.text, 'new session')
    assert.deepEqual(w.frames().filter(f => f.event === 'tabs').at(-1).data.map(x => x.tab), [a.result.tab, b.result.tab], 'the tab stays')
    const other = await current(b, cookie)
    assert.deepEqual(other.mirror.blocks.map(x => x.text), ['GOAL session-b'], "B's Mirror is untouched")
    assert.ok(!other.chat.some(m => m.kind === 'divider'), 'B gets no divider')

    // The interval before the next turn: an Ask waits, Investigate is refused, and stale posts change nothing.
    assert.equal((await askHaiku(a, cookie, 'asked after the clear')).status, 204)
    assert.equal((await browserPost(a, cookie, '/investigate', a.result.tab, { question: 'which files?' })).status, 409)
    assert.equal((await modPost(a, '/mirror', { session: 'session-a', cwd: cwdA, blocks: [reply('late', 'OLD REPLY')] })).status, 409, "a post of the ended session's is stale")
    assert.equal((await modPost(a, '/session', { session: 'session-a', cwd: cwdA })).status, 409, 'the ended id verifies nothing')
    assert.equal((await modPost(a, '/session', { session: 'session-a2' })).status, 409, 'an id without a directory verifies nothing')
    await quiet()
    assert.equal(commands(a).length, 0, 'nothing dispatched before the new session is known')
    assert.ok(!w.raw().includes('OLD REPLY'))

    assert.equal((await askHaiku(b, cookie, 'B asks meanwhile')).status, 204)
    assert.ok(await waitFor(() => answers(w, b).length === 1), 'B is not held')

    // The next observation names the new session and its directory: the held Ask goes out for it.
    assert.equal((await modPost(a, '/mirror', { session: 'session-a2', cwd: cwdA, blocks: [prompt('p2', 'NEW GOAL')] })).status, 204)
    assert.ok(await waitFor(() => commands(a).length === 1), 'the held Ask is dispatched')
    assert.equal(commands(a)[0].session, 'session-a2', 'for the new session')
    assert.match(commands(a)[0].prompt, /asked after the clear/)
    assert.ok(await waitFor(() => answers(w, a).length === 1))
    assert.equal(answers(w, a)[0].text, 'claude haiku answer')
    assert.deepEqual((await current(a, cookie)).mirror.blocks.map(x => x.text), ['NEW GOAL'])
    assert.equal((await browserPost(a, cookie, '/investigate', a.result.tab, { question: 'which files?' })).status, 200, 'Investigate quotes again')
    assert.deepEqual(commands(b).map(m => m.prompt.includes('B asks meanwhile')), [true], "B ran only its own call")
    await w.close()
  } finally { t.cleanup() }
})

test("work dispatched before a clear finishes in its own thread and counts its usage once; queued work and translations for the old context never land in the new one", async () => {
  const t = terminals()
  try {
    const { a, cookie, w, cwdA } = await joinTwo(t, { askEngine: 'claude-haiku', smartEngine: 'claude-haiku', language: 'he', mirrorMode: 'smart' })
    await modPost(a, '/mirror', { session: 'session-a', cwd: cwdA, isOpening: true, blocks: [reply('r1', 'translate me SLOW')] })
    const before = await current(a, cookie)
    const engine = { id: 'claude-haiku', revision: before.engines.find(e => e.id === 'claude-haiku').revision }
    // A fake terminal answers a prompt ending in SLOW after 3 s: both calls are in flight at the clear.
    assert.equal((await browserPost(a, cookie, '/translate', a.result.tab, { keys: [before.mirror.blocks[0].key], engine })).status, 204)
    assert.equal((await askHaiku(a, cookie, 'old running SLOW')).status, 204)
    assert.equal((await askHaiku(a, cookie, 'old queued')).status, 204)
    assert.ok(await waitFor(() => commands(a).length === 2), JSON.stringify(a.lines))

    assert.equal((await modPost(a, '/boundary', { session: 'session-a', reason: 'resume' })).status, 204)
    assert.equal((await modPost(a, '/session', { session: 'session-a2', cwd: cwdA })).status, 204)
    assert.ok(await waitFor(() => answers(w, a).length === 2), 'both answers settled')
    const [running, queued] = answers(w, a)
    assert.equal(running.text, 'claude haiku answer', 'the dispatched answer finishes')
    assert.match(queued.error ?? '', /session changed.*ask again/i, JSON.stringify(queued))
    assert.equal(commands(a).length, 2, 'the queued question never went out')

    assert.ok(await waitFor(() => usageOf(w, a)?.claudeQuota === 214), 'both late results count')
    await quiet()
    assert.equal(usageOf(w, a).claudeQuota, 214, 'once each')
    const { chat, mirror } = await current(a, cookie)
    assert.deepEqual(mirror.blocks, [], 'the late translation has no block to land on')
    assert.ok(!w.tab(a.result.tab).some(f => f.event === 'block' && f.data.translation), 'nor is it shown')
    const divider = chat.findIndex(m => m.kind === 'divider')
    assert.ok(chat.findIndex(m => m.id === running.id) < divider, 'the answer stays above the divider, in its own thread')
    await w.close()
  } finally { t.cleanup() }
})

test("a resume into another directory regroups the tab into that directory's space and relabels it", async () => {
  const t = terminals()
  try {
    const { a, b, w, cwdB } = await joinTwo(t, undefined, folder(), folder())
    const tabsNow = () => w.frames().filter(f => f.event === 'tabs').at(-1)?.data ?? []
    const entry = (c, list = tabsNow()) => list.find(x => x.tab === c.result.tab)
    assert.ok(await waitFor(() => entry(a)?.space && entry(b)?.space), JSON.stringify(tabsNow()))
    assert.notEqual(entry(a).space.id, entry(b).space.id, 'two folders, two spaces')
    assert.deepEqual([entry(a).label, entry(b).label], ['session', 'session'])

    assert.equal((await modPost(a, '/boundary', { session: 'session-a', reason: 'resume' })).status, 204)
    assert.equal((await modPost(a, '/session', { session: 'resumed', cwd: cwdB })).status, 204)
    assert.ok(await waitFor(() => entry(a).space.id === entry(b).space.id), JSON.stringify(tabsNow()))
    assert.equal(entry(a).space.label, entry(b).space.label)
    assert.deepEqual([entry(b).label, entry(a).label], ['session #1', 'session #2'], 'the newcomer takes the next number; B keeps its own')
    assert.ok(await waitFor(() => w.tab(a.result.tab).filter(f => f.event === 'title').at(-1)?.data === entry(b).title), 'the title follows the new directory')
    await w.close()
  } finally { t.cleanup() }
})

test("a terminal's new-thread command resets only its own Ask thread", async () => {
  const t = terminals()
  try {
    const { a, b, cookie, w } = await joinTwo(t, { askEngine: 'claude-haiku' })
    for (const c of [a, b]) assert.equal((await askHaiku(c, cookie, `before ${c === a ? 'A' : 'B'}`)).status, 204)
    assert.ok(await waitFor(() => answers(w, a).length === 1 && answers(w, b).length === 1))

    assert.equal((await modPost(a, '/reset')).status, 204)
    assert.deepEqual((await current(a, cookie)).chat.map(m => m.text), ['before A', 'claude haiku answer', 'new thread'])
    assert.deepEqual((await current(b, cookie)).chat.map(m => m.text), ['before B', 'claude haiku answer'], "B's thread goes on")

    assert.equal((await askHaiku(b, cookie, 'B follows up')).status, 204)
    assert.ok(await waitFor(() => commands(b).length === 2))
    assert.match(commands(b)[1].prompt, /before B[\s\S]*B follows up/, "B's next question still sees its thread")
    await w.close()
  } finally { t.cleanup() }
})
