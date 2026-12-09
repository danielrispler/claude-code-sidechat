// Two terminal attachments in one process, with fake engines: each keeps its
// own transcript, Mirror, Ask thread, model calls, usage, settings and helpers.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createAttachment } from '../server/attachment.mjs'
import { profileStore } from '../server/profile-store.mjs'
import { spawnHelper } from '../server/platform.mjs'
import { createUserScope } from '../server/user-scope.mjs'
import { startFakeOpenAI } from './fake-openai.mjs'

const api = await startFakeOpenAI()
test.after(() => api.close())
const STUB_CLI = fileURLToPath(new URL('stub-cli.mjs', import.meta.url))
// The hung stub records its pid here; the tests read pids from the helpers each attachment started.
process.env.STUB_CLI_PID = join(mkdtempSync(join(tmpdir(), 'sidechat-attach-')), 'cli.pid')

// The OS user's shared config: one fake OpenAI-compatible engine and one CLI that never answers.
function userScope(model = 'test-model') {
  const dir = mkdtempSync(join(tmpdir(), 'sidechat-attach-'))
  const config = join(dir, 'config')
  mkdirSync(config)
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    profiles: {
      test: { type: 'openai-compatible', label: 'Test API', baseUrl: api.url, model },
      late: { type: 'openai-compatible', label: 'Late API', baseUrl: api.url, model: 'late-model' },
    },
    cliProfiles: { hung: { command: process.execPath, args: [STUB_CLI, '--hang'], promptVia: 'stdin' } },
    cliNoticeShown: true,
  }))
  writeFileSync(join(config, 'keys.json'), JSON.stringify({ test: 'test-key', late: 'test-key' }))
  const store = profileStore(config)
  return { dir, user: createUserScope({ store, stored: store.settings(), log: () => {} }) }
}

// The Apple helper stand-in: always ready, marks what it translates.
const apple = { check: async () => ({ state: 'ready' }), translate: async texts => texts.map(t => `T:${t}`) }

// An attachment with a window open, recording what it sends, the model commands it delivers and the helpers it starts.
function attach({ dir, user }, session, defaults = {}, isWatched = () => true) {
  const events = []
  const commands = []
  const children = []
  const attachment = createAttachment({
    user, session, cwd: dir, defaults, dir,
    send: (event, data) => events.push({ event, data: structuredClone(data) }),
    isWatched,
    deliver: command => commands.push(command),
    startHelper: (...args) => { const child = spawnHelper(...args); children.push(child); return child },
    apple, log: () => {},
  })
  return { attachment, events, commands, children }
}

const waitFor = async (check, what, ms = 5000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await new Promise(r => setTimeout(r, 20))
  }
  throw Error(`timed out waiting for ${what}`)
}
const answer = (s, id) => waitFor(() => s.events.findLast(e => e.event === 'msg' && e.data.kind === 'answer' && e.data.done && (!id || e.data.id === id))?.data, 'a finished answer')
const shown = (s, id) => {
  const { engines, settings } = s.attachment.snapshot()
  const engine = id ?? settings.askEngine
  return { id: engine, revision: engines.find(e => e.id === engine).revision }
}
const ask = (s, question) => s.attachment.ask({ question, engine: shown(s) })
const isAlive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const result = (id, text) => ({ id, ok: true, text, usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } })

