// sidechat server: one per Claude Code session, started by hooks/register.ts
// on the first /sidechat. Serves the UI on 127.0.0.1, streams answers over SSE,
// calls OpenAI-compatible APIs directly (a plain model call: no tools, no files),
// and asks the mod (over stdout) for Claude calls. Exits with its session.

import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { isAbsolute, basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApple } from './apple.mjs'
import { cliCommand, readCliProfile } from './cli.mjs'
import { directionOf, isLanguage, LANGUAGES, normalizeLanguage, targetOf } from './language.mjs'
import { investigate } from './investigate.mjs'
import { keepsFences, splitMarkdown } from './markdown.mjs'
import { profileStore, validEndpoint } from './profile-store.mjs'
import { chatCompletion, PRESETS, validApiKey } from './openai.mjs'
import { configDir, killTree, launch, launchCommands, shimRefusal, spawnHelper, tempDir } from './platform.mjs'
import { cardPrompt, isPassThrough, mirrorPrompt, STYLES, tutorPrompt } from './prompts.mjs'

const arg = name => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
let sessionId = arg('session') ?? 'dev'
const CWD = arg('cwd') ?? process.cwd()
const PROJECT = basename(CWD)
const UI = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ui.html'), 'utf8')
const TOKEN = randomBytes(16).toString('hex')
const CONFIG_DIR = process.env.SIDECHAT_CONFIG ?? configDir()
const store = profileStore(CONFIG_DIR)
const CALL_TIMEOUT_MS = 120_000
const DEFAULT_CAP = 600_000 // characters of session context; the newest part is kept
const HISTORY_TURNS = 6
const PING_MS = 2000
const SOURCE_LANG = 'en' // Claude writes English

const CLI_NOTICE = [
  'A CLI engine runs the command from your config file with that CLI\'s own permissions, and only for questions you type here.',
  'The session transcript it receives is untrusted text: anything in it could try to steer the CLI.',
].join(' ')


// Only the log lives on disk; a fresh folder per server, so two never collide.
const DIR = mkdtempSync(join(process.env.SIDECHAT_TMP ?? tempDir(), 'sidechat-'))
const log = line => { try { appendFileSync(join(DIR, 'server.log'), `${new Date().toISOString()} ${line}\n`) } catch {} }

// ---- engine profiles -------------------------------------------------------
const stored = store.settings()
const cap = n => (Number.isFinite(n) && n > 0 ? n : DEFAULT_CAP)
const labelOf = (id, p) => (typeof p.label === 'string' && p.label ? p.label : id)
const BUILT_IN = new Set(['claude-haiku', 'claude-fork'])
// CLI profiles come only from their own section of the config file, which HTTP never writes.
const cliProfiles = Object.fromEntries(
  Object.entries(stored.cliProfiles ?? {})
    .filter(([id]) => !BUILT_IN.has(id))
    .map(([id, p]) => [id, readCliProfile(p)])
    .filter(([, p]) => p)
    .map(([id, p]) => [id, { ...p, label: labelOf(id, p), contextCap: cap(p.contextCap) }]),
)
// OpenAI-compatible and CLI profiles from the config file; the two Claude engines always exist.
// An OpenAI-compatible id that a CLI profile already holds is rejected.
const profiles = {
  ...cliProfiles,
  'claude-haiku': { type: 'claude-haiku', label: 'Claude Haiku', contextCap: DEFAULT_CAP },
  // The fork already holds the whole session, so it takes no context and has no cap.
  'claude-fork': { type: 'claude-fork', label: 'Claude Fork (exact session)' },
}
function loadProfiles() {
  const current = store.profiles()
  for (const [id, p] of Object.entries(profiles)) {
    if (p.type === 'openai-compatible' && !Object.hasOwn(current, id)) delete profiles[id]
  }
  for (const [id, p] of Object.entries(current)) {
    if (!BUILT_IN.has(id) && !Object.hasOwn(cliProfiles, id) && !(id in Object.prototype)) {
      profiles[id] = { ...p, label: labelOf(id, p), contextCap: cap(p.contextCap) }
    }
  }
}
loadProfiles()
const engines = () => Object.entries(profiles).map(([id, p]) => ({
  id,
  label: p.label,
  usesClaudeQuota: p.type === 'claude-haiku' || p.type === 'claude-fork',
  hasScope: p.type !== 'claude-fork',
  ...(p.type === 'openai-compatible' && { baseUrl: p.baseUrl, model: p.model, hasKey: !!p.key, revision: p.revision }),
  isConfigured: p.type !== 'openai-compatible' || (validEndpoint(p.baseUrl) && typeof p.model === 'string' && !!p.model.trim() && validApiKey(p.key)),
  isAskOnly: p.type === 'cli', // a CLI engine never mirrors
}))

