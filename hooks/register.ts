import type { ApiContentBlock, EngineInterface, Register, SessionAppendDoor, SessionAppendMessage, SessionMessage } from 'claude-code'

// The mod starts a local node server (server/server.mjs) the first time /sidechat
// runs, feeds it the session after each main turn, and runs the Claude-side
// model calls it asks for. Every command answer is display-only, so nothing
// here reaches the main session's requests.
//
// It also keeps the mirror's buffer: the main conversation's append events
// from session start, filtered to what the mirror shows, whether or not a
// server runs. Each block carries the row's uuid (stable: the transcript file
// and $.session.messages use the same one) and its index in the row.

const TOOL_TEXT_CAP = 3000
const READY_TIMEOUT_MS = 10_000

type Msg = { role: 'user' | 'assistant'; text: string; isPrompt: boolean; tools: string[] }
type Server = { url: string; token: string }
// The wire type of POST /mirror's blocks (server/server.mjs reads the same).
type Block =
  | { kind: 'prompt' | 'reply'; uuid: string; index: number; text: string }
  | { kind: 'tool'; uuid: string; index: number; toolUseId: string; tool: string; input: string }
  | { kind: 'ask'; uuid: string; index: number; toolUseId: string; input: unknown }
  | { kind: 'tool-result'; uuid: string; index: number; toolUseId: string; text: string; isError: boolean }
// Earlier turns read from the session message list: untranslated, read-only, no keys.
type HistoryBlock = { kind: 'prompt' | 'reply' | 'tool'; text: string }
type Opened = { state: 'already-open' | 'app' | 'browser' | 'failed'; url: string }
type Line = { type?: string; url?: string; token?: string; id?: string; prompt?: string; system?: string }

const clip = (s: string) =>
  s.length > TOOL_TEXT_CAP ? `${s.slice(0, TOOL_TEXT_CAP)}\n…[cut ${s.length - TOOL_TEXT_CAP} chars]` : s

const shown = (text: string) => ({ text, isTextDisplayOnly: true as const })

let server: Server | undefined
let starting: Promise<Server | undefined> | undefined

// The mirror buffer, for the session `bufferSession`; `seen` holds every main
// row's uuid since the mod loaded, kept or not, to find where the buffer begins.
let buffer: Block[] = []
let seen = new Set<string>()
let bufferSession: string | undefined
// Appends are recorded and sent in order, off the main session's hot path.
let mirrorQueue: Promise<void> = Promise.resolve()
// Live pushes wait for the opening load, so no block reaches the server ahead of earlier ones.
let isMirrorLoaded = false

async function post($: EngineInterface, path: string, body: unknown) {
  if (!server) return
  return $.http.fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sidechat-token': server.token },
    body: JSON.stringify(body),
  })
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
function toBlocks(door: SessionAppendDoor, message: SessionAppendMessage, uuid: string): Block[] {
  if (door === 'prompt') {
    const text = textOf(message.content)
    return message.isMeta || !text.trim() ? [] : [{ kind: 'prompt', uuid, index: 0, text }]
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
    buffer.push(...blocks)
    if (isMirrorLoaded) await post($, '/mirror', { session, cwd, blocks })
  }).catch(err => $.ui.log(`sidechat: mirror push failed: ${err}`, { to: 'debug' }))
}

// Turns this buffer misses (the mod loaded after they happened, or they came
// from a resume) read from the session message list, as plain history.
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
    await post($, '/mirror', { session, cwd, blocks: buffer, history: await earlierTurns($), isOpening: true })
    isMirrorLoaded = true
  }).catch(err => $.ui.log(`sidechat: mirror load failed: ${err}`, { to: 'debug' }))
  return mirrorQueue
}

// One Claude call the server asked for; its answer (or failure) always goes back.
async function runClaude($: EngineInterface, m: Line) {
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

// Starts the server once; resolves when it prints its address, or undefined.
function startServer($: EngineInterface, cwd: string): Promise<Server | undefined> {
  if (server) return Promise.resolve(server)
  if (starting) return starting
  starting = new Promise(resolve => {
    void $.clock.sleep(READY_TIMEOUT_MS).then(() => resolve(undefined))
    void (async () => {
      const child = $.process.spawn({
        argv: ['node', `${$.plugin.root}/server/server.mjs`, '--session', await $.session.id(), '--cwd', cwd],
      })
      let buffer = ''
      try {
        // The loop lives as long as the module: leaving it kills node.
        for await (const piece of child) {
          if (!('stream' in piece) || piece.stream !== 'stdout') continue
          buffer += piece.text
          let nl: number
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl)
            buffer = buffer.slice(nl + 1)
            let m: Line
            try { m = JSON.parse(line) } catch { continue }
            if (m.type === 'ready' && m.url && m.token) {
              server = { url: m.url, token: m.token }
              resolve(server)
            }
            if ((m.type === 'fork' || m.type === 'haiku') && m.id) void runClaude($, m)
          }
        }
      } catch (err) {
        $.ui.log(`sidechat: server stream failed: ${err}`, { to: 'debug' })
      } finally {
        server = undefined
        starting = undefined
        isMirrorLoaded = false
        resolve(undefined)
      }
    })()
  })
  return starting
}