test('two attachments keep their own transcript and Ask thread', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { askEngine: 'test' })
  const b = attach(scope, 'session-b', { askEngine: 'test' })
  a.attachment.receiveTranscript({ session: 'session-a', messages: [{ role: 'user', text: 'GOAL-A', isPrompt: true, tools: [] }] })
  b.attachment.receiveTranscript({ session: 'session-b', messages: [{ role: 'user', text: 'GOAL-B', isPrompt: true, tools: [] }] })
  const before = api.requests.length
  ask(a, 'question for A')
  await answer(a)
  ask(b, 'question for B')
  await answer(b)

  const sent = api.requests.slice(before).map(r => JSON.stringify(r.body.messages))
  assert.match(sent[0], /GOAL-A[\s\S]*question for A/)
  assert.doesNotMatch(sent[0], /GOAL-B|question for B/)
  assert.match(sent[1], /GOAL-B[\s\S]*question for B/)
  assert.doesNotMatch(sent[1], /GOAL-A|question for A/, 'B sees neither A’s transcript nor A’s thread')
  assert.deepEqual(a.attachment.snapshot().chat.filter(m => m.kind === 'user').map(m => m.text), ['question for A'])
  assert.deepEqual(b.attachment.snapshot().chat.filter(m => m.kind === 'user').map(m => m.text), ['question for B'])
  assert.ok(b.events.every(e => !JSON.stringify(e.data).includes('question for A')), 'nothing of A reaches B’s window')
})

test('model commands go to their own mod, and a result counts only for the attachment that asked', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { askEngine: 'claude-haiku' })
  const b = attach(scope, 'session-b', { askEngine: 'claude-haiku' })
  ask(a, 'A asks')
  const command = await waitFor(() => a.commands.find(c => c.type === 'haiku'), 'A’s model command')
  assert.equal(b.commands.length, 0, 'B’s mod gets nothing')
  assert.match(command.prompt, /A asks/)

  assert.equal(b.attachment.receiveModelResult(result(command.id, 'injected')), false, 'B refuses A’s result')
  assert.equal(b.attachment.snapshot().usage.claudeQuota, 0)
  assert.equal(a.attachment.receiveModelResult(result(command.id, 'for A')), true)
  assert.equal((await answer(a)).text, 'for A')
  assert.equal(a.attachment.snapshot().usage.claudeQuota, 107)
  assert.equal(b.attachment.snapshot().usage.claudeQuota, 0)
})

test('Cancel in one attachment leaves the other’s call running, and the late usage counts once for its owner', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { askEngine: 'claude-haiku' })
  const b = attach(scope, 'session-b', { askEngine: 'claude-haiku' })
  ask(a, 'A asks')
  ask(b, 'B asks')
  const [ca, cb] = await Promise.all([a, b].map(s => waitFor(() => s.commands[0], 'a model command')))
  const running = a.attachment.snapshot().chat.find(m => m.kind === 'answer')
  b.attachment.cancel({ id: running.id })
  a.attachment.cancel({ id: running.id })
  assert.equal((await answer(a)).meta.isCancelled, true)
  assert.equal(a.attachment.receiveModelResult(result(ca.id, 'late')), true)
  assert.equal(a.attachment.receiveModelResult(result(ca.id, 'late')), false, 'a repeated result is not counted again')
  assert.equal(a.attachment.snapshot().usage.claudeQuota, 107)
  assert.ok(!a.attachment.snapshot().chat.find(m => m.id === running.id).text.includes('late'), 'the late text is dropped')

  assert.equal(b.attachment.snapshot().chat.find(m => m.kind === 'answer').done, false, 'B’s answer still runs')
  b.attachment.receiveModelResult(result(cb.id, 'for B'))
  assert.equal((await answer(b)).text, 'for B')
  assert.equal(b.attachment.snapshot().usage.claudeQuota, 107)
})

test('settings and paid consent belong to the attachment that chose them', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a')
  const b = attach(scope, 'session-b')
  const paid = { language: 'he', mirrorMode: 'smart', smartEngine: 'test' }
  a.attachment.updateSettings(paid)
  a.attachment.updateSettings({ autoTranslate: true })
  assert.equal(a.attachment.snapshot().settings.autoTranslate, true, 'A consented')
  assert.equal(b.attachment.snapshot().settings.language, 'en', 'B keeps its language')
  assert.equal(b.attachment.snapshot().settings.mirrorMode, 'fast')

  b.attachment.updateSettings(paid)
  assert.equal(b.attachment.snapshot().settings.autoTranslate, false, 'B needs its own consent for the same paid route')
  assert.equal(a.attachment.snapshot().settings.autoTranslate, true, 'B’s change leaves A’s consent alone')
})