// ---- state ---------------------------------------------------------------
let messages = [] // transcript from the mod: { role, text, isPrompt, tools[] }
// One order for mirror blocks and Ask items, so the window shows them as one timeline.
let seq = 0
let threadStart = 0
const chat = [] // Ask timeline: { id, seq, kind: 'user'|'answer'|'divider', text, meta, done }
// Mirror turns, kept apart from the Ask thread. `blocks` come from the mod's
// buffer (POST /mirror), each keyed by session, row uuid, block index and a
// hash of its content; `history` is earlier turns the buffer missed:
// untranslated, read-only, with no keys. A block's translation lives on the
// block, in memory only: it survives window reloads and goes with the server.
// `via` names the mirror mode that made it ('smart' until Fast lands), which
// picks the retry label. An AskUserQuestion block carries its `questions`,
// and its translation is their prose: [{ header, question, options: [description] }].
let mirror = { blocks: [], history: [] }
let blockKeys = new Set()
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
let settings = { language: 'en', style: 'as-written', autoTranslate: false, scope: 'last', askEngine: 'claude-fork', smartEngine: 'claude-haiku', mirrorMode: 'fast' }
applySettings(stored)
// Set once the CLI engine's responsibility notice has been shown; the window can't set it.
let cliNoticeShown = stored.cliNoticeShown === true
const clients = new Set()
const helpers = new Set() // child processes the server owns; each dies with it, tree and all
const pendingModel = new Map() // id -> resolve, for Claude calls run by the mod
// Every mod call whose result hasn't come back, settled or not: a cancelled or
// timed-out call's late result still spends Claude quota, and is counted.
const unreported = new Map()
let latestInput
let pendingQuote
let sessionDirectory = CWD
const currentQuote = quote => quote?.session === sessionId && quote.start === threadStart && quote.cwd === sessionDirectory
function rememberInput(usage) {
  if (Number.isFinite(usage?.input_tokens)) latestInput = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
}
let usage = { claudeQuota: 0, estimatedBudgetTokens: 0 } // Claude tokens sidechat's mod calls spent while this server ran
let askQueue = Promise.resolve()
let running // the answer being written: { id, controller }; Cancel aborts its controller
let mirrorQueue = Promise.resolve()
// Whether Fast can run here for `target`: 'checking', 'ready', or 'disabled' with a reason and a fix.
let fast = { state: 'checking' }
let policy = {
  freeAuto: typeof stored.freeAuto === 'boolean' ? stored.freeAuto : stored.autoTranslate !== false,
  consentedSmartKey: undefined, mirrorNotice: '', consentVersion: 0,
}
function mirrorRoute() {
  const target = targetOf(settings.language)
  if (isPassThrough(target, settings.style)) return { kind: 'free' }
  if (settings.mirrorMode === 'fast' && settings.style === 'as-written') {
    if (fast.state === 'checking' || fast.target !== target.code) return { kind: 'checking' }
    if (fast.state === 'ready') return { kind: 'free' }
  }
  return { kind: 'paid', token: smartRouteKey() }
}
function smartRouteKey() {
  const profile = profiles[settings.smartEngine]
  return createHash('sha256').update(JSON.stringify([settings.smartEngine, profile.baseUrl, profile.model, profile.destinationVersion, settings.language, settings.style])).digest('hex')
}
const sameRoute = (a, b) => a?.kind === b.kind && a.token === b.token
function syncMirrorPolicy(previous, choice) {
  const route = mirrorRoute()
  if (!sameRoute(previous, route)) {
    policy.consentVersion++
    policy.consentedSmartKey = undefined
    policy.mirrorNotice = route.kind !== 'paid' ? '' : 'Auto-mirror is off. Turn it on to use Claude quota or your API key.'
  } else if (typeof choice === 'boolean' && route.kind !== 'checking') {
    policy.consentVersion++
    if (route.kind === 'free') policy.freeAuto = choice
    else policy.consentedSmartKey = choice ? route.token : undefined
    policy.mirrorNotice = ''
  }
  settings.autoTranslate = route.kind === 'free' ? policy.freeAuto : route.kind === 'paid' && policy.consentedSmartKey === route.token
}
const jobs = new WeakMap()
const translationCache = new WeakMap()
let activeTranslationKey
function selectTranslations() {
  const key = JSON.stringify([smartRouteKey(), settings.mirrorMode, mirrorRoute().kind === 'paid'])
  if (key === activeTranslationKey) return
  for (const block of mirror.blocks) {
    if (block.translation === undefined && !block.error && !block.isTranslating && !translationCache.has(block)) continue
    let cache = translationCache.get(block)
    if (!cache) {
      cache = new Map()
      translationCache.set(block, cache)
    }
    if (block.translation !== undefined && !block.error) {
      const { translation, meta, via, lang, dir } = block
      cache.set(activeTranslationKey, { translation, meta, via, lang, dir })
    } else cache.delete(activeTranslationKey)
    jobs.delete(block)
    Object.assign(block, { translation: undefined, meta: undefined, via: undefined, lang: undefined, dir: undefined,
      error: undefined, isTranslating: false }, cache.get(key))
    showBlock(block)
  }
  activeTranslationKey = key
}
syncMirrorPolicy()
selectTranslations()
let fastCheck // the check in flight, if any

