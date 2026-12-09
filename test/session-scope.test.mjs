// Settings, paid consent and budget belong to the session that owns them
// (SPEC #19: Window, spaces and sessions), through the production bridge,
// daemon and HTTP/SSE with two fake terminals and a fake provider: no tab
// inherits another's consent, sees a credential, or spends on a denied or
// stale request.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { browserPost, cookieOf, modPost, openWindow, terminals } from './clients.mjs'
import { startFakeOpenAI } from './fake-openai.mjs'

const api = await startFakeOpenAI()
test.after(() => api.close())

const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 50)) }
  return false
}

// The OS user's config: one paid engine whose answers come a second late, and its key.
const PAID = { type: 'openai-compatible', label: 'Paid API', baseUrl: api.url, model: 'late-model' }
function writeConfig(t, settings, key = 'old-key') {
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({ profiles: { paid: PAID }, ...settings }))
  writeKey(t, key)
}
// A key file edit, as the developer would make it: the destination and catalog stay the same.
const writeKey = (t, key) => writeFileSync(join(t.tmp, 'config', 'keys.json'), JSON.stringify({ paid: { baseUrl: api.url, key } }))

// Terminals joined one after the other, each with its own session id.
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

// What a window opening now gets for the tab of `c`.
async function snapshotOf(c, cookie) {
  const w = await openWindow(c.result.url, cookie)
  try {
    assert.ok(await waitFor(() => w.snapshot(c.result.tab)))
    return w.snapshot(c.result.tab)
  } finally { await w.close() }
}
// The tab of `c` consents to auto-mirror on the paid route its window shows.
async function consent(c, cookie) {
  const { mirrorRoute } = await snapshotOf(c, cookie)
  assert.equal(mirrorRoute.kind, 'paid')
  assert.equal((await browserPost(c, cookie, '/settings', c.result.tab, { autoTranslate: true, mirrorRoute })).status, 204)
  assert.equal((await snapshotOf(c, cookie)).settings.autoTranslate, true)
}
const reply = (uuid, text) => ({ kind: 'reply', uuid, index: 0, text })
const blockOf = (w, c, uuid) => w.tab(c.result.tab).filter(f => f.event === 'block' && f.data.uuid === uuid).at(-1)?.data
const paidCalls = since => api.requests.slice(since).filter(r => r.body.model === 'late-model')

test('a key file edit withdraws every tab’s paid consent before the next dispatch, queued automatic work included', async () => {
  const t = terminals()
  try {
    writeConfig(t, { language: 'he', mirrorMode: 'smart', smartEngine: 'paid' })
    const [a, b] = await joinAll(t, 'session-a', 'session-b')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)))
      assert.equal((await w.view(a.result.tab)).status, 204, 'the window shows A')
      await consent(a, cookie)
      await consent(b, cookie)
      const before = api.requests.length
      assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [reply('a1', 'First.')] })).status, 204)
      assert.ok(await waitFor(() => paidCalls(before).length === 1), 'the first block is dispatched')
      assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [reply('a2', 'Queued.')] })).status, 204)
      writeKey(t, 'new-key')

      assert.ok(await waitFor(() => blockOf(w, a, 'a1')?.translation && blockOf(w, a, 'a2')?.isTranslating === false), w.raw())
      assert.equal(blockOf(w, a, 'a2').translation, undefined, 'the queued block was not translated')
      assert.deepEqual(paidCalls(before).map(r => r.authorization), ['Bearer old-key'], 'nothing went out with the new key')
      for (const c of [a, b]) {
        const s = await snapshotOf(c, cookie)
        assert.equal(s.settings.autoTranslate, false, 'consent is withdrawn in each tab')
        assert.deepEqual(s.mirrorNotice, { key: 'autoConsent' })
      }
      assert.equal((await w.view(b.result.tab)).status, 204, 'the window shows B')
      assert.equal((await modPost(b, '/mirror', { session: 'session-b', blocks: [reply('b1', 'Later.')] })).status, 204)
      await new Promise(r => setTimeout(r, 300))
      assert.equal(paidCalls(before).length, 1, 'B spends nothing without fresh consent')

      assert.equal((await w.view(a.result.tab)).status, 204, 'the window shows A again')
      await consent(a, cookie)
      assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [reply('a3', 'Approved again.')] })).status, 204)
      assert.ok(await waitFor(() => blockOf(w, a, 'a3')?.translation))
      assert.deepEqual(paidCalls(before).map(r => r.authorization), ['Bearer old-key', 'Bearer new-key'])
      assert.doesNotMatch(w.raw(), /old-key|new-key/, 'no key reaches the window')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('replacing or removing a key in one tab’s profile editor withdraws paid consent in every tab', async () => {
  const t = terminals()
  try {
    writeConfig(t, { language: 'he', mirrorMode: 'smart', smartEngine: 'paid' })
    const [a, b] = await joinAll(t, 'session-a', 'session-b')
    const cookie = await cookieOf(a)
    const editor = { id: 'paid', label: PAID.label, baseUrl: PAID.baseUrl, model: PAID.model }
    for (const key of ['replaced-key', '']) {
      await consent(a, cookie)
      await consent(b, cookie)
      const { engines } = await snapshotOf(b, cookie)
      const revision = engines.find(e => e.id === 'paid').revision
      assert.equal((await browserPost(b, cookie, '/profiles', '', { ...editor, revision, key })).status, 204)
      for (const c of [a, b]) {
        const s = await snapshotOf(c, cookie)
        assert.equal(s.settings.autoTranslate, false, `consent is withdrawn after ${key ? 'replacing' : 'removing'} the key`)
        assert.equal(s.engines.find(e => e.id === 'paid').hasKey, !!key)
        assert.ok(!JSON.stringify(s).includes('replaced-key'), 'no key reaches a window')
      }
    }
  } finally { t.cleanup() }
})