test('each attachment holds and translates its own Mirror blocks, even for the same session rows', async () => {
  const scope = userScope()
  const a = attach(scope, 'same-session', { language: 'he', mirrorMode: 'smart', smartEngine: 'test' })
  const b = attach(scope, 'same-session', { language: 'he', mirrorMode: 'smart', smartEngine: 'test' })
  const blocks = [{ kind: 'reply', uuid: 'r1', index: 0, text: 'Done.' }]
  a.attachment.receiveMirror({ session: 'same-session', isOpening: true, blocks })
  b.attachment.receiveMirror({ session: 'same-session', isOpening: true, blocks })
  const [ka, kb] = [a, b].map(s => s.attachment.snapshot().mirror.blocks.map(x => x.key))
  assert.equal(ka.length, 1)
  assert.deepEqual(kb, ka, 'B holds the row too')

  a.attachment.translate({ keys: ka, engine: shown(a, 'test') })
  await waitFor(() => a.attachment.snapshot().mirror.blocks[0].translation, 'A’s translation')
  assert.equal(b.attachment.snapshot().mirror.blocks[0].translation, undefined, 'B’s copy is untranslated')
  assert.ok(!b.events.some(e => e.event === 'block' && e.data.translation), 'B’s window never sees A’s translation')
})

test('a one-message retry accepts only a current mirror engine and spends once with its key', async () => {
  const a = attach(userScope(), 'session-a', { language: 'he', smartEngine: 'claude-haiku' })
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, blocks: [
    { kind: 'reply', uuid: 'r1', index: 0, text: 'Check `code`.' },
  ] })
  const keys = a.attachment.snapshot().mirror.blocks.map(b => b.key)
  const retry = engine => a.attachment.translate({ keys, retry: true, engine })
  const before = api.requests.length
  for (const engine of [shown(a, 'claude-fork'), shown(a, 'hung'), { id: 'test', revision: 'old' }, { id: 'unknown' }, null]) {
    assert.equal(retry(engine), 409)
  }
  assert.equal(retry(shown(a, 'test')), undefined, 'the chosen API engine is accepted')
  await waitFor(() => a.attachment.snapshot().mirror.blocks[0].translation, 'the chosen translation')
  assert.deepEqual(api.requests.slice(before).map(r => [r.body.model, r.authorization]), [['test-model', 'Bearer test-key']])
  assert.equal(a.attachment.snapshot().mirror.blocks[0].translationLanguage, 'he', 'a one-message engine records the language too')
  assert.equal(a.commands.length, 0)
  assert.equal(a.attachment.snapshot().settings.smartEngine, 'claude-haiku')
})

test('Translate without Retry must name the selected Smart engine: a stale one is refused and spends nothing', async () => {
  const a = attach(userScope(), 'session-a', { language: 'he', smartEngine: 'test' })
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, blocks: [{ kind: 'reply', uuid: 'r1', index: 0, text: 'Done.' }] })
  const keys = a.attachment.snapshot().mirror.blocks.map(b => b.key)
  const before = api.requests.length
  assert.equal(a.attachment.translate({ keys, engine: shown(a, 'late') }), 409)
  assert.ok(!a.attachment.snapshot().mirror.blocks[0].isTranslating)
  assert.equal(api.requests.length, before)
})

