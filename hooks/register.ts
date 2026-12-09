import type { ApiContentBlock, EngineInterface, Register, SessionAppendDoor, SessionAppendMessage, SessionMessage } from 'claude-code'

// The first bare /sidechat joins this terminal to the user's one local daemon
// through a bridge (server/bridge.mjs); the mod then feeds the daemon this
// session after each main turn, and runs the Claude-side model calls it asks
// of this terminal. An approved Send is the only write to the main session.
//
// It also keeps the mirror's buffer: the main conversation's append events
// from session start, filtered to what the mirror shows, whether or not a
// server runs. Each block carries the row's uuid (stable: the transcript file
// and $.session.messages use the same one), its index in the row, and its
// number in the buffer (`n`). A push that fails leaves a gap: the next one
// replays the blocks the attachment has not taken, in order, ahead of the new
// ones, naming them (`replayThrough`) so the window keeps them as earlier
// originals.

const TOOL_TEXT_CAP = 3000
const READY_TIMEOUT_MS = 10_000
const SEND_TIMEOUT_MS = 120_000

type Msg = { role: 'user' | 'assistant'; text: string; isPrompt: boolean; tools: string[] }
type Server = { url: string; token: string }
// The wire type of POST /mirror's blocks (server/attachment.mjs reads the same), less `n`.
type Block =
  | { kind: 'prompt'; uuid: string; index: number; text: string; sendId?: string }
  | { kind: 'reply'; uuid: string; index: number; text: string }
  | { kind: 'tool'; uuid: string; index: number; toolUseId: string; tool: string; input: string }
  | { kind: 'ask'; uuid: string; index: number; toolUseId: string; input: unknown }
  | { kind: 'tool-result'; uuid: string; index: number; toolUseId: string; text: string; isError: boolean }
// Earlier turns read from the session message list, with no row ids: the daemon keys
// them and shows them as Earlier turns ahead of the buffer's blocks.
type HistoryBlock = { kind: 'prompt' | 'reply' | 'tool'; text: string }
type Numbered = Block & { n: number }
// `selected`: the space and tab label of this session in the window, once known.
type Opened = { state: 'already-open' | 'app' | 'browser' | 'failed'; url: string; selected?: { space: string; label: string } }
type Line = { type?: string; url?: string; token?: string; id?: string; text?: string; prompt?: string; system?: string; session?: string }

const clip = (s: string) =>
  s.length > TOOL_TEXT_CAP ? `${s.slice(0, TOOL_TEXT_CAP)}\n…[cut ${s.length - TOOL_TEXT_CAP} chars]` : s

const shown = (text: string) => ({ text, isTextDisplayOnly: true as const })

let server: Server | undefined // the window's address and this attachment's credential
// The last attachment's, kept after its bridge stops: Claude Code's /exit stops
// the bridge before the session end, which still ends the attachment with it.
let lastServer: Server | undefined

// The mirror buffer, for the session `bufferSession`; `seen` holds every main
// row's uuid since the mod loaded, kept or not, to find where the buffer begins.
let buffer: Numbered[] = []
let seen = new Set<string>()
let bufferSession: string | undefined
let numbered = 0 // the last block's number in the buffer
let taken = 0 // the highest number the attachment took
// Appends are recorded and sent in order, off the main session's hot path.
let mirrorQueue: Promise<void> = Promise.resolve()
// Live pushes wait for the opening load, so no block reaches the server ahead of earlier ones.
let isMirrorLoaded = false