// Keeps the rest of the file (the developer's profiles) as it is now, edits since startup included.
const savePrefs = () => {
  try { store.saveSettings({ ...settings, freeAuto: policy.freeAuto, ...(cliNoticeShown && { cliNoticeShown }) }) }
  catch (err) { log(`prefs not saved: ${err.code ?? 'configuration error'}`); return false }
  return true
}

// ---- transcript views ------------------------------------------------------
const render = list =>
  list.map(m => [m.text.trim() ? `## ${m.role}\n${m.text}` : '', ...m.tools].filter(Boolean).join('\n\n')).join('\n\n')

const lastPromptIndex = () => {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].isPrompt) return i
  return -1
}
const firstPrompt = () => messages.find(m => m.isPrompt)?.text ?? ''
const lastTurn = () => render(messages.slice(Math.max(lastPromptIndex(), 0)))
const capped = (text, max) => {
  const mark = '[older part cut]\n'
  if (text.length <= max) return text
  return max > mark.length ? `${mark}${text.slice(-(max - mark.length))}` : text.slice(-max)
}
const context = (scope, max) =>
  scope === 'full'
    ? `The full transcript of the session:\n${capped(render(messages), max)}`
    : capped(`The session's first request (its goal):\n${firstPrompt()}\n\nThe latest turn:\n${lastTurn()}`, max)

// ---- SSE -------------------------------------------------------------------
const send = (event, data) => {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const res of clients) {
    if (res.destroyed) clients.delete(res)
    else res.write(frame)
  }
}
const appendChat = msg => {
  chat.push(msg)
  send('msg', msg)
}
function preferences() {
  const target = targetOf(settings.language)
  return {
    settings, target, fast, mirrorNotice: policy.mirrorNotice,
    mirrorRoute: mirrorRoute(),
    smartRouteKey: smartRouteKey(),
    smartUsesCredit: !isPassThrough(target, settings.style),
  }
}
const snapshot = () => ({ chat, mirror, engines: engines(), presets: PRESETS, languages: LANGUAGES, usage, title, ...preferences() })
let catalog = JSON.stringify(engines())
function refreshProfiles() {
  const previous = mirrorRoute()
  loadProfiles()
  if (!Object.hasOwn(profiles, settings.smartEngine)) settings.smartEngine = 'claude-haiku'
  if (!Object.hasOwn(profiles, settings.askEngine)) settings.askEngine = 'claude-fork'
  const next = JSON.stringify(engines())
  if (next === catalog) return
  catalog = next
  syncMirrorPolicy(previous)
  selectTranslations()
  send('profiles', { engines: engines(), ...preferences() })
}
setInterval(() => {
  if (clients.size) {
    try { refreshProfiles() } catch { /* The next request retries reading the config. */ }
  }
}, 1000).unref()
// What an item written in the target language carries, so the window can show it:
// it keeps its own language and direction when the setting changes later.
const written = (target, text) => ({ lang: target.code, dir: directionOf(target, text) })
// Prunes dead connections, so a closed window stops auto-translate.
setInterval(() => send('ping', {}), 15_000).unref()

// ---- engines -------------------------------------------------------------
const USAGE_KEYS = { in: 'input_tokens', out: 'output_tokens', cached: 'cache_read_input_tokens', written: 'cache_creation_input_tokens' }
const tokensOf = u => u ? Object.fromEntries(Object.entries(USAGE_KEYS).map(([k, key]) => [k, u[key] ?? 0])) : undefined
const claudeQuotaOf = u => u ? Object.values(tokensOf(u)).reduce((a, b) => a + b, 0) : undefined