test('a one-message engine whose key changed during translation cannot spend on a protected-text retry', async () => {
  const scope = userScope('late-model')
  const a = attach(scope, 'session-a', { language: 'he' })
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, blocks: [
    { kind: 'reply', uuid: 'r1', index: 0, text: 'Check `original`.' },
  ] })
  const [block] = a.attachment.snapshot().mirror.blocks
  const before = api.requests.length
  a.attachment.translate({ keys: [block.key], retry: true, engine: shown(a, 'test') })
  await waitFor(() => api.requests.length > before, 'the first call to the chosen engine')
  writeFileSync(join(scope.dir, 'config', 'keys.json'), JSON.stringify({ test: { baseUrl: api.url, key: 'new-key' } }))
  await waitFor(() => !a.attachment.snapshot().mirror.blocks[0].isTranslating, 'the translation to settle')
  assert.equal(api.requests.length - before, 1)
  assert.equal(a.attachment.snapshot().mirror.blocks[0].translation, undefined)
})

test('closing one attachment kills its own helpers and interrupts its work, while the other keeps running', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { askEngine: 'hung' })
  const b = attach(scope, 'session-b', { askEngine: 'hung' })
  ask(a, 'A asks')
  ask(b, 'B asks')
  const [ca, cb] = await Promise.all([a, b].map(s => waitFor(() => s.children[0], 'a CLI helper')))
  try {
    await a.attachment.close()
    const ended = await answer(a)
    assert.equal(ended.error.key, 'askInterrupted', 'an uncertain answer asks for a deliberate retry')
    assert.equal(ended.meta.isCancelled, undefined)
    await waitFor(() => !isAlive(ca.pid), 'A’s helper to die')
    assert.ok(isAlive(cb.pid), 'B’s helper lives')
    assert.equal(b.attachment.snapshot().chat.find(m => m.kind === 'answer').done, false, 'B’s answer still runs')
  } finally { await b.attachment.close() }
  await waitFor(() => !isAlive(cb.pid), 'B’s helper to die')
})

test('a call its mod refused for an ended session settles as a session change, and costs nothing', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { askEngine: 'claude-haiku' })
  ask(a, 'asked before the clear')
  const [command] = await waitFor(() => a.commands.length && a.commands, 'the Claude call')
  assert.equal(command.session, 'session-a')
  a.attachment.boundary({ session: 'session-a', reason: 'clear' })
  assert.ok(a.attachment.receiveModelResult({ id: command.id, ok: false, reason: 'stale-session' }))
  const refused = await answer(a)
  assert.equal(refused.error.key, 'askSessionChanged')
  assert.equal(a.attachment.snapshot().usage.claudeQuota, 0)
  await a.attachment.close()
})

test('Asks queued behind a /clear settle as Interrupted when the attachment closes before the new session is known', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { askEngine: 'test' })
  a.attachment.boundary({ session: 'session-a', reason: 'clear' })
  ask(a, 'first, waiting for the new session')
  ask(a, 'second, queued behind it')
  await a.attachment.close()
  const answers = await waitFor(() => {
    const all = a.attachment.snapshot().chat.filter(m => m.kind === 'answer')
    return all.length === 2 && all.every(m => m.done) && all
  }, 'both Asks to settle')
  for (const m of answers) assert.equal(m.error.key, 'askInterrupted')
})

test('a keyed error reaches the next Ask’s engine as the English message, not the key', async () => {
  const a = attach(userScope(''), 'session-a', { askEngine: 'test' })
  ask(a, 'first')
  assert.equal((await answer(a)).error.key, 'missingModel')
  a.attachment.updateSettings({ askEngine: 'late' })
  const before = api.requests.length
  ask(a, 'second')
  await waitFor(() => api.requests.length > before, 'the second Ask')
  const turns = api.requests.at(-1).body.messages.map(m => m.content)
  assert.ok(turns.includes('Error: The profile has no model ID.'), JSON.stringify(turns))
  await a.attachment.close()
})