test('an Ask or Translate queued before a key edit is refused instead of spending with the new key', async () => {
  const t = terminals()
  try {
    writeConfig(t, { language: 'he', mirrorMode: 'smart', smartEngine: 'paid', askEngine: 'paid' })
    const [a] = await joinAll(t, 'session-a')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab)))
      const { engines } = w.snapshot(a.result.tab)
      const engine = { id: 'paid', revision: engines.find(e => e.id === 'paid').revision }
      assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [reply('m1', 'One.'), reply('m2', 'Two.')] })).status, 204)
      const keys = (await snapshotOf(a, cookie)).mirror.blocks.map(x => x.key)
      const before = api.requests.length
      for (const question of ['first', 'second']) {
        assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question, engine })).status, 204)
      }
      for (const key of keys) assert.equal((await browserPost(a, cookie, '/translate', a.result.tab, { keys: [key], engine })).status, 204)
      assert.ok(await waitFor(() => paidCalls(before).length === 2), 'one Ask and one Translate are dispatched')
      writeKey(t, 'new-key')

      const answers = () => w.tab(a.result.tab).filter(f => f.event === 'msg' && f.data.kind === 'answer' && f.data.done).map(f => f.data)
      assert.ok(await waitFor(() => answers().length === 2 && blockOf(w, a, 'm2')?.error), w.raw())
      assert.equal(answers()[0].error, undefined, 'the dispatched Ask finishes')
      assert.equal(answers()[1].error.key, 'engineChanged', 'the queued Ask asks for a deliberate retry')
      assert.equal(blockOf(w, a, 'm2').error.key, 'engineChanged', 'the queued Translate asks for a deliberate retry')
      assert.equal(blockOf(w, a, 'm2').translation, undefined)
      assert.deepEqual(paidCalls(before).map(r => r.authorization), ['Bearer old-key', 'Bearer old-key'], 'nothing went out with the new key')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('a settings edit in one tab becomes the next join’s default while the other tab keeps its choices, and paid consent is never inherited', async () => {
  const t = terminals()
  try {
    writeConfig(t, { language: 'he', mirrorMode: 'smart', smartEngine: 'paid' })
    const [a, b] = await joinAll(t, 'session-a', 'session-b')
    const cookie = await cookieOf(a)
    await consent(a, cookie)
    assert.equal((await browserPost(a, cookie, '/settings', a.result.tab, { language: 'es', style: 'explain-simply', scope: 'full' })).status, 204)
    const edited = await snapshotOf(a, cookie)
    assert.deepEqual([edited.settings.language, edited.settings.style, edited.settings.scope], ['es', 'explain-simply', 'full'])
    const saved = JSON.parse(readFileSync(join(t.tmp, 'config', 'settings.json'), 'utf8'))
    assert.deepEqual([saved.language, saved.style, saved.scope], ['es', 'explain-simply', 'full'], 'saved as the defaults')
    assert.ok(saved.profiles.paid, 'the profiles stay in the file')
    const kept = await snapshotOf(b, cookie)
    assert.deepEqual([kept.settings.language, kept.settings.style, kept.settings.scope], ['he', 'as-written', 'last'], 'B keeps its choices')

    await consent(a, cookie)
    const [c] = await joinAll(t, 'session-c')
    const joined = await snapshotOf(c, cookie)
    assert.deepEqual([joined.settings.language, joined.settings.style, joined.settings.scope], ['es', 'explain-simply', 'full'], 'a new join starts from A’s edit')
    assert.equal(joined.settings.autoTranslate, false, 'A’s paid consent is not inherited')
    assert.deepEqual(joined.mirrorNotice, { key: 'autoConsent' })
    assert.equal((await snapshotOf(b, cookie)).settings.language, 'he', 'joining C left B alone')
  } finally { t.cleanup() }
})