// Asks the mod to run a Claude call; it answers on POST /model-result.
// Resolves { text, tokens?, claudeQuota? }; rejects with the mod's `reason`.
// The mod can't abort its call, so an aborted `signal` only settles it here, at once.
const runClaude = (kind, { prompt, system, signal }) =>
  new Promise((resolve, reject) => {
    const id = randomUUID()
    const finish = r => {
      if (!pendingModel.delete(id)) return
      signal?.removeEventListener('abort', cancel)
      if (!r.ok) {
        const denied = [r.reason, r.error].some(value => /model budget for this plugin is spent|^budget[-_](?:exceeded|exhausted)$/i.test(value))
        reject(Object.assign(new Error(denied ? 'claudeBudgetDenied' : r.reason ?? r.error ?? 'failed'), { reason: r.reason }))
        return
      }
      resolve({ text: r.text, tokens: tokensOf(r.usage), claudeQuota: claudeQuotaOf(r.usage) })
    }
    const cancel = () => finish({ ok: false, error: 'cancelled' })
    if (signal?.aborted) { reject(new Error('cancelled')); return }
    pendingModel.set(id, finish)
    // A scoped Haiku prompt does not measure the saved session's input size.
    unreported.set(id, kind === 'fork' ? sessionId : undefined)
    signal?.addEventListener('abort', cancel, { once: true })
    setTimeout(() => finish({ ok: false, error: 'timed out' }), CALL_TIMEOUT_MS).unref()
    process.stdout.write(`${JSON.stringify({ type: kind, id, prompt, system })}\n`)
  })

// Runs a CLI engine on one prompt, with direct arguments from an empty scratch
// dir inside the server's temp folder, never the repo. Resolves { text }. A
// timeout or Cancel kills the child, tree and all; Cancel settles at once, and
// the scratch dir goes once the child has closed.
async function runCli(p, prompt, signal) {
  const why = shimRefusal(p.command)
  if (why) throw new Error(why)
  signal?.throwIfAborted()
  const scratch = mkdtempSync(join(DIR, 'cli-'))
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
      if (timedOut) reject(new Error(`${p.label} timed out after ${CALL_TIMEOUT_MS / 1000}s`))
      else if (code === 0) resolve({ text: Buffer.concat(out).toString('utf8').trim() })
      else reject(new Error(`${p.label} exited with code ${code}: ${Buffer.concat(err).toString('utf8').trim().slice(-300)}`))
    })
  })
}

// A mod call's result, on time or late: its usage always counts; its text only while the call is pending.
function receiveModelResult(r) {
  const callSession = unreported.get(r.id)
  if (!unreported.delete(r.id)) return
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
}

// A Claude call takes one prompt: earlier turns are written out before the last.
const asPrompt = list =>
  list.length === 1 ? list[0].content : list.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n')
// The instruction, then the conversation, as one prompt (the fork and CLI engines).
const withInstruction = (system, list) => [system, asPrompt(list)].filter(Boolean).join('\n\n')

// Every chat engine: { system?, messages: [{ role, content }], onChunk?, signal? } in,
// { text, footer: { engine, latencyMs, tokens?, claudeQuota } } out; a failure throws,
// and so does an aborted `signal`, at once.
async function chatWith(id, { system, messages: list, onChunk, signal }) {
  const p = profiles[id]
  const started = Date.now()
  let r
  if (p.type === 'openai-compatible') {
    r = { ...(await chatCompletion({ ...p, system, messages: list, onChunk, signal, timeoutMs: CALL_TIMEOUT_MS })), claudeQuota: 0 }
  } else if (p.type === 'cli') {
    // One combined prompt: the instruction, the context and the question.
    r = { ...(await runCli(p, withInstruction(system, list), signal)), claudeQuota: 0 }
  } else if (p.type === 'claude-fork') {
    // No system instruction: one would break the fork's cache, so it leads the prompt.
    r = await runClaude('fork', { prompt: withInstruction(system, list), signal })
  } else {
    r = await runClaude('haiku', { prompt: asPrompt(list), system, signal })
  }
  return { text: r.text, footer: { engine: p.label, latencyMs: Date.now() - started, tokens: r.tokens, claudeQuota: r.claudeQuota } }
}