// A free-text language and zh-TW have no code: the language is recorded as set.
for (const [from, to] of [['he', 'ar'], ['zh-TW', 'Ladino in Hebrew letters']]) {
  test(`after a switch from ${from} to ${to}, a turn translated into ${from} keeps it, translates again on request, and is skipped once in ${to}`, async () => {
    const scope = userScope()
    const a = attach(scope, 'session-a', { language: from, mirrorMode: 'smart', smartEngine: 'test' })
    a.attachment.receiveMirror({ session: 'session-a', isOpening: true, blocks: [{ kind: 'reply', uuid: 'r1', index: 0, text: 'Done.' }] })
    const block = () => a.attachment.snapshot().mirror.blocks[0]
    const translate = () => a.attachment.translate({ keys: [block().key], engine: shown(a, 'test') })
    translate()
    await waitFor(() => block().translation !== undefined && !block().isTranslating, `the ${from} translation`)
    const old = block().translation
    assert.equal(block().translationLanguage, from)

    a.attachment.updateSettings({ language: to })
    assert.equal(block().translation, old, 'the old translation stays')
    assert.equal(block().translationLanguage, from)

    const before = api.requests.length
    translate()
    await waitFor(() => block().translationLanguage === to && !block().isTranslating, `the ${to} translation`)
    assert.equal(api.requests.length - before, 1, 'one call for the new language')

    translate()
    assert.equal(block().isTranslating, false, 'a turn already in the current language is skipped')
    assert.equal(api.requests.length - before, 1)
  })
}

test('a translation queued under the old language never lands after a switch, and the next request goes out for the new one', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { language: 'he', mirrorMode: 'smart', smartEngine: 'late' })
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, blocks: [
    { kind: 'reply', uuid: 'r1', index: 0, text: 'First.' },
    { kind: 'reply', uuid: 'r2', index: 0, text: 'Second.' },
  ] })
  const [first, second] = a.attachment.snapshot().mirror.blocks
  const before = api.requests.length
  a.attachment.translate({ keys: [first.key, second.key], engine: shown(a, 'late') })
  await waitFor(() => api.requests.length > before, 'the first block’s call')
  a.attachment.updateSettings({ language: 'ar' })
  // Queued behind the Hebrew call still running, so it ends after that call has come back.
  a.attachment.translate({ keys: [second.key], engine: shown(a, 'late') })
  await waitFor(() => second.lang === 'ar' && !second.isTranslating, 'the Arabic translation')
  assert.equal(first.translation, undefined, 'the Hebrew call’s answer never lands')
  assert.equal(first.isTranslating, false)
  assert.deepEqual(api.requests.slice(before).map(r => r.body.messages.at(-1).content), ['First.', 'Second.'], 'the queued Hebrew call never went out')
  assert.match(api.requests.at(-1).body.messages[0].content, /Arabic/)
})

test('Mirror translations still queued when the attachment closes are never sent', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { language: 'he', mirrorMode: 'smart', smartEngine: 'test' })
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, blocks: [
    { kind: 'reply', uuid: 'r1', index: 0, text: 'First.' },
    { kind: 'reply', uuid: 'r2', index: 0, text: 'Second.' },
  ] })
  const keys = a.attachment.snapshot().mirror.blocks.map(x => x.key)
  const before = api.requests.length
  a.attachment.translate({ keys, engine: shown(a, 'test') })
  await waitFor(() => api.requests.length > before, 'the first block’s call')
  await a.attachment.close()
  await waitFor(() => a.attachment.snapshot().mirror.blocks.every(b => !b.isTranslating), 'the queue to drain')
  assert.equal(api.requests.length - before, 1, 'only the call already in flight went out')
})

test('settings events and snapshots deliver the pack for the saved target language', () => {
  const { attachment, events } = attach(userScope(), 'pack-test')
  for (const language of ['he', 'th', 'he', 'Klingon']) {
    attachment.updateSettings({ language })
    const snapshot = attachment.snapshot()
    const event = events.findLast(e => e.event === 'settings').data
    for (const { pack } of [snapshot, event]) {
      if (language === 'he') {
        assert.equal(pack?.strings.settings, 'הגדרות')
        assert.equal(pack.lang, 'he')
        assert.equal(pack.dir, 'rtl')
      } else assert.equal(pack, null)
    }
  }
})

