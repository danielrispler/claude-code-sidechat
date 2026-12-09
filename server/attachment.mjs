// One terminal attachment: a main session's transcript, Mirror and Ask thread,
// with the model calls, usage, settings and consent that belong to it. The
// server routes each request to the attachment it is for; nothing here reaches
// another attachment's data. What the user shares (engine profiles, keys and
// saved defaults) comes in as `user`.

import { createHash, createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { cliCommand } from './cli.mjs'
import { directionOf, isLanguage, normalizeLanguage, targetOf, LANGUAGES } from './language.mjs'
import { windowError, errorForWindow, englishOf } from './window-error.mjs'
import { windowPack } from './packs.mjs'
import { investigate } from './investigate.mjs'
import { keptTerms } from './kept-terms.mjs'
import { keepsFences, keepsSpans, maskProtected, splitMarkdown } from './markdown.mjs'
import { chatCompletion, PRESETS } from './openai.mjs'
import { helperEnv, killTree, shimRefusal } from './platform.mjs'
import { lookupSpace } from './space.mjs'
import { cardPrompt, isPassThrough, mirrorPrompt, sendPrompt, STYLES, tutorPrompt } from './prompts.mjs'

const CALL_TIMEOUT_MS = 120_000
const HISTORY_TURNS = 6
const SOURCE_LANG = 'en' // Claude writes English
const USAGE_KEYS = { in: 'input_tokens', out: 'output_tokens', cached: 'cache_read_input_tokens', written: 'cache_creation_input_tokens' }
const tokensOf = u => u ? Object.fromEntries(Object.entries(USAGE_KEYS).map(([k, key]) => [k, u[key] ?? 0])) : undefined
const claudeQuotaOf = u => u ? Object.values(tokensOf(u)).reduce((a, b) => a + b, 0) : undefined

// What an item written in the target language carries, so the window can show it:
// it keeps its own language and direction when the setting changes later.
const written = (target, text) => ({ lang: target.code, dir: directionOf(target, text) })
// What a block's translation carries: also the language setting as set, never
// the code, which zh-TW and a typed language lack. Another one is untranslated.
const translatedFor = (language, target, text) => ({ ...written(target, text), translationLanguage: language })

// ---- transcript views ------------------------------------------------------
const render = list =>
  list.map(m => [m.text.trim() ? `## ${m.role}\n${m.text}` : '', ...m.tools].filter(Boolean).join('\n\n')).join('\n\n')
const capped = (text, max) => {
  const mark = '[older part cut]\n'
  if (text.length <= max) return text
  return max > mark.length ? `${mark}${text.slice(-(max - mark.length))}` : text.slice(-max)
}

// A Claude call takes one prompt: earlier turns are written out before the last.
const asPrompt = list =>
  list.length === 1 ? list[0].content : list.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n')
// The instruction, then the conversation, as one prompt (the fork and CLI engines).
const withInstruction = (system, list) => [system, asPrompt(list)].filter(Boolean).join('\n\n')

const str = v => (typeof v === 'string' ? v : '')
const list = v => (Array.isArray(v) ? v : [])
// An AskUserQuestion input, as the window draws it: strings only, whatever the model sent.
const questionsOf = input => list(input?.questions).map(q => ({
  header: str(q?.header),
  question: str(q?.question),
  options: list(q?.options).map(o => ({ label: str(o?.label), description: str(o?.description) })),
}))
const TRANSLATABLE = new Set(['prompt', 'reply', 'ask'])
const mirrorsWithoutTranslateClick = (block, route) =>
  block.kind === 'reply' || block.kind === 'ask' || (block.kind === 'prompt' && route.kind === 'free')
// The strings of a card's translation, or undefined unless it is exactly `length` strings.
function parseStrings(text, length) {
  try {
    const out = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
    return Array.isArray(out) && out.length === length && out.every(x => typeof x === 'string') ? out : undefined
  } catch { return undefined }
}
function rejectTranslation(block, via, error = { key: 'changedProtectedText' }) {
  Object.assign(block, { translation: undefined, meta: undefined, lang: undefined, dir: undefined, translationLanguage: undefined, error, via })
}
// Protected text (glossary) a Smart result must keep: in explain simply, only code blocks.
const keepsProtected = (inputs, outputs, style, includeIdentifiers) => keepsFences(inputs, outputs) && (style === 'explain-simply' || keepsSpans(inputs, outputs, includeIdentifiers))

// `ask(strings, isMasked)` gives `{ out, footer }`, `out` the engine's strings or null.
// A result that changed protected text gets one retry with it masked, while
// `mayRetry()` holds; `isChanged` marks a result that failed both. A retry's footer
// counts both calls, so the block shows all it spent.
async function translateKeepingProtected(strings, style, ask, mayRetry, { includeIdentifiers = false } = {}) {
  const first = await ask(strings, false)
  if (!first.out || keepsProtected(strings, first.out, style, includeIdentifiers)) return first
  if (!mayRetry()) return { ...first, out: null, isChanged: true }
  const masks = strings.map(text => maskProtected(text, { isCodeOnly: style === 'explain-simply', includeIdentifiers }))
  const second = await ask(masks.map(m => m.masked), true)
  const footer = bothCalls(first.footer, second.footer)
  const out = second.out?.map((text, i) => masks[i].restore(text))
  return out && !out.includes(null) && keepsProtected(strings, out, style, includeIdentifiers) ? { out, footer } : { out: null, footer, isChanged: true }
}
const add = (a, b) => (a == null && b == null ? undefined : (a ?? 0) + (b ?? 0))
function bothCalls(a, b) {
  const tokens = a.tokens || b.tokens ? Object.fromEntries([...new Set([...Object.keys(a.tokens ?? {}), ...Object.keys(b.tokens ?? {})])].map(k => [k, add(a.tokens?.[k], b.tokens?.[k])])) : undefined
  return { ...b, latencyMs: add(a.latencyMs, b.latencyMs), tokens, claudeQuota: add(a.claudeQuota, b.claudeQuota) }
}
const sameRoute = (a, b) => a?.kind === b.kind && a.token === b.token

// `deliver(command)` hands a model command (a Claude call) to this attachment's
// mod; its result comes back through `receiveModelResult`. `send(event, data)`
// reaches this attachment's window and `isWatched()` says whether the window
// shows this tab, selected and visible: only then does automatic work start.
// `startHelper` spawns a child process; this attachment owns it until `close()`.
// With `env` (its terminal's PATH and Claude config folder), each child runs
// with those in place of the daemon's own.
// `moved()` is told when the session's space or branch changed.
export function createAttachment({ user, session, cwd, env, token, defaults = {}, dir, send, isWatched, isLive = () => true, deliver, startHelper: spawnChild, apple, log, moved = () => {} }) {
  const { profiles } = user
  const PROJECT = basename(cwd)
  let sessionId = session
  let sessionDirectory = cwd

  // ---- state -------------------------------------------------------------
  let messages = [] // transcript from the mod: { role, text, isPrompt, tools[] }
  // One order for mirror blocks and Ask items, so the window shows them as one timeline.
  let seq = 0
  let threadStart = 0
  const sends = new Map() // approved Sends, in this tab only
  const sendQueue = []
  let activeTurn
  // Acceptance can precede turn.start, and completion can beat the result POST.
  // Both must arrive before a second Send can enter the engine's queue. A
  // timeout leaves both awaited until the Send's late outcome.
  let awaitingSendResult, awaitingSendTurn
  const chat = [] // Ask timeline: { id, seq, kind: 'user'|'answer'|'divider', text, meta, done }
  // Mirror turns, kept apart from the Ask thread. `blocks` come from the mod's
  // buffer (POST /mirror), each keyed by session, row uuid, block index and a
  // hash of its content. Earlier turns the buffer missed (the mod's `history`)
  // become blocks too, ahead of the buffer's. A block's translation lives on the
  // block, in memory only: it survives window reloads and goes with the server.
  // `via` names the mirror mode that made it ('smart' until Fast lands), which
  // picks the retry label. An AskUserQuestion block carries its `questions`,
  // and its translation is their prose: [{ header, question, options: [description] }].
  let mirror = { blocks: [] }
  let blockKeys = new Set()
  // The mod numbers its buffer's blocks (`n`) per session; the watermark is the
  // highest applied, so a block pushed again is skipped however it comes.
  let watermark = 0
  const jobs = new WeakMap()
  const translationCache = new WeakMap()
  let activeTranslation // { key, language }: what the blocks show now
  let mirrorQueue = Promise.resolve()
  // Counts the times this tab stopped being watched (`pause`): automatic work
  // queued before the latest is never dispatched, even once it is watched again.
  let watchPeriod = 0
  const helpers = new Set() // child processes this attachment started
  const pendingModel = new Map() // id -> settle, for Claude calls run by the mod
  // Every mod call whose result hasn't come back, settled or not: a cancelled or
  // timed-out call's late result still spends Claude quota, and is counted.
  const unreported = new Map()
  let latestInput
  let pendingQuote
  let usage = { claudeQuota: 0, estimatedBudgetTokens: 0 } // Claude tokens this attachment's mod calls spent
  let askQueue = Promise.resolve()
  let running // the answer being written: { id, controller }; Cancel aborts its controller
  // Whether Fast can run here for `target`: 'checking', 'ready', or 'disabled' with a reason and a fix.
  let fast = { state: 'checking' }
  let fastCheck // the check in flight, if any
  let settings = { language: 'en', style: 'as-written', autoTranslate: false, scope: 'last', askEngine: 'claude-fork', smartEngine: 'claude-haiku', mirrorMode: 'fast' }
  let policy = {
    freeAuto: typeof defaults.freeAuto === 'boolean' ? defaults.freeAuto : defaults.autoTranslate !== false,
    consentedSmartKey: undefined, mirrorNotice: null, consentVersion: 0, route: undefined,
  }
  let title = `sidechat · ${PROJECT}`
  let space // the session directory's space (space.mjs), once looked up
  let titleQueue = Promise.resolve()
  let isClosed = false
  // The session context. A /clear or resume (`boundary`) starts it over at
  // once and holds dispatch (`isWaiting`) until an observation from the mod
  // names another session and its directory. Posts naming a `retired` id (one
  // that ended) are stale. `epoch` counts the boundaries, so work queued for
  // an earlier context is never sent.
  let isWaiting = false
  let retired = new Set()
  let epoch = 0
  let verified = Promise.resolve()
  let verify = () => {}

  // A quote is for the session, directory and Ask thread it was given in. Once
  // confirmed, its Investigate keeps that thread, like any Ask, but never runs
  // for another session or directory.
  const sameContext = quote => quote?.session === sessionId && quote.cwd === sessionDirectory
  const currentQuote = quote => sameContext(quote) && quote.start === threadStart
  function rememberInput(u) {
    if (Number.isFinite(u?.input_tokens)) latestInput = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  }

  // ---- settings and consent ----------------------------------------------
  const VALID = {
    language: isLanguage,
    style: v => STYLES.includes(v),
    autoTranslate: v => typeof v === 'boolean',
    scope: v => v === 'last' || v === 'full',
    askEngine: v => typeof v === 'string' && Object.hasOwn(profiles, v),
    smartEngine: v => typeof v === 'string' && Object.hasOwn(profiles, v) && profiles[v].type !== 'claude-fork' && profiles[v].type !== 'cli',
    mirrorMode: v => v === 'fast' || v === 'smart',
  }
  // Known keys with valid values only, from the saved file or the window.
  const applySettings = patch => {
    if (!patch || typeof patch !== 'object') return
    for (const [key, valid] of Object.entries(VALID)) if (key in patch && valid(patch[key])) settings[key] = patch[key]
    settings.language = normalizeLanguage(settings.language)
  }
  applySettings(defaults)

  function mirrorRoute() {
    const target = targetOf(settings.language)
    if (isPassThrough(target, settings.style)) return { kind: 'free' }
    if (settings.mirrorMode === 'fast' && settings.style === 'as-written') {
      if (fast.state === 'checking' || fast.target !== target.code) return { kind: 'checking' }
      if (fast.state === 'ready') return { kind: 'free' }
    }
    return { kind: 'paid', token: smartRouteKey() }
  }
  // What a Smart translation depends on: the engine's destination and the reader's choices.
  function smartRoute() {
    const profile = profiles[settings.smartEngine]
    return [settings.smartEngine, profile.baseUrl, profile.model, profile.destinationVersion, settings.language, settings.style]
  }
  // What paid consent is given for: the route and the key it spends with, so
  // replacing or removing the key withdraws consent (a translation stays valid).
  const smartRouteKey = () => createHash('sha256').update(JSON.stringify([...smartRoute(), user.credentialOf(settings.smartEngine)])).digest('hex')
  // `previous` is the route consent was last given for: the route as it was before this change.
  function syncMirrorPolicy(previous, choice) {
    const route = mirrorRoute()
    if (!sameRoute(previous, route)) {
      policy.consentVersion++
      policy.consentedSmartKey = undefined
      policy.mirrorNotice = route.kind === 'paid' ? { key: 'autoConsent' } : null
    } else if (typeof choice === 'boolean' && route.kind !== 'checking') {
      policy.consentVersion++
      if (route.kind === 'free') policy.freeAuto = choice
      else policy.consentedSmartKey = choice ? route.token : undefined
      policy.mirrorNotice = null
    }
    policy.route = route
    settings.autoTranslate = route.kind === 'free' ? policy.freeAuto : route.kind === 'paid' && policy.consentedSmartKey === route.token
  }
  // Each route and language shows its own translations, and the work queued for
  // the last is dropped. A translation into another language than the target
  // stays shown, untranslated for it, until one for the target replaces it.
  function selectTranslations() {
    const key = JSON.stringify([smartRoute(), settings.mirrorMode, mirrorRoute().kind === 'paid'])
    if (key === activeTranslation?.key) return
    for (const block of mirror.blocks) {
      if (block.translation === undefined && !block.error && !block.isTranslating && !translationCache.has(block)) continue
      let cache = translationCache.get(block)
      if (!cache) {
        cache = new Map()
        translationCache.set(block, cache)
      }
      const { translation, meta, via, lang, dir, translationLanguage } = block
      const shown = translation !== undefined && !block.error ? { translation, meta, via, lang, dir, translationLanguage } : undefined
      // Only one made for the active language belongs to the active route.
      if (shown?.translationLanguage === activeTranslation?.language) cache.set(activeTranslation?.key, shown)
      else if (!shown) cache.delete(activeTranslation?.key)
      jobs.delete(block)
      Object.assign(block, { translation: undefined, meta: undefined, via: undefined, lang: undefined, dir: undefined,
        translationLanguage: undefined, error: undefined, isTranslating: false },
      cache.get(key) ?? (shown?.translationLanguage !== settings.language ? shown : undefined))
      showBlock(block)
    }
    activeTranslation = { key, language: settings.language }
  }
  syncMirrorPolicy()
  selectTranslations()

  // This attachment's choices become the defaults the next session starts with.
  const prefs = () => ({ ...settings, freeAuto: policy.freeAuto })
  const savePrefs = () => user.saveDefaults(prefs())

  function preferences() {
    const target = targetOf(settings.language)
    return {
      settings, target, fast, pack: windowPack(settings.language), mirrorNotice: policy.mirrorNotice,
      mirrorRoute: mirrorRoute(),
      smartRouteKey: smartRouteKey(),
      smartUsesCredit: !isPassThrough(target, settings.style),
    }
  }
  const snapshot = () => ({ chat, mirror, sessionEpoch: epoch, sends: [...sends.values()].filter(item => item.state !== 'cancelled' && item.state !== 'discarded'), engines: user.engines(), presets: PRESETS, languages: LANGUAGES, languageChosen: user.languageChosen(), usage, title, ...preferences() })
  // The shared engine list changed: fall back from a removed engine and drop consent for a changed destination.
  const unwatch = user.watch(() => {
    if (!Object.hasOwn(profiles, settings.smartEngine)) settings.smartEngine = 'claude-haiku'
    if (!Object.hasOwn(profiles, settings.askEngine)) settings.askEngine = 'claude-fork'
    syncMirrorPolicy(policy.route)
    selectTranslations()
    send('profiles', { engines: user.engines(), ...preferences() })
  })
  const appendChat = msg => {
    chat.push(msg)
    send('msg', msg)
  }

  // ---- transcript views --------------------------------------------------
  const lastPromptIndex = () => {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].isPrompt) return i
    return -1
  }
  const firstPrompt = () => messages.find(m => m.isPrompt)?.text ?? ''
  const lastTurn = () => render(messages.slice(Math.max(lastPromptIndex(), 0)))
  const context = (scope, max) =>
    scope === 'full'
      ? `The full transcript of the session:\n${capped(render(messages), max)}`
      : capped(`The session's first request (its goal):\n${firstPrompt()}\n\nThe latest turn:\n${lastTurn()}`, max)

  // ---- engines -----------------------------------------------------------
  const childEnv = env ? helperEnv(env) : process.env
  function startHelper(command, args, options) {
    const child = spawnChild(command, args, { env: childEnv, ...options })
    helpers.add(child)
    child.on('exit', () => helpers.delete(child))
    return child
  }

  // Asks the mod to run a Claude call; it answers through receiveModelResult.
  // Resolves { text, tokens?, claudeQuota? }; rejects with the mod's `reason`.
  // The mod can't abort its call, so an aborted `signal` only settles it here, at once.
  const runClaude = (kind, { prompt, system, signal }) =>
    new Promise((resolve, reject) => {
      const id = randomUUID()
      const finish = (r, localError) => {
        if (!pendingModel.delete(id)) return
        signal?.removeEventListener('abort', cancel)
        if (!r.ok) {
          const denied = [r.reason, r.error].some(value => /model budget for this plugin is spent|^budget[-_](?:exceeded|exhausted)$/i.test(value))
          // The mod refuses a call for a session that ended after it was asked.
          const key = denied ? 'claudeBudgetDenied' : r.reason === 'stale-session' ? 'askSessionChanged' : localError
          const err = key ? windowError(key) : new Error(r.reason ?? r.error ?? 'failed')
          reject(Object.assign(err, { reason: r.reason }))
          return
        }
        resolve({ text: r.text, tokens: tokensOf(r.usage), claudeQuota: claudeQuotaOf(r.usage) })
      }
      const cancel = () => finish({ ok: false, error: 'cancelled' })
      if (signal?.aborted) { reject(new Error('cancelled')); return }
      if (isClosed) { reject(new Error('closed')); return }
      pendingModel.set(id, finish)
      // A scoped Haiku prompt does not measure the saved session's input size.
      unreported.set(id, kind === 'fork' ? sessionId : undefined)
      signal?.addEventListener('abort', cancel, { once: true })
      setTimeout(() => finish({ ok: false }, 'callTimeout'), CALL_TIMEOUT_MS).unref()
      deliver({ type: kind, id, prompt, system, session: sessionId })
    })

  // Runs a CLI engine on one prompt, with direct arguments from an empty scratch
  // dir inside the server's temp folder, never the repo. Resolves { text }. A
  // timeout or Cancel kills the child, tree and all; Cancel settles at once, and
  // the scratch dir goes once the child has closed.
  async function runCli(p, prompt, signal) {
    const why = shimRefusal(p.command)
    if (why) throw windowError(why.key, why.values)
    signal?.throwIfAborted()
    const scratch = mkdtempSync(join(dir, 'cli-'))
    const removeScratch = () => { try { rmSync(scratch, { recursive: true, force: true }) } catch {} }
    let child
    let cmd
    try {
      const promptFile = join(scratch, 'prompt.txt')
      cmd = cliCommand(p, prompt, promptFile)
      if (cmd.fileText !== undefined) writeFileSync(promptFile, cmd.fileText)
      child = startHelper(cmd.argv[0], cmd.argv.slice(1), { cwd: scratch, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (err) { removeScratch(); throw err }
    return new Promise((resolve, reject) => {
      const out = []
      const err = []
      child.stdout.on('data', d => out.push(d))
      child.stderr.on('data', d => err.push(d))
      child.stdin.on('error', () => {}) // a CLI that never reads its stdin
      child.stdin.end(cmd.stdin)
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; void killTree(child) }, CALL_TIMEOUT_MS)
      const onAbort = () => { reject(signal.reason); void killTree(child) }
      signal?.addEventListener('abort', onAbort, { once: true })
      const settle = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); removeScratch() }
      child.on('error', e => { settle(); reject(e) })
      child.on('close', code => {
        settle()
        if (timedOut) reject(windowError('cliTimeout', { engine: p.label, seconds: CALL_TIMEOUT_MS / 1000 }))
        else if (code === 0) resolve({ text: Buffer.concat(out).toString('utf8').trim() })
        else reject(windowError('cliExit', { engine: p.label, code, message: Buffer.concat(err).toString('utf8').trim().slice(-300) }))
      })
    })
  }

  // A mod call's result, on time or late: its usage always counts; its text only while the call is pending.
  // False when the call is not this attachment's.
  function receiveModelResult(r) {
    const callSession = unreported.get(r?.id)
    if (!unreported.delete(r?.id)) return false
    if (callSession === sessionId) rememberInput(r.usage)
    const spent = claudeQuotaOf(r.usage)
    if (spent) {
      // The historical mod meter settled input plus output. Keep cache usage in the full total.
      usage = {
        claudeQuota: usage.claudeQuota + spent,
        estimatedBudgetTokens: usage.estimatedBudgetTokens + (r.usage.input_tokens ?? 0) + (r.usage.output_tokens ?? 0),
      }
      send('usage', usage)
    }
    pendingModel.get(r.id)?.(r)
    return true
  }

  // Every chat engine: { system?, messages: [{ role, content }], onChunk?, signal? } in,
  // { text, footer: { engine, latencyMs, tokens?, claudeQuota } } out; a failure throws,
  // and so does an aborted `signal`, at once.
  async function chatWith(id, { system, messages: turns, onChunk, signal }) {
    const p = profiles[id]
    const started = Date.now()
    if (isWaiting) throw windowError('askSessionChanged') // nothing goes out while the new session is unknown
    if (isClosed) throw new Error('closed') // nor once the attachment has ended, from any queue
    let r
    if (p.type === 'openai-compatible') {
      r = { ...(await chatCompletion({ ...p, system, messages: turns, onChunk, signal, timeoutMs: CALL_TIMEOUT_MS })), claudeQuota: 0 }
    } else if (p.type === 'cli') {
      // One combined prompt: the instruction, the context and the question.
      r = { ...(await runCli(p, withInstruction(system, turns), signal)), claudeQuota: 0 }
    } else if (p.type === 'claude-fork') {
      // No system instruction: one would break the fork's cache, so it leads the prompt.
      r = await runClaude('fork', { prompt: withInstruction(system, turns), signal })
    } else {
      r = await runClaude('haiku', { prompt: asPrompt(turns), system, signal })
    }
    return { text: r.text, footer: { engine: p.label, latencyMs: Date.now() - started, tokens: r.tokens, claudeQuota: r.claudeQuota } }
  }

  // Streams engine output into the answer already in the timeline.
  // A failure is kept apart in `msg.error`: Sidechat errors carry a pack key.
  // A cancelled answer keeps what streamed before Cancel, with no error.
  async function answerInto(msg, id, target, run, { signal }) {
    const started = Date.now()
    const put = text => Object.assign(msg, { text }, written(target, text))
    try {
      const r = await run(piece => { put(msg.text + piece); send('msg', msg) })
      put(r.text)
      msg.meta = r.footer
    } catch (err) {
      const isCancelled = signal?.aborted === true && !isClosed
      if (!isCancelled) msg.error = isClosed ? { key: 'askInterrupted' } : errorForWindow(err)
      msg.meta = { engine: profiles[id]?.label ?? id, latencyMs: Date.now() - started, claudeQuota: msg.files || profiles[id]?.type.startsWith('claude-') ? undefined : 0, ...(isCancelled && { isCancelled }) }
      if (!isCancelled) log(`${id} failed: ${err}`)
    }
    delete msg.activity
    msg.done = true
    send('msg', msg)
  }

  // The side chat so far, as chat messages (the newest exchanges).
  const sideTurns = (start, end) =>
    chat.slice(start, end)
      .filter(m => (m.kind === 'user' || m.kind === 'answer') && m.done)
      .slice(-HISTORY_TURNS * 2)
      .map(m => ({ role: m.kind === 'user' ? 'user' : 'assistant', content: m.text || (m.error ? `Error: ${englishOf(m.error)}` : '') }))

  // ---- actions -----------------------------------------------------------
  // What engine `id` is asked: the side chat, after the session context it needs.
  // The fork already holds the session; its instruction asks for haste instead.
  const askRequest = (id, scope, tutor, sideChat) =>
    profiles[id].type === 'claude-fork'
      ? { system: `${tutor} You have no tools; answer straight away.`, messages: sideChat }
      : {
          system: tutor,
          messages: [
            { role: 'user', content: `Session context (${scope === 'full' ? 'full session' : 'latest turn'}):\n${context(scope, profiles[id].contextCap)}` },
            { role: 'assistant', content: 'Understood. What is your question?' },
            ...sideChat,
          ],
        }

  function queueAsk({ question, isEnglish, scope, engine: id, revision, credential, language, style, quote }) {
    const target = targetOf(language)
    const tutor = tutorPrompt(target, style)
    const start = threadStart
    const end = chat.length
    // Quick questions use English when the window has no pack.
    appendChat({ id: randomUUID(), seq: ++seq, kind: 'user', text: question, ...(quote && { investigate: true }), done: true, ...(isEnglish ? { lang: 'en', dir: 'ltr' } : written(target, question)) })
    if (profiles[id]?.type === 'cli' && user.takeCliNotice()) {
      savePrefs()
      appendChat({ id: randomUUID(), seq: ++seq, kind: 'notice', notice: { key: 'cliNotice' }, done: true })
    }
    const msg = { id: randomUUID(), seq: ++seq, kind: 'answer', text: '', done: false, queued: true, ...(quote && { investigate: true, files: [] }), ...written(target, '') }
    appendChat(msg)
    const asked = epoch
    askQueue = askQueue.then(async () => {
      const sideChat = [...sideTurns(start, end), { role: 'user', content: question }]
      running = { id: msg.id, controller: new AbortController() }
      const { signal } = running.controller
      if (isClosed) running.controller.abort()
      delete msg.queued
      send('msg', msg)
      // Asked after a /clear or resume: it waits, cancellable, until the new session is known.
      if (asked === epoch && !signal.aborted) await Promise.race([verified, new Promise(r => signal.addEventListener('abort', r, { once: true }))])
      try {
        await answerInto(msg, id, target, async onChunk => {
          signal.throwIfAborted()
          if (asked !== epoch) throw windowError('askSessionChanged')
          if (quote) {
            if (!sameContext(quote)) throw windowError('staleInvestigate')
            const started = Date.now()
            const result = await investigate({ session: sessionId, cwd: sessionDirectory, prompt: withInstruction(tutor, sideChat),
              startHelper, env: childEnv, signal, onChunk, timeoutMs: Math.min(Number(process.env.SIDECHAT_INVESTIGATE_TIMEOUT_MS) || CALL_TIMEOUT_MS, CALL_TIMEOUT_MS),
              onActivity(path) { msg.activity = path; send('msg', msg) },
              onFiles(paths) {
                msg.files = [...new Set([...msg.files, ...paths])]
                delete msg.activity
                send('msg', msg)
              },
            })
            if (sessionId === quote.session) rememberInput(result.usage)
            return { text: result.result, footer: { engine: id, latencyMs: Date.now() - started, tokens: tokensOf(result.usage), claudeQuota: claudeQuotaOf(result.usage) } }
          }
          try {
            user.refresh()
            // A profile edit or a new key since it was asked: retried only on purpose.
            if (!profiles[id] || profiles[id].revision !== revision || user.credentialOf(id) !== credential) throw windowError('engineChanged')
            return await chatWith(id, { ...askRequest(id, scope, tutor, sideChat), onChunk, signal })
          } catch (err) {
            if (err.reason !== 'nothing-to-fork' || signal.aborted || asked !== epoch) throw err
            // Before the session's first turn there is nothing to fork: Haiku reads the transcript instead.
            return chatWith('claude-haiku', { ...askRequest('claude-haiku', 'full', tutor, sideChat), onChunk, signal })
          }
        }, { signal })
      } finally { running = undefined }
    }).catch(err => log(`ask failed: ${err}`))
  }

  // ---- mirror ------------------------------------------------------------
  const blockKey = b => {
    const { uuid, index, n, ...content } = b
    return `${sessionId}:${uuid}:${index}:${createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16)}`
  }
  const showBlock = b => send('block', b)

  // Merges blocks from the mod, in its order. A block already held (by its
  // number or its key) is skipped, so a re-sent buffer never overwrites a
  // translation or translates twice. Blocks of the opening load, blocks the mod
  // replays after a gap (numbered up to `replayThrough`), and blocks that land
  // while no window is open or the attachment is Reconnecting, stay untranslated
  // earlier originals until a window requests them.
  function receiveMirror({ session: next, cwd: nextCwd, blocks, history, isOpening, replayThrough }) {
    if (!observe(next, nextCwd)) return 409
    receiveEarlier(list(history))
    for (const b of Array.isArray(blocks) ? blocks : []) {
      const n = Number.isSafeInteger(b?.n) ? b.n : undefined
      if (n !== undefined && n <= watermark) continue
      if (n !== undefined) watermark = n
      const isReplay = n !== undefined && Number.isSafeInteger(replayThrough) && n <= replayThrough
      const key = blockKey(b)
      if (blockKeys.has(key)) continue
      blockKeys.add(key)
      const { input, ...rest } = b
      // New activity for the window's unread markers: neither the opening load nor a replay, whatever `isEarlier` says.
      const isNew = isOpening !== true && !isReplay
      const block = { ...(b.kind === 'ask' ? { ...rest, questions: questionsOf(input) } : b), key, seq: ++seq, isEarlier: !isNew || !isWatched(), isNew }
      mirror.blocks.push(block)
      showBlock(block)
      // A live prompt follows auto-mirror only while the path is free (pass-through, or Fast
      // ready for the target); otherwise it waits for Translate.
      if (settings.autoTranslate && !block.isEarlier && mirrorsWithoutTranslateClick(block, mirrorRoute())) translate(block, { automatic: true })
    }
  }

  // Turns from before the mod's buffer, as Earlier turns at the start of the
  // Mirror. The history ends where the buffer begins, so a turn's place counted
  // from the end is stable: with its content, that keys it, and the same history
  // sent again adds nothing. Its `seq` is that place, negative, so it sorts ahead
  // of every block and Ask item. A tool entry ("<tool> <input>") is a tool step.
  function receiveEarlier(history) {
    history.forEach((h, i) => {
      if (!['prompt', 'reply', 'tool'].includes(h?.kind) || typeof h.text !== 'string') return
      const place = history.length - i
      const key = blockKey({ uuid: 'earlier', index: place, kind: h.kind, text: h.text })
      if (blockKeys.has(key)) return
      blockKeys.add(key)
      const [tool, ...input] = h.text.split(' ')
      const block = { ...(h.kind === 'tool' ? { kind: 'tool', tool, input: input.join(' ') } : { kind: h.kind, text: h.text }), key, seq: -place, isEarlier: true, isNew: false }
      const at = mirror.blocks.findIndex(b => b.seq > block.seq)
      mirror.blocks.splice(at < 0 ? mirror.blocks.length : at, 0, block)
      showBlock(block)
    })
  }

  // Translate and Retry from the window: blocks of this session only, and a
  // translated one again only on Retry. The catch-up (`automatic`) is gated in `translate` below.
  const untranslated = (keys, retry) => list(keys).map(key => mirror.blocks.find(b => b.key === key))
    .filter(block => block && TRANSLATABLE.has(block.kind) && (retry === true || block.translation === undefined || block.translationLanguage !== settings.language))
  // Only a Retry (Retranslate with) may name another engine that can mirror; Translate names the selected Smart engine.
  function translateKeys({ keys, retry, engine }) {
    const isRetry = retry === true
    if (keys?.length && (!VALID.smartEngine(engine?.id) || !matchesEngine(engine, engine.id) || (!isRetry && engine.id !== settings.smartEngine))) return 409
    for (const block of untranslated(keys, retry)) translate(block, { id: engine.id, forceSmart: isRetry })
  }

  // A retry always uses Smart: "Retry with Smart" after Fast, "Retry" after Smart.
  function translate(block, { id = settings.smartEngine, forceSmart = false, automatic = false } = {}) {
    if (block.sendId) return // Mirror uses the developer's original, even before the Accepted result arrives.
    if (block.isTranslating) return // queued or running: one call per click
    const { language, style } = settings
    const target = targetOf(language)
    const isFast = !forceSmart && settings.mirrorMode === 'fast' && mirrorRoute().kind !== 'paid'
    const version = policy.consentVersion
    const period = watchPeriod
    // Automatic work goes out only while its tab is still watched, in the same
    // period, with the consent and language it was queued under.
    const isStillAutomatic = () => isWatched() && period === watchPeriod && settings.autoTranslate && version === policy.consentVersion && language === settings.language
    // The engine as it was when queued: a profile edit or a new key since then refuses the call.
    const engine = JSON.stringify([profiles[id]?.revision, user.credentialOf(id)])
    const job = {}
    jobs.set(block, job)
    // A block whose session's mirror was reset is never translated, nor shown.
    const isCurrent = () => jobs.get(block) === job && mirror.blocks.includes(block)
    block.isTranslating = true
    showBlock(block)
    // Pass-through waits its turn too, so blocks appear in the session's order.
    mirrorQueue = mirrorQueue.then(async () => {
      user.refresh()
      if (!isCurrent() || (automatic && !isStillAutomatic())) return
      if (isPassThrough(target, style)) {
        const translation = block.kind === 'ask' ? block.questions.map(q => ({ header: q.header, question: q.question, options: q.options.map(o => o.description) })) : block.text
        Object.assign(block, { translation, via: 'pass-through', error: undefined, isTranslating: false }, translatedFor(language, target, ''))
        showBlock(block)
        return
      }
      // Fast never falls back to another engine: while it can't run, blocks stay English.
      if (isFast) {
        // A language change during a check chains another; wait for the last.
        while (fastCheck) await fastCheck
        if (fast.state === 'ready' && fast.target === target.code && isCurrent() && (!automatic || isStillAutomatic())) await translateFast(block, language, target, isCurrent)
        return
      }
      const isSameEngine = () => engine === JSON.stringify([profiles[id]?.revision, user.credentialOf(id)])
      if (!isSameEngine()) {
        Object.assign(block, { error: { key: 'engineChanged' }, via: 'smart' })
        return
      }
      // The retry spends under the first call's consent, so it needs that consent still.
      const mayRetry = () => {
        user.refresh()
        return isCurrent() && (!automatic || isStillAutomatic()) && isSameEngine()
      }
      if (block.kind === 'ask') { await translateCard(block, id, language, target, style, isCurrent, mayRetry); return }
      // A failed call keeps what the block showed before (English, the first time), so Translate or Retry can run again.
      try {
        const r = await translateKeepingProtected([block.text], style, async ([text], isMasked) => {
          const reply = await chatWith(id, { system: mirrorPrompt(target, style, isMasked), messages: [{ role: 'user', content: text }] })
          return { out: [reply.text], footer: reply.footer }
        }, mayRetry)
        if (!isCurrent()) return
        if (r.isChanged) rejectTranslation(block, 'smart')
        else Object.assign(block, { translation: r.out[0], error: undefined, meta: r.footer, via: 'smart' }, translatedFor(language, target, r.out[0]))
      } catch (err) {
        if (isCurrent()) Object.assign(block, { error: errorForWindow(err), via: 'smart' })
      }
    }).catch(err => log(`mirror failed: ${err}`)).finally(() => {
      if (!isCurrent() || !block.isTranslating) return
      block.isTranslating = false
      showBlock(block)
    })
  }

  // A card's prose goes out as one JSON array and comes back the same shape;
  // anything else leaves the card in English.
  async function translateCard(block, id, language, target, style, isCurrent, mayRetry) {
    const strings = block.questions.flatMap(q => [q.header, q.question, ...q.options.map(o => o.description)])
    try {
      const r = await translateKeepingProtected(strings, style, async (sent, isMasked) => {
        const reply = await chatWith(id, { system: cardPrompt(target, style, isMasked), messages: [{ role: 'user', content: JSON.stringify(sent) }] })
        const out = parseStrings(reply.text, sent.length)
        if (!out) log(`card ${block.key}: the translation did not come back as ${sent.length} strings`)
        return { out, footer: reply.footer }
      }, mayRetry)
      // A reply that isn't the array, on the first try, leaves the card in English.
      if (isCurrent() && r.isChanged) rejectTranslation(block, 'smart')
      else if (isCurrent() && r.out) {
        const out = r.out
        let i = 0
        block.translation = block.questions.map(q => ({ header: out[i++], question: out[i++], options: q.options.map(() => out[i++]) }))
        Object.assign(block, { meta: r.footer, via: 'smart', error: undefined }, translatedFor(language, target, out.join('\n')))
      }
    } catch (err) {
      if (isCurrent()) Object.assign(block, { error: errorForWindow(err), via: 'smart' })
      log(`card ${block.key} failed: ${err}`)
    }
    if (isCurrent()) { block.isTranslating = false; showBlock(block) }
  }

  // Masks code, URLs, paths and kept terms, translates the prose on device, and puts the masks
  // back. A lost mask or a helper failure leaves the block as it was (English, the
  // first time) with the error, offering "Retry with Smart"; nothing is spent either way.
  async function translateFast(block, language, target, isCurrent) {
    const started = Date.now()
    // A card's prose is its header, question and option descriptions, in that order.
    const strings = block.kind === 'ask' ? block.questions.flatMap(q => [q.header, q.question, ...q.options.map(o => o.description)]) : [block.text]
    const attempt = async keep => {
      const splits = strings.map(text => splitMarkdown(String(text ?? ''), { keep }))
      const translated = await apple.translate(splits.flatMap(x => x.segments), SOURCE_LANG, target.code)
      let i = 0
      const rebuilt = splits.map(x => x.rebuild(translated.slice(i, (i += x.segments.length))))
      return rebuilt.includes(null) ? null : rebuilt
    }
    let out = null
    let error = { key: 'maskedSpanLost' }
    try {
      // A kept term the translator dropped (often a verb, "commit the fix") costs
      // one more pass without kept terms, never the whole block.
      out = (await attempt(keptTerms(target.code))) ?? (await attempt())
    } catch (err) {
      error = { key: 'appleTranslationFailed', values: { message: err.message } }
      log(`fast failed: ${err}`)
    }
    if (!isCurrent()) return
    const meta = { engine: 'Apple (on device)', latencyMs: Date.now() - started, claudeQuota: 0 }
    if (!out) rejectTranslation(block, 'fast', error)
    else if (!keepsFences(strings, out)) rejectTranslation(block, 'fast')
    else {
      let i = 0
      const translation = block.kind === 'ask' ? block.questions.map(q => ({ header: out[i++], question: out[i++], options: q.options.map(() => out[i++]) })) : out[0]
      Object.assign(block, { translation, error: undefined, meta, via: 'fast' }, translatedFor(language, target, out.join('\n')))
    }
    block.isTranslating = false
    showBlock(block)
  }

  // Checked on first use, when a window opens (the mirror runs only then) or picks a new language, and
  // again on each new window while Fast is disabled: a pack may have been downloaded since.
  function checkFast() {
    const target = targetOf(settings.language)
    if (fastCheck || (fast.state === 'ready' && fast.target === target.code)) return
    // A re-check shows the last result until its own lands.
    fastCheck = (target.code === SOURCE_LANG
      ? Promise.resolve({ state: 'ready' }) // English as written passes through; nothing runs
      : target.code
        ? apple.check(SOURCE_LANG, target.code)
        : Promise.resolve({ state: 'disabled', notice: { key: 'fastUnlisted', values: { language: target.name } } })
    ).then(result => {
      fastCheck = undefined
      if (targetOf(settings.language).code !== target.code) { checkFast(); return }
      const previous = mirrorRoute()
      const next = { ...result, target: target.code }
      if (JSON.stringify(next) !== JSON.stringify(fast)) {
        fast = next
        syncMirrorPolicy(previous)
        selectTranslations()
        log(`fast: ${JSON.stringify(fast)}`)
        send('settings', preferences())
      }
    })
  }

  // ---- title -------------------------------------------------------------
  // `sidechat · <repo> · <branch>`: the short hash on a detached HEAD, no branch outside git.
  // Read at startup, after each finished turn and when the directory changes;
  // queued, so a slow read never overwrites a newer one.
  const refreshTitle = () => {
    const folder = sessionDirectory
    if (!folder) return
    titleQueue = titleQueue.then(async () => {
      const next = await lookupSpace(folder)
      if (JSON.stringify(next) !== JSON.stringify(space)) { space = next; moved() }
      const text = ['sidechat', space.label, space.branch].filter(Boolean).join(' · ')
      if (text !== title) { title = text; send('title', title) }
    }).catch(err => log(`title: ${err}`))
  }
  refreshTitle()

  // ---- session boundaries --------------------------------------------------
  // A /clear or a resume: the tab stays, its transcript, Mirror and quote start
  // over, the Ask thread gets a divider, and dispatch waits for the new session.
  function startOver(old) {
    log('session ended; waiting for the next')
    isWaiting = true
    activeTurn = awaitingSendResult = awaitingSendTurn = undefined
    for (const item of sendQueue.splice(0)) failEndedSend(item)
    retired = new Set([old])
    epoch++
    ;({ promise: verified, resolve: verify } = Promise.withResolvers())
    sessionDirectory = undefined
    latestInput = pendingQuote = undefined
    messages = []
    mirror = { blocks: [] }
    // An Accepted Send is its Mirror turn, so it goes with the old session's Mirror.
    for (const [id, item] of sends) if (item.state === 'accepted') sends.delete(id)
    blockKeys = new Set()
    watermark = 0
    chat.push({ id: randomUUID(), seq: ++seq, kind: 'divider', text: 'new session', done: true })
    threadStart = chat.length
    // The window's markers start over here, and only here.
    send('snapshot', { ...snapshot(), boundary: true })
  }

  // What the mod saw: the session id and directory it read. False for a stale
  // observation (an ended session's), and while the new session is unknown,
  // for one that cannot name it. A new id with no boundary before it (posts
  // can race) ends the old session here.
  function observe(next, nextCwd) {
    const folder = typeof nextCwd === 'string' && isAbsolute(nextCwd) ? nextCwd : undefined
    if (typeof next !== 'string') return !isWaiting
    if (retired.has(next)) return false
    if (!isWaiting && next === sessionId) {
      if (nextCwd !== undefined && folder !== sessionDirectory) { sessionDirectory = folder; refreshTitle() }
      return true
    }
    if (!isWaiting) startOver(sessionId)
    if (!folder) return false
    log('session verified')
    sessionId = next
    sessionDirectory = folder
    isWaiting = false
    verify()
    refreshTitle()
    return true
  }

  const matchesEngine = (shown, id) => shown?.id === id && shown.revision === profiles[id].revision

  // The reviewed draft stays in the window. Authenticate its text and session
  // with this attachment's credential so approval needs no daemon draft store.
  function reviewReceipt({ id, original, english, lang, dir }) {
    return createHmac('sha256', token).update(JSON.stringify([epoch, sessionId, id, original, english, lang, dir])).digest('hex')
  }

  async function reviewSend({ original, engine }) {
    if (!str(original).trim()) return 400
    if (isWaiting || isClosed) return 409
    const target = targetOf(settings.language)
    const draft = { id: randomUUID(), original, english: original, ...written(target, original) }
    if (target.code !== 'en') {
      const id = settings.smartEngine
      if (!matchesEngine(engine, id)) return 409
      const period = epoch
      const credential = user.credentialOf(id)
      const isCurrent = () => !isClosed && period === epoch && id === settings.smartEngine && matchesEngine(engine, id) && user.credentialOf(id) === credential
      try {
        const r = await translateKeepingProtected([original], 'as-written', async ([text], masked) => {
          const reply = await chatWith(id, { system: sendPrompt(target, masked), messages: [{ role: 'user', content: text }] })
          return { out: [reply.text], footer: reply.footer }
        }, () => { user.refresh(); return isCurrent() }, { includeIdentifiers: true })
        if (!isCurrent()) return 409
        if (r.isChanged) return { json: { error: { key: 'changedProtectedText' } } }
        draft.english = r.out[0]
      } catch (err) { return { json: { error: errorForWindow(err) } } }
    }
    return { json: { ...draft, receipt: reviewReceipt(draft) } }
  }

  function failEndedSend(item) {
    item.state = 'failed'
    item.reason = 'session-ended'
  }

  function dispatchNextSend() {
    if (!sendQueue.length || activeTurn || awaitingSendResult || awaitingSendTurn || !isLive() || isClosed || isWaiting) return
    const item = sendQueue.shift()
    awaitingSendResult = awaitingSendTurn = item.id
    item.state = 'sending'
    send('send', item)
    deliver({ type: 'send', id: item.id, session: sessionId, text: item.english })
  }

  function reportTurn({ session, cwd, turnId, state, sendId }) {
    if (!str(turnId) || !['started', 'completed'].includes(state)) return 400
    if (!str(session) || (session !== sessionId && !isAbsolute(str(cwd)))) return 409
    if (!observe(session, cwd)) return 409
    if (state === 'started') activeTurn = turnId
    else {
      const finishedActiveTurn = activeTurn === turnId
      if (finishedActiveTurn) activeTurn = undefined
      if (sendId === awaitingSendTurn || (finishedActiveTurn && !awaitingSendResult)) awaitingSendTurn = undefined
      dispatchNextSend()
    }
  }

  // Edited means the approved English differs from the reviewed draft; the window's own flag is not trusted.
  function approveSend({ draft, english }) {
    if (sends.has(draft?.id)) return
    if (!draft || !str(english).trim()) return 400
    if (isWaiting || isClosed || draft.receipt !== reviewReceipt(draft)) return 409
    queueSend(draft.id, draft, english, english !== draft.english)
  }

  function queueSend(id, { original, lang, dir }, english, edited) {
    const item = { id, original, lang, dir, english, edited, state: 'queued', seq: ++seq }
    sends.set(id, item)
    send('send', item)
    sendQueue.push(item)
    dispatchNextSend()
  }

  function discardFailed(item) {
    const discarded = { id: item.id, state: 'discarded' }
    // Only a timeout can still become a confirmed Mirror turn.
    sends.set(item.id, item.reason === 'timeout' ? { ...item, ...discarded } : discarded)
    send('send', discarded)
  }

  // ---- what the server routes here -----------------------------------------
  // Each returns an HTTP status when the answer is not 204, or { json } for a body.
  return {
    snapshot,
    reviewSend, approveSend, reportTurn,
    resend({ id, sessionEpoch }) {
      const item = sends.get(id)
      if (isClosed || isWaiting || sessionEpoch !== epoch || item?.state !== 'failed') return 409
      discardFailed(item)
      queueSend(randomUUID(), item, item.english, item.edited)
    },
    discardSend({ id }) {
      const item = sends.get(id)
      if (item?.state !== 'failed') return 409
      discardFailed(item)
    },
    // After a reconnect the session counts as idle. Only a dispatched Send's
    // result is still awaited: the mod posts it again. A timed-out one's is not.
    reconnected() {
      activeTurn = undefined
      if (sends.get(awaitingSendResult)?.reason === 'timeout') awaitingSendResult = undefined
      if (!awaitingSendResult) awaitingSendTurn = undefined
      dispatchNextSend()
    },
    cancelSend({ id }) {
      const index = sendQueue.findIndex(item => item.id === id)
      if (index < 0) return 409
      sendQueue.splice(index, 1)
      // Retain the id so a late repeat approval cannot restore a withdrawn Send.
      const cancelled = { id, state: 'cancelled' }
      sends.set(id, cancelled)
      send('send', cancelled)
    },
    receiveSendResult({ id, state, reason, uuid }) {
      const item = sends.get(id)
      if (!item) return 409
      if (state !== 'accepted' && !(state === 'failed' && ['error', 'dropped', 'timeout', 'session-ended', 'stale-session'].includes(reason))) return 400
      const hasRow = state === 'accepted' && typeof uuid === 'string' && uuid.length > 0
      const lateRow = item.reason === 'timeout' && hasRow
      // The submit's return can accept a Send before its row names the uuid.
      if (item.state === 'accepted' && !item.uuid && hasRow) {
        item.uuid = uuid
        send('send', item)
      } else if (item.state === 'sending' || lateRow) {
        if (lateRow) delete item.reason
        item.state = state
        if (state === 'accepted' && typeof uuid === 'string') item.uuid = uuid
        if (state === 'failed') item.reason = reason
        send('send', item)
      }
      // A timed-out Send may still be in the engine's queue (a submit during a
      // permission prompt waits for the turn to end), so the next one waits for
      // its late Accepted turn or a later failure.
      if (id === awaitingSendResult && !(state === 'failed' && reason === 'timeout')) {
        awaitingSendResult = undefined
        if (state === 'failed') awaitingSendTurn = undefined
        dispatchNextSend()
      }
    },
    title: () => title,
    space: () => space,
    // Settles once the space and branch read so far are known.
    located: () => titleQueue,
    // A window opened on this attachment.
    windowOpened: checkFast,
    // The tab stopped being watched: queued automatic work is dropped before dispatch.
    pause() { watchPeriod++ },
    receiveTranscript({ session: next, cwd: nextCwd, messages: incoming }) {
      if (!observe(next, nextCwd)) return 409
      if (Array.isArray(incoming)) messages = incoming
      log(`transcript: ${messages.length} messages`)
      // The mod pushes the transcript when a turn finishes: the branch may have moved.
      refreshTitle()
    },
    receiveMirror,
    receiveModelResult,
    // The mod read the session id and directory (POST /session).
    observe: ({ session: next, cwd: nextCwd }) => (observe(next, nextCwd) ? undefined : 409),
    // A /clear or resume ended `session` (POST /boundary). One for a session
    // already left behind changes nothing; another while waiting ends that one too.
    boundary({ session: old }) {
      if (typeof old !== 'string') return 400
      if (isWaiting) retired.add(old)
      else if (old === sessionId) startOver(old)
    },
    // The window's catch-up comes before the engine check: honoured only while the tab
    // is watched, Auto-mirror is on and the route is free (Fast ready, or pass-through),
    // with the selected engine; never on a paid route, whatever paid consent says.
    translate(body) {
      if (body.automatic !== true) return translateKeys(body)
      if (!isWatched() || !settings.autoTranslate || mirrorRoute().kind !== 'free') return
      for (const block of untranslated(body.keys)) translate(block, { automatic: true })
      return 202
    },
    investigate(body) {
      const question = typeof body.question === 'string' && body.question.trim()
      if (!question) return 400
      if (!sessionDirectory) return 409
      if (body.confirmation === undefined) {
        const estimate = latestInput ?? Math.ceil(messages.reduce((n, m) => n + (m.text?.length ?? 0) + (m.tools ?? []).join('').length, 0) / 4)
        pendingQuote = { question, confirmation: randomUUID(), session: sessionId, start: threadStart, cwd: sessionDirectory }
        return { json: { estimate, confirmation: pendingQuote.confirmation } }
      }
      const quote = pendingQuote
      if (!quote || quote.confirmation !== body.confirmation || quote.question !== question || !currentQuote(quote)) return 409
      pendingQuote = undefined
      queueAsk({ question, engine: 'Investigate', language: settings.language, style: settings.style, quote })
    },
    ask(body) {
      if (typeof body.question !== 'string' || !body.question.trim()) return
      // The choices as they were when it was asked, even if they change while it waits.
      const { askEngine: engine, language, style } = settings
      if (!matchesEngine(body.engine, engine)) return 409
      queueAsk({ question: body.question.trim(), isEnglish: body.isEnglish === true, scope: body.scope, engine, revision: profiles[engine].revision, credential: user.credentialOf(engine), language, style })
    },
    // Only the answer the window means: a click that lands after it finished cancels nothing.
    cancel(body) {
      if (running && body.id === running.id) running.controller.abort()
    },
    updateSettings(body) {
      if ('profiles' in body || 'cliProfiles' in body) return 400
      const previous = mirrorRoute()
      const wasFast = settings.mirrorMode === 'fast' && previous.kind !== 'paid'
      const previousLanguage = settings.language
      if (body.mirrorMode === 'smart' && body.smartRouteKey !== undefined && body.smartRouteKey !== smartRouteKey()) {
        send('settings', preferences())
        return
      }
      const before = { settings: { ...settings }, fast, policy: { ...policy } }
      applySettings(body)
      if (previousLanguage !== settings.language) fast = { state: 'checking' }
      syncMirrorPolicy(previous, body.mirrorRoute === undefined || sameRoute(body.mirrorRoute, previous) ? body.autoTranslate : undefined)
      const saved = 'language' in body && VALID.language(body.language) ? user.saveLanguageChoice(prefs()) : savePrefs()
      if (!saved) {
        ;({ settings, fast, policy } = before)
        send('settings', preferences())
        return 503
      }
      selectTranslations()
      if (wasFast && body.mirrorMode === 'smart' && isWatched()) {
        const start = mirror.blocks.findLastIndex(b => b.kind === 'prompt')
        const route = mirrorRoute()
        for (const block of mirror.blocks.slice(Math.max(0, start))) {
          if (mirrorsWithoutTranslateClick(block, route)) translate(block, { forceSmart: true })
        }
      }
      send('settings', preferences())
      // A new language comes from an open window, watched or not yet (the first-open guess), so Fast never stays checking.
      if (isWatched() || previousLanguage !== settings.language) checkFast()
      log(`settings: ${JSON.stringify(settings)}`)
    },
    // A new Ask thread: the Mirror stays, and running and queued Asks keep the thread they were asked in.
    newThread() {
      appendChat({ id: randomUUID(), seq: ++seq, kind: 'divider', text: 'new thread', done: true })
      threadStart = chat.length
    },
    // Ends this attachment: its running and queued Asks are interrupted (never
    // retried on their own), its pending mod calls settle at once (a late result's
    // usage still counts here), and the helper processes it started die, tree and
    // all. Other attachments are untouched.
    async close() {
      if (isClosed) return
      isClosed = true
      sendQueue.length = 0
      for (const item of sends.values()) {
        if (item.state !== 'queued' && item.state !== 'sending') continue
        failEndedSend(item)
        send('send', item)
      }
      unwatch()
      running?.controller.abort()
      for (const finish of [...pendingModel.values()]) finish({ ok: false, error: 'closed' })
      await Promise.all([...helpers].map(killTree))
    },
  }
}