async function post($: EngineInterface, path: string, body: unknown, to = server) {
  if (!to) return
  return $.http.fetch(`${to.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sidechat-token': to.token },
    body: JSON.stringify(body),
  })
}

type TurnReport = { session: string; cwd: string; turnId: string; state: 'started' | 'completed'; sendId?: string }
// The daemon waits for this Send's result and completion independently.
// Keep its completion through a bridge interruption until the daemon takes it.
let pendingCompletion: TurnReport | undefined

async function postTurn($: EngineInterface, report: TurnReport, to: Server) {
  try {
    const response = await post($, '/turn', report, to)
    if (response?.ok && pendingCompletion === report) pendingCompletion = undefined
  } catch (err) { $.ui.log(`sidechat: turn report failed: ${err}`, { to: 'debug' }) }
}

async function reportTurn($: EngineInterface, turnId: string, state: 'started' | 'completed', sendId?: string) {
  const to = server
  if (!to) return
  const [session, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
  const report = { session, cwd, turnId, state, sendId }
  if (sendId && to === server && !endedSessions.has(session)) pendingCompletion = report
  await postTurn($, report, to)
}

// A row the person typed: user text, not a tool result.
const isPrompt = (m: SessionMessage) => m.role === 'user' && m.text.trim() !== '' && !m.toolResults?.length

async function pushTranscript($: EngineInterface) {
  if (!server) return
  const [session, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
  const messages = await $.session.messages()
  if ('deny' in messages) return
  const out: Msg[] = messages.map(m => ({
    role: m.role,
    text: m.text,
    isPrompt: isPrompt(m),
    tools: m.toolUses.map(
      t => `tool ${t.tool} ${clip(JSON.stringify(t.input))}${t.text ? `\nresult${t.isError ? ' (error)' : ''}: ${clip(t.text)}` : ''}`,
    ),
  }))
  await post($, '/transcript', { session, cwd, messages: out })
}

const textOf = (blocks: ApiContentBlock[]) =>
  blocks.filter(b => b.type === 'text').map(b => String(b.text ?? '')).join('\n\n')

// What the mirror keeps of one appended row; [] for a row it drops.
function toBlocks(door: SessionAppendDoor, message: SessionAppendMessage, uuid: string, sendId?: string): Block[] {
  if (door === 'prompt') {
    const text = textOf(message.content)
    return message.isMeta || !text.trim() ? [] : [{ kind: 'prompt', uuid, index: 0, text, sendId }]
  }
  if (door === 'response') {
    return message.content.flatMap((b, index): Block[] => {
      if (b.type === 'text' && String(b.text ?? '').trim()) return [{ kind: 'reply', uuid, index, text: String(b.text) }]
      if (b.type !== 'tool_use') return []
      const toolUseId = String(b.id)
      if (b.name === 'AskUserQuestion') return [{ kind: 'ask', uuid, index, toolUseId, input: b.input }]
      return [{ kind: 'tool', uuid, index, toolUseId, tool: String(b.name), input: clip(JSON.stringify(b.input)) }]
    })
  }
  if (door === 'tool-result') {
    return message.content.flatMap((b, index): Block[] => {
      if (b.type !== 'tool_result') return []
      const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? textOf(b.content) : ''
      return [{ kind: 'tool-result', uuid, index, toolUseId: String(b.tool_use_id), text: clip(text), isError: b.is_error === true }]
    })
  }
  return []
}

// Starts the buffer over when the session id changed (a /clear or a resume).
// `asked` is the id read when the row was appended, not when its turn in the queue came.
async function currentSession(asked: Promise<string>) {
  const id = await asked
  if (id !== bufferSession) {
    bufferSession = id
    buffer = []
    seen = new Set()
    numbered = taken = 0
  }
  return id
}

function record($: EngineInterface, uuid: string, blocks: Block[]) {
  const asked = $.session.id()
  const directory = $.session.cwd()
  mirrorQueue = mirrorQueue.then(async () => {
    const [session, cwd] = await Promise.all([currentSession(asked), directory])
    seen.add(uuid)
    if (!blocks.length) return
    const first = numbered + 1
    buffer.push(...blocks.map(b => ({ ...b, n: ++numbered })))
    if (isMirrorLoaded) await pushFrom($, session, cwd, first)
  }).catch(err => $.ui.log(`sidechat: mirror push failed: ${err}`, { to: 'debug' }))
}

// Pushes every block the attachment has not taken; those before `live` are replayed.
async function pushFrom($: EngineInterface, session: string, cwd: string, live: number) {
  const pending = buffer.filter(b => b.n > taken)
  if (!pending.length) return
  const res = await post($, '/mirror', { session, cwd, blocks: pending, ...(pending[0]!.n < live && { replayThrough: live - 1 }) })
  if (res?.ok) taken = pending.at(-1)!.n
}

// Back on the daemon after a break: what it missed goes now, not with the next row.
function replayMissed($: EngineInterface) {
  const directory = $.session.cwd()
  mirrorQueue = mirrorQueue.then(async () => {
    if (isMirrorLoaded && bufferSession !== undefined) await pushFrom($, bufferSession, await directory, numbered + 1)
  }).catch(err => $.ui.log(`sidechat: mirror replay failed: ${err}`, { to: 'debug' }))
}

// Turns this buffer misses (the mod loaded after they happened, or they came
// from a resume) read from the session message list, as history.
async function earlierTurns($: EngineInterface): Promise<HistoryBlock[]> {
  const rows = await $.session.messages({ last: 4096 })
  if (!Array.isArray(rows)) return []
  // `seen` also holds rows the list never shows (attachments, hook rows), so
  // only a listed row the mod saw marks where the buffer begins.
  const first = rows.findIndex(r => r.uuid !== undefined && seen.has(r.uuid))
  const early = first >= 0 ? rows.slice(0, first) : rows
  return early.flatMap((m): HistoryBlock[] => {
    if (m.role === 'user') return isPrompt(m) ? [{ kind: 'prompt', text: m.text }] : []
    return [
      ...(m.text.trim() ? [{ kind: 'reply' as const, text: m.text }] : []),
      ...m.toolUses.map(t => ({ kind: 'tool' as const, text: `${t.tool} ${clip(JSON.stringify(t.input))}` })),
    ]
  })
}

// The opening load: the whole buffer plus any earlier history, in order with live pushes.
function sendOpening($: EngineInterface) {
  const asked = $.session.id()
  const directory = $.session.cwd()
  mirrorQueue = mirrorQueue.then(async () => {
    const [session, cwd] = await Promise.all([currentSession(asked), directory])
    const res = await post($, '/mirror', { session, cwd, blocks: buffer, history: await earlierTurns($), isOpening: true })
    // Each opening is a fresh attachment's: it took nothing a previous one did.
    taken = res?.ok ? numbered : 0
    isMirrorLoaded = true
  }).catch(err => $.ui.log(`sidechat: mirror load failed: ${err}`, { to: 'debug' }))
  return mirrorQueue
}

// Sessions this terminal ended with a /clear or a resume. A call the daemon
// asked for one of them would now read the next session, so it never runs.
const endedSessions = new Set<string>()

// One Claude call the daemon asked for; its answer (or failure) always goes
// back. A command the bridge printed again is never run twice.
const launched = new Set<string>()
async function runClaude($: EngineInterface, m: Line) {
  if (!m.id || launched.has(m.id)) return
  launched.add(m.id)
  if (m.session !== undefined && endedSessions.has(m.session)) {
    await post($, '/model-result', { id: m.id, ok: false, reason: 'stale-session' }).catch(() => undefined)
    return
  }
  try {
    const r = m.type === 'fork'
      ? await $.model.fork({ prompt: m.prompt ?? '' })
      : await $.model.complete({ model: 'haiku', prompt: m.prompt ?? '', system: m.system })
    await post($, '/model-result', r.isAnswered
      ? { id: m.id, ok: true, text: r.text, usage: r.usage }
      : { id: m.id, ok: false, reason: r.reason, ...('usage' in r && { usage: r.usage }), ...('error' in r && { error: r.error }) })
  } catch (err) {
    await post($, '/model-result', { id: m.id, ok: false, error: String(err) }).catch(() => undefined)
  }
}

type PendingSend = { session: string; to: Server }
const pendingSends = new Map<string, PendingSend>()
// The result POST can reach the daemon after the turn report. Name the Send
// on its completion so a racing terminal turn cannot release the queue.
let acceptedThisTurn: string | undefined
// A successful submit can return before its prompt row is appended. The text
// goes in only once the destination is verified, so only then can a row match.
const awaitingPrompt = new Map<string, string>() // Send id -> exact submitted text, in order

type SendResult = { state: 'accepted'; uuid?: string } | { state: 'failed'; reason: 'dropped' | 'timeout' | 'stale-session' | 'session-ended' | 'error' }
type StoredResult = { result: SendResult; to: Server; acknowledged: boolean }
const sendResults = new Map<string, StoredResult>()

function postSendResult($: EngineInterface, id: string, stored: StoredResult) {
  void post($, '/send-result', { id, ...stored.result }, stored.to).then(response => {
    // A late acknowledgement belongs to this result, even if a timeout
    // has since been replaced with the uuid of the accepted prompt.
    if (response?.ok) stored.acknowledged = true
  }).catch(() => undefined)
}

function settleSend($: EngineInterface, id: string, result: SendResult) {
  const pending = pendingSends.get(id)
  if (!pending) return
  const previous = sendResults.get(id)?.result
  // After a timeout keep matching the prompt by text: only its actual row
  // corrects the failure, and a later drop or error is reported. After an
  // acceptance from the submit's return, only the row's uuid is still to come.
  if (previous && (result.state === 'accepted' ? !result.uuid : previous.state !== 'failed')) {
    if (result.state === 'failed') pendingSends.delete(id)
    return
  }
  // The first acceptance names the turn, a timeout's correction too: the
  // daemon holds the next Send until that turn completes.
  if (result.state === 'accepted' && previous?.state !== 'accepted' && pending.to === server) acceptedThisTurn = id
  // A timeout, or an acceptance from the submit's return, still awaits its row's uuid.
  const awaitsRow = awaitingPrompt.has(id) && (result.state === 'accepted' ? !result.uuid : result.reason === 'timeout')
  if (!awaitsRow) pendingSends.delete(id)
  const stored = { result, to: pending.to, acknowledged: false }
  sendResults.set(id, stored)
  postSendResult($, id, stored)
}

async function submitSend($: EngineInterface, { id, text, session }: Line) {
  if (!server || !id || !session || !text?.trim()) return
  const stored = sendResults.get(id)
  if (stored) return postSendResult($, id, stored)
  if (pendingSends.has(id)) return
  const pending: PendingSend = { session, to: server }
  pendingSends.set(id, pending)
  try {
    void $.clock.sleep(SEND_TIMEOUT_MS).then(() => settleSend($, id, { state: 'failed', reason: 'timeout' }))
    if (endedSessions.has(session) || session !== await $.session.id()) {
      return settleSend($, id, { state: 'failed', reason: 'stale-session' })
    }
    if (!pendingSends.has(id)) return // Timed out or ended during the lookup.
    awaitingPrompt.set(id, text)
    const result = await $.prompt.submit({ text, asUser: true })
    if ('drop' in result) awaitingPrompt.delete(id)
    settleSend($, id, 'drop' in result ? { state: 'failed', reason: 'dropped' } : { state: 'accepted' })
  } catch {
    awaitingPrompt.delete(id)
    settleSend($, id, { state: 'failed', reason: 'error' })
  }
}

// This terminal's bridge to the user's one daemon (server/bridge.mjs). It
// attaches, prints the window's address and this attachment's own credential,
// then prints each Claude call the daemon asks of this terminal. Started once,
// by a bare /sidechat; resolves with its attached or failed line, or undefined.
type BridgeLine = Line & { role?: string; pid?: number; generation?: string; message?: string }
let bridge: Promise<BridgeLine | undefined> | undefined

function startBridge($: EngineInterface): Promise<BridgeLine | undefined> {
  if (bridge) return bridge
  bridge = new Promise(resolve => {
    void $.clock.sleep(READY_TIMEOUT_MS).then(() => resolve(undefined))
    void (async () => {
      const [session, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
      const child = $.process.spawn({ argv: ['node', `${$.plugin.root}/server/bridge.mjs`, '--session', session, '--cwd', cwd] })
      let buffer = ''
      try {
        // The loop lives as long as the bridge: leaving it kills node and ends the attachment.
        for await (const piece of child) {
          if (!('stream' in piece) || piece.stream !== 'stdout') continue
          buffer += piece.text
          let nl: number
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl)
            buffer = buffer.slice(nl + 1)
            let m: BridgeLine
            try { m = JSON.parse(line) } catch { continue }
            if (m.type === 'attached' && m.url && m.token) server = lastServer = { url: m.url, token: m.token }
            if (m.type === 'attached' || m.type === 'failed') resolve(m)
            if (m.type === 'daemon-lost') observed.push('the daemon went away')
            if (m.type === 'reconnected') {
              replayMissed($)
              if (pendingCompletion && server) void postTurn($, pendingCompletion, server)
              for (const [id, stored] of sendResults) {
                if (!stored.acknowledged && stored.to === server) postSendResult($, id, stored)
              }
            }
            if (m.type === 'send') void submitSend($, m)
            if (m.type === 'fork' || m.type === 'haiku') void runClaude($, m)
          }
        }
      } catch (err) {
        $.ui.log(`sidechat: bridge stream failed: ${err}`, { to: 'debug' })
      } finally {
        pendingCompletion = undefined
        server = undefined
        bridge = undefined
        isMirrorLoaded = false
        resolve(undefined)
      }
    })()
  })
  return bridge
}

// The gated daemon probe (#48; run in real terminals by #49). With
// SIDECHAT_DAEMON_PROBE=1 a bare /sidechat attaches this terminal through the
// bridge without opening the window, and shows what a person checks by hand:
// which daemon, and the session id and cwd the mod reads now and read at each
// start and end. It makes no model call and posts nothing.
const observed: string[] = []
const isProbing = async ($: EngineInterface) => (await $.env.get('SIDECHAT_DAEMON_PROBE')) === '1'

async function observe($: EngineInterface, what: string) {
  if (!(await isProbing($))) return
  const [id, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
  observed.push(`${what}; read ${id}, cwd ${cwd}`)
}

async function probeDaemon($: EngineInterface) {
  const m = await startBridge($)
  if (!m) return shown('sidechat probe: the bridge did not attach (is `node` on PATH?).')
  if (m.type === 'failed') return shown(`sidechat probe: ${m.message}`)
  const [id, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
  return shown([
    `sidechat probe: ${m.role} daemon ${m.pid} (generation ${m.generation}).`,
    `now: session ${id}, cwd ${cwd}`,
    ...observed.map(o => `- ${o}`),
  ].join('\n'))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'sidechat', description: 'Open the side window for this session', argumentHint: '[new]' })
    await observe($, 'session.start')
    return started
  })

  on('session.append', async ($, e, next) => {
    // A slow append can finish after /clear and a new Send with the same text.
    const isSendPrompt = e.agentId === undefined && e.door === 'prompt' && e.origin.kind === 'plugin'
      && 'name' in e.origin && e.origin.name === $.plugin.name
    const candidates = isSendPrompt ? [...awaitingPrompt] : []
    const stored = await next(e)
    if (e.agentId === undefined && stored.deny === undefined) {
      let sendId: string | undefined
      if (candidates.length) {
        const text = textOf(stored.message.content)
        for (const [id, submittedText] of candidates) {
          if (submittedText !== text || awaitingPrompt.get(id) !== text) continue
          sendId = id
          awaitingPrompt.delete(id)
          settleSend($, id, { state: 'accepted', uuid: stored.uuid })
          break
        }
      }
      record($, stored.uuid, toBlocks(e.door, stored.message, stored.uuid, sendId))
    }
    return stored
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await reportTurn($, e.turnId, 'started')
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      const sendId = acceptedThisTurn
      acceptedThisTurn = undefined
      await reportTurn($, e.turnId, 'completed', sendId)
      await pushTranscript($).catch(err => $.ui.log(`sidechat: transcript push failed: ${err}`, { to: 'debug' }))
    }
    return done
  })

  on('command.run', { command: 'sidechat' }, async ($, e) => {
    const args = e.args.trim()
    if (args === 'new') {
      await post($, '/reset', {})
      return shown(server ? 'sidechat: new side chat.' : 'sidechat: no window yet; run /sidechat.')
    }
    // Only a bare /sidechat joins this terminal to the window.
    if (args) return shown('sidechat: run /sidechat to open the window for this session, or /sidechat new for a new side chat.')
    if (await isProbing($)) return probeDaemon($)
    const ready = await startBridge($)
    if (ready?.type === 'failed') return shown(ready.message ?? 'sidechat: could not reach its background process; run /sidechat again.')
    if (!server) return shown('sidechat: the server did not start (is `node` on PATH?).')
    await pushTranscript($)
    await sendOpening($)
    // The server owns the launch (its platform adapter picks the command per OS),
    // launches nothing while a window is connected, and takes launches in turn.
    const res = await post($, '/open', {})
    let opened: Opened | undefined
    try { opened = JSON.parse(res?.text ?? '') } catch {}
    // The daemon selects this session's tab; the answer names it, and focus stays where it is.
    const where = opened?.selected ? `${opened.selected.space} · ${opened.selected.label}` : 'this session'
    if (opened?.state === 'already-open') return shown(`sidechat: selected ${where} in the open window: ${opened.url}`)
    if (opened?.state === 'app') return shown(`sidechat: opened the window on ${where}.`)
    if (opened?.state === 'browser') return shown(`sidechat: opened the window in your default browser on ${where}.`)
    if (opened?.state === 'failed') {
      const manual = await post($, '/launch-code', {})
      if (manual?.ok && manual.text) {
        return shown(`sidechat: could not open a browser; open ${manual.text} yourself.`)
      }
    }
    return shown('sidechat: could not open a browser; run /sidechat to try again.')
  })

  on('session.end', async ($, e, next) => {
    pendingCompletion = undefined
    acceptedThisTurn = undefined
    if (e.reason === 'clear' || e.reason === 'resume') {
      endedSessions.add(e.sessionId)
      for (const [id, pending] of pendingSends) {
        if (pending.session === e.sessionId) settleSend($, id, { state: 'failed', reason: 'session-ended' })
      }
    }
    awaitingPrompt.clear()
    await observe($, `session.end ${e.reason}: ending ${e.sessionId}`)
    // Any end but a /clear or an in-place resume ends this terminal's attachment at once.
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      await post($, '/end', {}, server ?? lastServer).catch(() => undefined)
      return next(e)
    }
    // The process goes on under a new session id: the attachment stays, and the
    // daemon holds its work until an observation names the new session. After
    // the mirror pushes already queued, it hears which session ended, then the
    // id and directory read once the engine's end step is done. Whether that
    // read is already the new session is up to the engine: if not, the daemon
    // ignores it and waits for the next push (a turn, or /sidechat).
    const boundary = { session: e.sessionId, reason: e.reason }
    mirrorQueue = mirrorQueue.then(() => post($, '/boundary', boundary)).then(() => undefined)
      .catch(err => $.ui.log(`sidechat: boundary push failed: ${err}`, { to: 'debug' }))
    const ended = await next(e)
    await observe($, `after session.end ${e.reason}`)
    const asked = Promise.all([$.session.id(), $.session.cwd()])
    mirrorQueue = mirrorQueue.then(async () => {
      const [session, cwd] = await asked
      await post($, '/session', { session, cwd })
    }).catch(err => $.ui.log(`sidechat: session push failed: ${err}`, { to: 'debug' }))
    return ended
  })
}
