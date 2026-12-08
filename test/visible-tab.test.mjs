// Auto-mirror runs only in the selected visible tab (SPEC #19: Window, spaces
// and sessions), through the production bridge, daemon and HTTP/SSE with fake
// terminals and a fake provider: the window reports which tab it shows and
// whether it is visible, and every other tab, a hidden window or a lost stream
// starts no automatic call, while explicit work finishes where it began.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { browserPost, cookieOf, modPost, openWindow, terminals, waitFor } from './clients.mjs'
import { startFakeOpenAI } from './fake-openai.mjs'

const api = await startFakeOpenAI()
test.after(() => api.close())
const sleep = ms => new Promise(r => setTimeout(r, ms))

// One paid engine whose answers come a second late: time to switch tabs while a call runs.
const PAID = { type: 'openai-compatible', label: 'Paid API', baseUrl: api.url, model: 'late-model' }
function writeConfig(t, settings = { language: 'he', mirrorMode: 'smart', smartEngine: 'paid' }) {
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({ profiles: { paid: PAID }, ...settings }))
  writeFileSync(join(t.tmp, 'config', 'keys.json'), JSON.stringify({ paid: { baseUrl: api.url, key: 'test-key' } }))
}
async function joinAll(t, ...sessions) {
  const folder = mkdtempSync(join(tmpdir(), 'sc-cwd-'))
  const out = []
  for (const session of sessions) {
    const c = await t.start({}, ['--session', session, '--cwd', folder])
    assert.equal(c.result?.type, 'attached', JSON.stringify(c.lines))
    out.push(c)
  }
  return out
}
// The tab of `c` consents to auto-mirror on the paid route the window `w` shows for it.
async function consent(w, c, cookie) {
  assert.ok(await waitFor(() => w.snapshot(c.result.tab)))
  const { mirrorRoute } = w.snapshot(c.result.tab)
  assert.equal(mirrorRoute.kind, 'paid')
  assert.equal((await browserPost(c, cookie, '/settings', c.result.tab, { autoTranslate: true, mirrorRoute })).status, 204)
  assert.ok(await waitFor(() => w.tab(c.result.tab).findLast(f => f.event === 'settings')?.data.settings.autoTranslate === true))
}
const reply = (uuid, text) => ({ kind: 'reply', uuid, index: 0, text })
const blockOf = (w, c, uuid) => w.tab(c.result.tab).filter(f => f.event === 'block' && f.data.uuid === uuid).at(-1)?.data
const paidCalls = since => api.requests.slice(since).filter(r => r.body.model === 'late-model')