test('budget estimates, cancellation, late usage, the warning and the engine switch stay with the tab that owns them', async () => {
  const t = terminals()
  try {
    writeConfig(t, { askEngine: 'claude-haiku' })
    const [a, b] = await joinAll(t, 'session-a', 'session-b')
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab) && w.snapshot(b.result.tab)))
      // Investigate estimates come from the owner's own transcript, and its confirmation works nowhere else.
      await modPost(a, '/transcript', { session: 'session-a', messages: [{ role: 'user', text: '12345678', isPrompt: true, tools: [] }] })
      await modPost(b, '/transcript', { session: 'session-b', messages: [{ role: 'user', text: 'x'.repeat(400), isPrompt: true, tools: [] }] })
      const quote = async c => (await browserPost(c, cookie, '/investigate', c.result.tab, { question: 'Which files?' })).json()
      const [qa, qb] = [await quote(a), await quote(b)]
      assert.deepEqual([qa.estimate, qb.estimate], [2, 100])
      assert.equal((await browserPost(b, cookie, '/investigate', b.result.tab, { question: 'Which files?', confirmation: qa.confirmation })).status, 409, "A's confirmation cannot start B's Investigate")

      // A's call, cancelled: B's tab cannot cancel it, and its late usage counts once, for A only.
      assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'one SLOW', engine: { id: 'claude-haiku' } })).status, 204)
      assert.ok(await waitFor(() => a.lines.some(m => m.type === 'haiku')))
      const running = w.tab(a.result.tab).find(f => f.event === 'msg' && f.data.kind === 'answer').data
      assert.equal((await browserPost(b, cookie, '/cancel', b.result.tab, { id: running.id })).status, 204)
      assert.equal((await browserPost(a, cookie, '/cancel', a.result.tab, { id: running.id })).status, 204)
      const done = () => w.tab(a.result.tab).find(f => f.event === 'msg' && f.data.id === running.id && f.data.done)?.data
      assert.ok(await waitFor(done))
      assert.equal(done().meta.isCancelled, true)
      const { id } = a.lines.find(m => m.type === 'haiku')
      const late = { id, ok: false, reason: 'empty-reply', usage: { input_tokens: 1599999, output_tokens: 1, cache_read_input_tokens: 50000 } }
      assert.equal((await modPost(b, '/model-result', late)).status, 409, 'B cannot report A’s usage')
      assert.equal((await modPost(a, '/model-result', late)).status, 204)
      assert.equal((await modPost(a, '/model-result', late)).status, 409, 'counted once')
      assert.ok(await waitFor(() => w.tab(a.result.tab).some(f => f.event === 'usage' && f.data.estimatedBudgetTokens === 1_600_000)), 'A’s window crosses the warning')
      assert.deepEqual((await snapshotOf(a, cookie)).usage, { claudeQuota: 1_650_000, estimatedBudgetTokens: 1_600_000 })
      assert.deepEqual((await snapshotOf(b, cookie)).usage, { claudeQuota: 0, estimatedBudgetTokens: 0 }, 'B’s estimate is its own')
      assert.ok(!w.tab(b.result.tab).some(f => f.event === 'usage'), 'B’s tab is never told of A’s usage')

      // The budget warning's engine switch is a settings write to the owner's tab.
      assert.equal((await browserPost(a, cookie, '/settings', a.result.tab, { askEngine: 'paid' })).status, 204)
      assert.equal((await snapshotOf(a, cookie)).settings.askEngine, 'paid')
      assert.equal((await snapshotOf(b, cookie)).settings.askEngine, 'claude-haiku', 'B keeps spending only as it chose')
    } finally { await w.close() }
  } finally { t.cleanup() }
})