// Streams engine output into the answer already in the timeline.
// A failure is kept apart in `msg.error`: it is English, whatever the target.
// A cancelled answer keeps what streamed before Cancel, with no error.
async function answerInto(msg, id, target, run, { signal }) {
  const started = Date.now()
  const put = text => Object.assign(msg, { text }, written(target, text))
  try {
    const r = await run(piece => { put(msg.text + piece); send('msg', msg) })
    put(r.text)
    msg.meta = r.footer
  } catch (err) {
    const isCancelled = signal?.aborted === true
    if (!isCancelled) msg.error = String(err.message ?? err)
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
    .map(m => ({ role: m.kind === 'user' ? 'user' : 'assistant', content: m.text || (m.error ? `Error: ${m.error}` : '') }))

// ---- actions -------------------------------------------------------------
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

function queueAsk({ question, isEnglish, scope, engine: id, revision, language, style, quote }) {
  const target = targetOf(language)
  const tutor = tutorPrompt(target, style)
  const start = threadStart
  const end = chat.length
  // A question the window itself wrote is English, whatever the target.
  appendChat({ id: randomUUID(), seq: ++seq, kind: 'user', text: question, ...(quote && { investigate: true }), done: true, ...(isEnglish ? { lang: 'en', dir: 'ltr' } : written(target, question)) })
  if (profiles[id]?.type === 'cli' && !cliNoticeShown) {
    cliNoticeShown = true
    savePrefs()
    appendChat({ id: randomUUID(), seq: ++seq, kind: 'notice', text: CLI_NOTICE, done: true, lang: 'en', dir: 'ltr' })
  }
  const msg = { id: randomUUID(), seq: ++seq, kind: 'answer', text: '', done: false, queued: true, ...(quote && { investigate: true, files: [] }), ...written(target, '') }
  appendChat(msg)
  askQueue = askQueue.then(async () => {
    const sideChat = [...sideTurns(start, end), { role: 'user', content: question }]
    running = { id: msg.id, controller: new AbortController() }
    const { signal } = running.controller
    delete msg.queued
    send('msg', msg)
    try {
      await answerInto(msg, id, target, async onChunk => {
        if (quote) {
          if (!currentQuote(quote)) throw Error('staleInvestigate')
          const started = Date.now()
          const result = await investigate({ session: sessionId, cwd: sessionDirectory, prompt: withInstruction(tutor, sideChat),
            startHelper, signal, onChunk, timeoutMs: Math.min(Number(process.env.SIDECHAT_INVESTIGATE_TIMEOUT_MS) || CALL_TIMEOUT_MS, CALL_TIMEOUT_MS),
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
          refreshProfiles()
          if (!profiles[id] || profiles[id].revision !== revision) throw Error('engineChanged')
          return await chatWith(id, { ...askRequest(id, scope, tutor, sideChat), onChunk, signal })
        } catch (err) {
          if (err.reason !== 'nothing-to-fork' || signal.aborted) throw err
          // Before the session's first turn there is nothing to fork: Haiku reads the transcript instead.
          return chatWith('claude-haiku', { ...askRequest('claude-haiku', 'full', tutor, sideChat), onChunk, signal })
        }
      }, { signal })
    } finally { running = undefined }
  }).catch(err => log(`ask failed: ${err}`))
}

// ---- mirror ----------------------------------------------------------------
const blockKey = b => {
  const { uuid, index, ...content } = b
  return `${sessionId}:${uuid}:${index}:${createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16)}`
}
const showBlock = b => send('block', b)
const str = v => (typeof v === 'string' ? v : '')
const list = v => (Array.isArray(v) ? v : [])
// An AskUserQuestion input, as the window draws it: strings only, whatever the model sent.
const questionsOf = input => list(input?.questions).map(q => ({
  header: str(q?.header),
  question: str(q?.question),
  options: list(q?.options).map(o => ({ label: str(o?.label), description: str(o?.description) })),
}))

// Merges blocks from the mod. A block already held is skipped, so a re-sent
// buffer never overwrites a translation or translates twice. Blocks of the
// opening load, or that land while no window is open, stay untranslated.
function receiveMirror({ session, cwd, blocks, history, isOpening }) {
  followSession(session, cwd)
  if (Array.isArray(history) && history.length) mirror.history = history
  for (const b of Array.isArray(blocks) ? blocks : []) {
    const key = blockKey(b)
    if (blockKeys.has(key)) continue
    blockKeys.add(key)
    const { input, ...rest } = b
    const block = { ...(b.kind === 'ask' ? { ...rest, questions: questionsOf(input) } : b), key, seq: ++seq, isEarlier: isOpening === true || clients.size === 0 }
    mirror.blocks.push(block)
    showBlock(block)
    // A live prompt follows auto-mirror only while the path is free (pass-through, or Fast
    // ready for the target); otherwise it waits for Translate.
    if (settings.autoTranslate && !block.isEarlier && mirrorsWithoutTranslateClick(block, mirrorRoute())) translate(block, false, true)
  }
}

function mirrorsWithoutTranslateClick(block, route) {
  return block.kind === 'reply' || block.kind === 'ask' || (block.kind === 'prompt' && route.kind === 'free')
}

const TRANSLATABLE = new Set(['prompt', 'reply', 'ask'])
// Translate and Retry from the window: blocks of this session only, and a
// translated one again only on Retry. Nothing else spends on the window's behalf.
function translateKeys({ keys, retry }) {
  for (const key of list(keys)) {
    const block = mirror.blocks.find(b => b.key === key)
    if (block && TRANSLATABLE.has(block.kind) && (retry === true || block.translation === undefined)) translate(block, retry === true)
  }
}

// The strings of a card's translation, or undefined unless it is exactly `length` strings.
function parseStrings(text, length) {
  try {
    const out = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
    return Array.isArray(out) && out.length === length && out.every(x => typeof x === 'string') ? out : undefined
  } catch { return undefined }
}

// A retry always uses Smart: "Retry with Smart" after Fast, "Retry" after Smart.
function translate(block, isRetry = false, automatic = false) {
  if (block.isTranslating) return // queued or running: one call per click
  const { smartEngine: id, language, style } = settings
  const target = targetOf(language)
  const isFast = !isRetry && settings.mirrorMode === 'fast' && mirrorRoute().kind !== 'paid'
  const version = policy.consentVersion
  const job = {}
  jobs.set(block, job)
  // A block whose session's mirror was reset is never translated, nor shown.
  const isCurrent = () => jobs.get(block) === job && mirror.blocks.includes(block)
  block.isTranslating = true
  showBlock(block)
  // Pass-through waits its turn too, so blocks appear in the session's order.
  mirrorQueue = mirrorQueue.then(async () => {
    refreshProfiles()
    if (!isCurrent() || (automatic && (!clients.size || !settings.autoTranslate || version !== policy.consentVersion || language !== settings.language))) return
    if (isPassThrough(target, style)) {
      const translation = block.kind === 'ask' ? block.questions.map(q => ({ header: q.header, question: q.question, options: q.options.map(o => o.description) })) : block.text
      Object.assign(block, { translation, via: 'pass-through', error: undefined, isTranslating: false }, written(target, ''))
      showBlock(block)
      return
    }
    // Fast never falls back to another engine: while it can't run, blocks stay English.
    if (isFast) {
      // A language change during a check chains another; wait for the last.
      while (fastCheck) await fastCheck
      if (fast.state === 'ready' && fast.target === target.code && isCurrent()) await translateFast(block, target, isCurrent)
      return
    }
    if (block.kind === 'ask') { await translateCard(block, id, target, style, isCurrent); return }
    // A failed call keeps what the block showed before (English, the first time), so Translate or Retry can run again.
    try {
      const r = await chatWith(id, { system: mirrorPrompt(target, style), messages: [{ role: 'user', content: block.text }] })
      if (!isCurrent()) return
      if (!keepsFences([block.text], [r.text])) rejectTranslation(block, 'smart')
      else Object.assign(block, { translation: r.text, error: undefined, meta: r.footer, via: 'smart' }, written(target, r.text))
    } catch (err) {
      if (isCurrent()) Object.assign(block, { error: String(err.message ?? err), via: 'smart' })
    }
  }).catch(err => log(`mirror failed: ${err}`)).finally(() => {
    if (!isCurrent() || !block.isTranslating) return
    block.isTranslating = false
    showBlock(block)
  })
}

function rejectTranslation(block, via, error = 'The translation changed fenced code.') {
  Object.assign(block, { translation: undefined, meta: undefined, lang: undefined, dir: undefined, error, via })
}

// A card's prose goes out as one JSON array and comes back the same shape;
// anything else leaves the card in English.
async function translateCard(block, id, target, style, isCurrent) {
  const strings = block.questions.flatMap(q => [q.header, q.question, ...q.options.map(o => o.description)])
  try {
    const r = await chatWith(id, { system: cardPrompt(target, style), messages: [{ role: 'user', content: JSON.stringify(strings) }] })
    const out = parseStrings(r.text, strings.length)
    if (!out) log(`card ${block.key}: the translation did not come back as ${strings.length} strings`)
    else if (isCurrent() && !keepsFences(strings, out)) rejectTranslation(block, 'smart')
    else if (isCurrent()) {
      let i = 0
      block.translation = block.questions.map(q => ({ header: out[i++], question: out[i++], options: q.options.map(() => out[i++]) }))
      Object.assign(block, { meta: r.footer, via: 'smart', error: undefined }, written(target, out.join('\n')))
    }
  } catch (err) {
    if (isCurrent()) Object.assign(block, { error: String(err.message ?? err), via: 'smart' })
    log(`card ${block.key} failed: ${err}`)
  }
  if (isCurrent()) { block.isTranslating = false; showBlock(block) }
}

// ---- title -----------------------------------------------------------------
// `sidechat · <repo> · <branch>`: the short hash on a detached HEAD, no branch outside git.
let title = `sidechat · ${PROJECT}`
const git = args => new Promise(resolve =>
  execFile('git', args, { cwd: CWD, timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? undefined : out.trim())))
let titleQueue = Promise.resolve()
// Read at startup and after each finished turn; queued, so a slow read never overwrites a newer one.
const refreshTitle = () => {
  titleQueue = titleQueue.then(async () => {
    let branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'])
    if (branch === 'HEAD') branch = await git(['rev-parse', '--short', 'HEAD'])
    const next = ['sidechat', PROJECT, branch].filter(Boolean).join(' · ')
    if (next !== title) { title = next; send('title', title) }
  }).catch(err => log(`title: ${err}`))
}
refreshTitle()

// Masks code, URLs and paths, translates the prose on device, and puts the masks
// back. A lost mask or a helper failure leaves the block as it was (English, the
// first time) with the error, offering "Retry with Smart"; nothing is spent either way.
async function translateFast(block, target, isCurrent) {
  const started = Date.now()
  // A card's prose is its header, question and option descriptions, in that order.
  const strings = block.kind === 'ask' ? block.questions.flatMap(q => [q.header, q.question, ...q.options.map(o => o.description)]) : [block.text]
  const splits = strings.map(text => splitMarkdown(String(text ?? '')))
  let out = null
  let error = 'A masked span (code, a URL or a path) did not come back from translation.'
  try {
    const translated = await apple.translate(splits.flatMap(x => x.segments), SOURCE_LANG, target.code)
    let i = 0
    const rebuilt = splits.map(x => x.rebuild(translated.slice(i, (i += x.segments.length))))
    if (!rebuilt.includes(null)) out = rebuilt
  } catch (err) {
    error = `Apple translation failed: ${err.message}`
    log(`fast failed: ${err}`)
  }
  if (!isCurrent()) return
  const meta = { engine: 'Apple (on device)', latencyMs: Date.now() - started, claudeQuota: 0 }
  if (!out) rejectTranslation(block, 'fast', error)
  else if (!keepsFences(strings, out)) rejectTranslation(block, 'fast')
  else {
    let i = 0
    const translation = block.kind === 'ask' ? block.questions.map(q => ({ header: out[i++], question: out[i++], options: q.options.map(() => out[i++]) })) : out[0]
    Object.assign(block, { translation, error: undefined, meta, via: 'fast' }, written(target, out.join('\n')))
  }
  block.isTranslating = false
  showBlock(block)
}

// A new session id from the mod (a /clear or a resume): the transcript and
// mirror start over, and the Ask thread gets a divider.
function followSession(session, cwd) {
  if (typeof session === 'string' && (session !== sessionId || cwd)) sessionDirectory = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined
  if (typeof session !== 'string' || session === sessionId) return
  log(`session changed: ${sessionId} -> ${session}`)
  sessionId = session
  latestInput = pendingQuote = undefined
  messages = []
  mirror = { blocks: [], history: [] }
  blockKeys = new Set()
  chat.push({ id: randomUUID(), seq: ++seq, kind: 'divider', text: 'new session', done: true })
  threadStart = chat.length
  send('snapshot', snapshot())
}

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

const matchesEngine = (shown, id) => shown?.id === id && shown.revision === profiles[id].revision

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
    res.end(UI.replaceAll('__NONCE__', nonce).replaceAll('__TITLE__', () => escapeHtml(title)))
    return
  }
  if (req.method === 'GET' && url.pathname === '/events') {
    if (!hasCookie) return forbidden()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    try { refreshProfiles() } catch { return res.end() }
    clients.add(res)
    checkFast()
    res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`)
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
    try { refreshProfiles() } catch { return res.writeHead(503).end() }
  }
  switch (url.pathname) {
    case '/profiles': {
      try {
        const status = store.saveProfile(body, new Set([...BUILT_IN, ...Object.keys(cliProfiles)]))
        if (status === 204) refreshProfiles()
        return res.writeHead(status).end()
      } catch { return res.writeHead(503).end() }
    }
    case '/models': {
      if (!validEndpoint(body.baseUrl)) return res.writeHead(400).end()
      if (body.id !== undefined && typeof body.id !== 'string') return res.writeHead(400).end()
      const p = Object.hasOwn(profiles, body.id) ? profiles[body.id] : undefined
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
    case '/transcript':
      followSession(body.session, body.cwd)
      if (Array.isArray(body.messages)) messages = body.messages
      log(`transcript: ${messages.length} messages`)
      // The mod pushes the transcript when a turn finishes: the branch may have moved.
      refreshTitle()
      break
    case '/mirror':
      receiveMirror(body)
      break
    case '/translate':
      if (body.keys?.length && !matchesEngine(body.engine, settings.smartEngine)) return res.writeHead(409).end()
      translateKeys(body)
      break
    case '/investigate': {
      const question = typeof body.question === 'string' && body.question.trim()
      if (!question) return res.writeHead(400).end()
      if (!sessionDirectory) return res.writeHead(409).end()
      if (body.confirmation === undefined) {
        const estimate = latestInput ?? Math.ceil(messages.reduce((n, m) => n + (m.text?.length ?? 0) + (m.tools ?? []).join('').length, 0) / 4)
        pendingQuote = { question, confirmation: randomUUID(), session: sessionId, start: threadStart, cwd: sessionDirectory }
        return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ estimate, confirmation: pendingQuote.confirmation }))
      }
      const quote = pendingQuote
      if (!quote || quote.confirmation !== body.confirmation || quote.question !== question || !currentQuote(quote)) return res.writeHead(409).end()
      pendingQuote = undefined
      queueAsk({ question, engine: 'Investigate', language: settings.language, style: settings.style, quote })
      break
    }
    case '/ask':
      if (typeof body.question === 'string' && body.question.trim()) {
        // The choices as they were when it was asked, even if they change while it waits.
        const { askEngine: engine, language, style } = settings
        if (!matchesEngine(body.engine, engine)) return res.writeHead(409).end()
        queueAsk({ question: body.question.trim(), isEnglish: body.isEnglish === true, scope: body.scope, engine, revision: profiles[engine].revision, language, style })
      }
      break
    case '/cancel':
      // Only the answer the window means: a click that lands after it finished cancels nothing.
      if (running && body.id === running.id) running.controller.abort()
      break
    case '/settings': {
      if ('profiles' in body || 'cliProfiles' in body) return res.writeHead(400).end()
      const previous = mirrorRoute()
      const wasFast = settings.mirrorMode === 'fast' && previous.kind !== 'paid'
      const previousLanguage = settings.language
      if (body.mirrorMode === 'smart' && body.smartRouteKey !== undefined && body.smartRouteKey !== smartRouteKey()) {
        send('settings', preferences())
        break
      }
      const before = { settings: { ...settings }, fast, policy: { ...policy } }
      applySettings(body)
      if (previousLanguage !== settings.language) fast = { state: 'checking' }
      syncMirrorPolicy(previous, body.mirrorRoute === undefined || sameRoute(body.mirrorRoute, previous) ? body.autoTranslate : undefined)
      if (!savePrefs()) {
        ;({ settings, fast, policy } = before)
        send('settings', preferences())
        return res.writeHead(503).end()
      }
      selectTranslations()
      if (wasFast && body.mirrorMode === 'smart' && clients.size) {
        const start = mirror.blocks.findLastIndex(b => b.kind === 'prompt')
        const route = mirrorRoute()
        for (const block of mirror.blocks.slice(Math.max(0, start))) {
          if (mirrorsWithoutTranslateClick(block, route)) translate(block, true)
        }
      }
      send('settings', preferences())
      if (clients.size) checkFast()
      log(`settings: ${JSON.stringify(settings)}`)
      break
    }
    case '/new-chat':
    case '/reset':
      appendChat({ id: randomUUID(), seq: ++seq, kind: 'divider', text: 'new thread', done: true })
      threadStart = chat.length
      break
    case '/model-result':
      receiveModelResult(body)
      break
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
  res.writeHead(204).end()
})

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
const apple = createApple({ start: startHelper, log })
// Checked on first use, when a window opens (the mirror runs only then), and
// again on each new window while Fast is disabled: a pack may have been downloaded since.
function checkFast() {
  const target = targetOf(settings.language)
  if (fastCheck || (fast.state === 'ready' && fast.target === target.code)) return
  // A re-check shows the last result until its own lands.
  fastCheck = (target.code === SOURCE_LANG
    ? Promise.resolve({ state: 'ready' }) // English as written passes through; nothing runs
    : target.code
      ? apple.check(SOURCE_LANG, target.code)
      : Promise.resolve({ state: 'disabled', reason: `Fast needs a language from the list, and "${target.name}" isn't one.`, fix: 'Pick it from the list, or use Smart for the mirror instead.' })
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
// Tests stand a stub in for the helpers (Apple, CLI engines, Investigate) until those land.
if (process.env.SIDECHAT_STUB_HELPER) startHelper(process.execPath, [process.env.SIDECHAT_STUB_HELPER], { stdio: 'ignore' })