test('a connected window that has not reported what it shows starts no automatic work; once it shows the tab, new blocks translate', async () => {
  const t = terminals()
  try {
    writeConfig(t)
    const [a] = await joinAll(t, 'session-a')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      await consent(w, a, cookie)
      const before = api.requests.length
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('r1', 'Before the view.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'r1')))
      await sleep(300)
      assert.equal(blockOf(w, a, 'r1').isEarlier, true, 'kept as an earlier original')
      assert.equal(paidCalls(before).length, 0, 'nothing is spent before the window says it shows the tab')

      assert.equal((await w.view(a.result.tab)).status, 204)
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('r2', 'After the view.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'r2')?.translation), w.raw())
      assert.equal(paidCalls(before).length, 1)
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('only the selected visible tab auto-mirrors: another tab and a hidden window keep originals, a shown tab never backfills, and a missed block translates by hand', async () => {
  const t = terminals()
  try {
    writeConfig(t)
    const [a, b, c] = await joinAll(t, 'session-a', 'session-b', 'session-c')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      await consent(w, a, cookie)
      await consent(w, b, cookie)
      const before = api.requests.length
      assert.equal((await w.view(a.result.tab)).status, 204)
      assert.equal((await modPost(b, '/mirror', { blocks: [reply('b1', 'In the other tab.')] })).status, 204)
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('a1', 'In the shown tab.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'a1')?.translation), w.raw())
      assert.equal(blockOf(w, b, 'b1').isEarlier, true, 'the unselected tab keeps an earlier original')

      // Hidden (minimized, another desktop): nothing starts.
      assert.equal((await w.view(a.result.tab, false)).status, 204)
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('a2', 'While hidden.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'a2')))
      // Visible again, then B selected: neither catches up on what it missed.
      assert.equal((await w.view(a.result.tab)).status, 204)
      assert.equal((await w.view(b.result.tab)).status, 204)
      await sleep(300)
      assert.equal(blockOf(w, a, 'a2').isEarlier, true)
      assert.equal(paidCalls(before).length, 1, 'no automatic backfill')
      assert.equal((await modPost(b, '/mirror', { blocks: [reply('b2', 'Now B is shown.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, b, 'b2')?.translation), w.raw())
      assert.equal(paidCalls(before).length, 2, 'the newly shown tab resumes on new activity')

      // C never consented to paid auto-mirror: being shown changes nothing.
      assert.equal((await w.view(c.result.tab)).status, 204)
      assert.equal((await modPost(c, '/mirror', { blocks: [reply('c1', 'No consent here.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, c, 'c1')))
      await sleep(300)
      assert.equal(paidCalls(before).length, 2, 'selection never stands in for paid consent')

      // A missed block is still translatable by hand, from whichever tab the window shows.
      const { engines, settings } = w.snapshot(a.result.tab)
      const engine = { id: settings.smartEngine, revision: engines.find(e => e.id === settings.smartEngine).revision }
      assert.equal((await browserPost(a, cookie, '/translate', a.result.tab, { keys: [blockOf(w, a, 'a2').key], engine })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'a2')?.translation), w.raw())
      assert.equal(paidCalls(before).length, 3)
      for (const x of [a, b]) {
        assert.equal(w.tab(x.result.tab).findLast(f => f.event === 'settings').data.settings.autoTranslate, true, 'switching keeps each tab’s consent')
      }
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('rapid switching away and back drops queued automatic calls before dispatch, while the call already out finishes and is charged once', async () => {
  const t = terminals()
  try {
    writeConfig(t)
    const [a, b] = await joinAll(t, 'session-a', 'session-b')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      await consent(w, a, cookie)
      await consent(w, b, cookie)
      assert.equal((await w.view(a.result.tab)).status, 204)
      const before = api.requests.length
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('a1', 'Out first.'), reply('a2', 'Queued behind it.')] })).status, 204)
      assert.ok(await waitFor(() => paidCalls(before).length === 1), 'the first block is dispatched')
      for (const x of [b, a, b, a]) assert.equal((await w.view(x.result.tab)).status, 204)

      assert.ok(await waitFor(() => blockOf(w, a, 'a1')?.translation && blockOf(w, a, 'a2')?.isTranslating === false), w.raw())
      await sleep(300)
      assert.equal(blockOf(w, a, 'a2').translation, undefined, 'the queued block stays an original')
      assert.equal(paidCalls(before).length, 1, 'one call in all')
      assert.equal(paidCalls(before)[0].isAborted, false, 'the dispatched call ran to its end')

      assert.equal((await modPost(a, '/mirror', { blocks: [reply('a3', 'After the switches.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'a3')?.translation), w.raw())
      assert.equal(paidCalls(before).length, 2, 'the shown tab resumes on new activity')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

// Claude calls go to the fake terminal (test/parent.mjs): a prompt ending in SLOW is answered three seconds late.
const CLAUDE = { language: 'he', mirrorMode: 'smart', smartEngine: 'claude-haiku', askEngine: 'claude-haiku' }
const haikuCalls = c => c.lines.filter(l => l.type === 'haiku')
// One fake Claude call's usage (test/parent.mjs), as the tab counts it.
const ONE_CALL = { claudeQuota: 107, estimatedBudgetTokens: 7 }
const usageOf = (w, c) => w.tab(c.result.tab).findLast(f => f.event === 'usage')?.data

test('a lost window stream pauses its tab at once: a queued automatic call never goes out, even if a new window shows the tab before it would, and the Claude call already out is charged once', async () => {
  const t = terminals()
  try {
    writeConfig(t, CLAUDE)
    const [a] = await joinAll(t, 'session-a')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    let again
    try {
      await consent(w, a, cookie)
      assert.equal((await w.view(a.result.tab)).status, 204)
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('a1', 'Out first SLOW'), reply('a2', 'Queued behind it.')] })).status, 204)
      assert.ok(await waitFor(() => haikuCalls(a).length === 1), 'the first block is dispatched')
      await w.close()
      assert.ok(await waitFor(async () => (await w.view(a.result.tab)).status === 404), 'the closed stream is gone')

      again = await openWindow(a.result.url, cookie)
      assert.equal((await again.view(a.result.tab)).status, 204)
      assert.ok(await waitFor(() => blockOf(again, a, 'a1')?.translation && blockOf(again, a, 'a2')?.isTranslating === false), again.raw())
      await sleep(300)
      assert.equal(blockOf(again, a, 'a2').translation, undefined, 'the queued block stays an original')
      assert.equal(haikuCalls(a).length, 1, 'one Claude call in all')
      assert.deepEqual(usageOf(again, a), ONE_CALL, 'charged once')
    } finally { await w.close(); await again?.close() }
  } finally { t.cleanup() }
})

test('an explicit Ask and a manual translation finish in the tab they began in after a switch and a hide, and count only there', async () => {
  const t = terminals()
  try {
    writeConfig(t, CLAUDE)
    const [a, b] = await joinAll(t, 'session-a', 'session-b')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)))
      assert.equal((await w.view(a.result.tab)).status, 204)
      assert.equal((await modPost(a, '/mirror', { blocks: [reply('a1', 'Translate me SLOW')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'a1')))
      const { engines, settings } = w.snapshot(a.result.tab)
      const engine = id => ({ id, revision: engines.find(e => e.id === id).revision })
      assert.equal((await browserPost(a, cookie, '/translate', a.result.tab, { keys: [blockOf(w, a, 'a1').key], engine: engine(settings.smartEngine) })).status, 204)
      assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'What changed? SLOW', engine: engine(settings.askEngine) })).status, 204)
      assert.ok(await waitFor(() => haikuCalls(a).length === 2), 'both calls are out')
      assert.equal((await w.view(b.result.tab)).status, 204)
      assert.equal((await w.view(b.result.tab, false)).status, 204)

      const answer = () => w.tab(a.result.tab).findLast(f => f.event === 'msg' && f.data.kind === 'answer')?.data
      assert.ok(await waitFor(() => blockOf(w, a, 'a1')?.translation && answer()?.done), w.raw())
      assert.equal(answer().text, 'claude haiku answer')
      assert.equal(answer().error, undefined)
      assert.deepEqual(usageOf(w, a), { claudeQuota: 2 * ONE_CALL.claudeQuota, estimatedBudgetTokens: 2 * ONE_CALL.estimatedBudgetTokens }, 'each call counted once, in its own tab')
      assert.equal(usageOf(w, b), undefined, 'nothing is charged to the tab shown when it finished')
      assert.ok(!w.tab(b.result.tab).some(f => f.event === 'msg' || f.event === 'block'), 'nothing lands in the other tab')
      assert.equal(haikuCalls(b).length, 0)
    } finally { await w.close() }
  } finally { t.cleanup() }
})