// Turns from before Sidechat joined, as the mod reads them from the session message list.
const history = [
  { kind: 'prompt', text: 'Before Sidechat.' },
  { kind: 'reply', text: 'Earlier answer.' },
  { kind: 'tool', text: 'Bash {"command":"ls"}' },
]

test('automatic catch-up translates an Earlier turn on Fast and pass-through while watched with Auto-mirror on', async () => {
  for (const [language, via] of [['he', 'fast'], ['en', 'pass-through']]) {
    const { attachment } = attach(userScope(), 'session-a', { language })
    attachment.windowOpened()
    await waitFor(() => attachment.snapshot().fast.state === 'ready', 'Fast ready')
    attachment.receiveMirror({ session: 'session-a', history })
    const block = attachment.snapshot().mirror.blocks[0]
    assert.equal(attachment.translate({ automatic: true, keys: [block.key] }), 202)
    await waitFor(() => block.translation !== undefined, 'automatic catch-up')
    assert.deepEqual([block.via, block.translationLanguage], [via, language])
    await attachment.close()
  }
})

test('automatic catch-up ignores paid consent, Auto-mirror off, an unwatched tab and a route still checking', async () => {
  let watched = true
  const { attachment, events } = attach(userScope(), 'session-a', { language: 'he', smartEngine: 'test' }, () => watched)
  attachment.receiveMirror({ session: 'session-a', history: [history[0]] })
  const block = attachment.snapshot().mirror.blocks[0]
  const before = api.requests.length
  const ignored = reason => {
    const start = events.length
    assert.equal(attachment.translate({ automatic: true, keys: [block.key], engine: shown({ attachment }, 'test'), retry: true }), undefined)
    assert.equal(events.slice(start).some(e => e.event === 'block'), false, reason)
  }
  ignored('checking')
  attachment.windowOpened()
  await waitFor(() => attachment.snapshot().fast.state === 'ready', 'Fast ready')
  watched = false
  ignored('unwatched')
  watched = true
  attachment.updateSettings({ autoTranslate: false })
  ignored('Auto-mirror off')
  attachment.updateSettings({ mirrorMode: 'smart' })
  attachment.updateSettings({ autoTranslate: true })
  assert.equal(attachment.snapshot().settings.autoTranslate, true)
  ignored('paid with consent')
  assert.equal(api.requests.length, before)
  await attachment.close()
})

test('earlier history becomes keyed Earlier turn blocks ahead of the buffer, and an explicit Translate translates one', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { language: 'he', mirrorMode: 'smart', smartEngine: 'test' })
  a.attachment.updateSettings({ autoTranslate: true })
  const before = api.requests.length
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, history, blocks: [{ kind: 'prompt', uuid: 'p1', index: 0, text: 'In the buffer.', n: 1 }] })
  const { mirror } = a.attachment.snapshot()
  assert.equal('history' in mirror, false, 'no separate history list')
  assert.deepEqual(mirror.blocks.map(b => [b.kind, b.text ?? `${b.tool} ${b.input}`]), [
    ['prompt', 'Before Sidechat.'], ['reply', 'Earlier answer.'], ['tool', 'Bash {"command":"ls"}'], ['prompt', 'In the buffer.'],
  ])
  const earlier = mirror.blocks.slice(0, 3)
  assert.ok(earlier.every(b => typeof b.key === 'string' && b.isEarlier === true && b.isNew === false), 'keyed Earlier turns')
  assert.equal(new Set(mirror.blocks.map(b => b.key)).size, 4)
  const shownOrder = a.events.filter(e => e.event === 'block').map(e => e.data.key)
  assert.deepEqual(shownOrder, mirror.blocks.map(b => b.key), 'the window gets them in order')
  assert.ok(mirror.blocks.every((b, i) => i === 0 || mirror.blocks[i - 1].seq < b.seq), 'they sort first in the timeline')

  await new Promise(r => setTimeout(r, 200))
  assert.equal(api.requests.length, before, 'nothing translates an Earlier turn on its own, even with paid Auto-mirror')
  a.attachment.translate({ keys: [earlier[1].key], engine: shown(a, 'test') })
  const done = await waitFor(() => a.attachment.snapshot().mirror.blocks.find(b => b.key === earlier[1].key).translation, 'the Earlier turn’s translation')
  assert.equal(done, 'שלום `code`')
  assert.equal(api.requests.length - before, 1)
  assert.match(JSON.stringify(api.requests.at(-1).body.messages), /Earlier answer\./)
  await a.attachment.close()
})

