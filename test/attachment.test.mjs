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
function userScope() {
  const dir = mkdtempSync(join(tmpdir(), 'sidechat-attach-'))
  const config = join(dir, 'config')
  mkdirSync(config)
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    profiles: {
      test: { type: 'openai-compatible', label: 'Test API', baseUrl: api.url, model: 'test-model' },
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
function attach({ dir, user }, session, defaults = {}) {
  const events = []
  const commands = []
  const children = []
  const attachment = createAttachment({
    user, session, cwd: dir, defaults, dir,
    send: (event, data) => events.push({ event, data: structuredClone(data) }),
    isWatched: () => true,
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
    assert.match(ended.error, /^Interrupted: .*Ask again/, 'an uncertain answer asks for a deliberate retry')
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
  assert.match(refused.error, /session changed.*ask again/i)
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
  for (const m of answers) assert.match(m.error, /^Interrupted: /)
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