// The gated daemon probe (#48; run in real terminals by #49). With
// SIDECHAT_DAEMON_PROBE=1 a bare /sidechat attaches this terminal to the shared
// daemon through the production bridge (server/bridge.mjs) instead of opening
// the v1 window, and shows what a person checks by hand: which daemon, and the
// session id and cwd the mod reads now and read at each start and end. It
// makes no model call and posts nothing.
type BridgeLine = { type?: string; role?: string; pid?: number; generation?: string; message?: string }
let bridge: Promise<BridgeLine | undefined> | undefined
const observed: string[] = []
const isProbing = async ($: EngineInterface) => (await $.env.get('SIDECHAT_DAEMON_PROBE')) === '1'

async function observe($: EngineInterface, what: string) {
  if (!(await isProbing($))) return
  const [id, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
  observed.push(`${what}; read ${id}, cwd ${cwd}`)
}

// Starts the bridge once; resolves with its attached or failed line, or undefined.
function startBridge($: EngineInterface): Promise<BridgeLine | undefined> {
  if (bridge) return bridge
  bridge = new Promise(resolve => {
    void $.clock.sleep(READY_TIMEOUT_MS).then(() => resolve(undefined))
    void (async () => {
      const child = $.process.spawn({ argv: ['node', `${$.plugin.root}/server/bridge.mjs`] })
      let buffer = ''
      try {
        // The loop lives as long as the bridge: leaving it ends the attachment.
        for await (const piece of child) {
          if (!('stream' in piece) || piece.stream !== 'stdout') continue
          buffer += piece.text
          let nl: number
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl)
            buffer = buffer.slice(nl + 1)
            let m: BridgeLine
            try { m = JSON.parse(line) } catch { continue }
            if (m.type === 'attached' || m.type === 'failed') resolve(m)
            if (m.type === 'daemon-lost') observed.push('the daemon went away')
          }
        }
      } catch (err) {
        $.ui.log(`sidechat: bridge stream failed: ${err}`, { to: 'debug' })
      } finally {
        bridge = undefined
        resolve(undefined)
      }
    })()
  })
  return bridge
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
    const stored = await next(e)
    if (e.agentId === undefined && stored.deny === undefined) record($, stored.uuid, toBlocks(e.door, stored.message, stored.uuid))
    return stored
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await pushTranscript($).catch(err => $.ui.log(`sidechat: transcript push failed: ${err}`, { to: 'debug' }))
    }
    return done
  })

  on('command.run', { command: 'sidechat' }, async ($, e) => {
    if (e.args.trim() === 'new') {
      await post($, '/reset', {})
      return shown(server ? 'sidechat: new side chat.' : 'sidechat: no window yet; run /sidechat.')
    }
    if (await isProbing($)) return probeDaemon($)
    const ready = await startServer($, await $.session.cwd())
    if (!ready) return shown('sidechat: the server did not start (is `node` on PATH?).')
    await pushTranscript($)
    await sendOpening($)
    // The server owns the launch (its platform adapter picks the command per OS),
    // and launches nothing while a window is connected.
    const res = await post($, '/open', {})
    let opened: Opened | undefined
    try { opened = JSON.parse(res?.text ?? '') } catch {}
    if (opened?.state === 'already-open') return shown(`sidechat window is already open: ${opened.url}`)
    if (opened?.state === 'app') return shown('sidechat: opened the window.')
    if (opened?.state === 'browser') return shown('sidechat: opened the window in your default browser.')
    if (opened?.state === 'failed') {
      const manual = await post($, '/launch-code', {})
      if (manual?.ok && manual.text) {
        return shown(`sidechat: could not open a browser; open ${manual.text} yourself.`)
      }
    }
    return shown('sidechat: could not open a browser; run /sidechat to try again.')
  })

  on('session.end', async ($, e, next) => {
    await observe($, `session.end ${e.reason}: ending ${e.sessionId}`)
    // A /clear or an in-place resume goes on under a new session id: the
    // server stays, and learns the new id with the next mirror push.
    if (e.reason !== 'clear' && e.reason !== 'resume') await post($, '/shutdown', {}).catch(() => undefined)
    return next(e)
  })
}