test('history sent again, or a replay after a reconnect, never duplicates an Earlier turn nor drops its translation', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { language: 'he', mirrorMode: 'smart', smartEngine: 'test' })
  const p1 = { kind: 'prompt', uuid: 'p1', index: 0, text: 'In the buffer.', n: 1 }
  const r1 = { kind: 'reply', uuid: 'r1', index: 0, text: 'Live.', n: 2 }
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, history, blocks: [p1] })
  a.attachment.receiveMirror({ session: 'session-a', blocks: [r1] })
  const reply = a.attachment.snapshot().mirror.blocks[1]
  a.attachment.translate({ keys: [reply.key], engine: shown(a, 'test') })
  await waitFor(() => a.attachment.snapshot().mirror.blocks[1].translation, 'the Earlier turn’s translation')

  const shownBefore = a.events.length
  // A second /sidechat sends its opening again; a reconnect replays the buffer.
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, history, blocks: [p1, r1] })
  a.attachment.receiveMirror({ session: 'session-a', replayThrough: 2, blocks: [p1, r1] })
  const { mirror } = a.attachment.snapshot()
  assert.deepEqual(mirror.blocks.map(b => b.text ?? b.tool), ['Before Sidechat.', 'Earlier answer.', 'Bash', 'In the buffer.', 'Live.'])
  assert.equal(mirror.blocks[1].translation, 'שלום `code`', 'the translation stays')
  assert.equal(a.events.length, shownBefore, 'the window is shown nothing new')

  // A longer history that ends at the same place (the mod's list reached further back) adds only the new turn, first.
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, history: [{ kind: 'prompt', text: 'Older still.' }, ...history], blocks: [] })
  assert.deepEqual(a.attachment.snapshot().mirror.blocks.map(b => b.text ?? b.tool), ['Older still.', 'Before Sidechat.', 'Earlier answer.', 'Bash', 'In the buffer.', 'Live.'])
  await a.attachment.close()
})

test('an Earlier turn records its translation language and follows the language-switch rules', async () => {
  const scope = userScope()
  const a = attach(scope, 'session-a', { language: 'he', mirrorMode: 'smart', smartEngine: 'test' })
  a.attachment.receiveMirror({ session: 'session-a', isOpening: true, history, blocks: [] })
  const block = () => a.attachment.snapshot().mirror.blocks[1]
  const translate = () => a.attachment.translate({ keys: [block().key], engine: shown(a, 'test') })
  translate()
  await waitFor(() => block().translation !== undefined && !block().isTranslating, 'the Hebrew translation')
  const old = block().translation
  assert.equal(block().translationLanguage, 'he')

  a.attachment.updateSettings({ language: 'ar' })
  assert.equal(block().translation, old, 'the old translation stays')
  const before = api.requests.length
  translate()
  await waitFor(() => block().translationLanguage === 'ar' && !block().isTranslating, 'the Arabic translation')
  assert.equal(api.requests.length - before, 1, 'one call for the new language')
  translate()
  assert.equal(block().isTranslating, false, 'already in the current language: skipped')
  assert.equal(api.requests.length - before, 1)
  await a.attachment.close()
})
