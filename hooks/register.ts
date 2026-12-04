import type { EngineInterface, Register } from 'claude-code'

// The mod starts a local node server (server/server.mjs) the first time /he-ui
// runs, feeds it the session after each main turn, and runs the Claude-side
// model calls it asks for. Every command answer is display-only, so nothing
// here reaches the main session's requests.

const TOOL_TEXT_CAP = 3000
const READY_TIMEOUT_MS = 10_000

type Msg = { role: 'user' | 'assistant'; text: string; isPrompt: boolean; tools: string[] }
type Server = { url: string; token: string }
type Line = { type?: string; url?: string; token?: string; id?: string; prompt?: string; system?: string }

const clip = (s: string) =>
  s.length > TOOL_TEXT_CAP ? `${s.slice(0, TOOL_TEXT_CAP)}\n…[cut ${s.length - TOOL_TEXT_CAP} chars]` : s

const shown = (text: string) => ({ text, isTextDisplayOnly: true as const })

let server: Server | undefined
let starting: Promise<Server | undefined> | undefined

async function post($: EngineInterface, path: string, body: unknown) {
  if (!server) return
  await $.http.fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-he-token': server.token },
    body: JSON.stringify(body),
  })
}

async function pushTranscript($: EngineInterface, isTurnEnd: boolean) {
  if (!server) return
  const messages = await $.session.messages()
  if ('deny' in messages) return
  const out: Msg[] = messages.map(m => ({
    role: m.role,
    text: m.text,
    isPrompt: m.role === 'user' && m.text.trim() !== '' && !(m.toolResults?.length),
    tools: m.toolUses.map(
      t => `tool ${t.tool} ${clip(JSON.stringify(t.input))}${t.text ? `\nresult${t.isError ? ' (error)' : ''}: ${clip(t.text)}` : ''}`,
    ),
  }))
  await post($, '/transcript', { messages: out, isTurnEnd })
}

// One Claude call the server asked for; its answer (or failure) always goes back.
async function runClaude($: EngineInterface, m: Line) {
  try {
    const r = m.type === 'fork'
      ? await $.model.fork({ prompt: m.prompt ?? '' })
      : await $.model.complete({ model: 'haiku', prompt: m.prompt ?? '', system: m.system })
    await post($, '/model-result', r.isAnswered
      ? { id: m.id, ok: true, text: r.text, usage: r.usage }
      : { id: m.id, ok: false, error: r.reason })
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
        $.ui.log(`he-sidecar: server stream failed: ${err}`, { to: 'debug' })
      } finally {
        server = undefined
        starting = undefined
        resolve(undefined)
      }
    })()
  })
  return starting
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'he-ui', description: 'Open the Hebrew side window for this session' })
    await $.command.register({ name: 'he-new', description: 'Start a fresh Hebrew side chat' })
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await pushTranscript($, true).catch(err => $.ui.log(`he-sidecar: transcript push failed: ${err}`, { to: 'debug' }))
    }
    return done
  })

  on('command.run', { command: 'he-ui' }, async $ => {
    const ready = await startServer($, await $.session.cwd())
    if (!ready) return shown('he-sidecar: the server did not start (is `node` on PATH?).')
    await pushTranscript($, false)
    const url = `${ready.url}/?t=${ready.token}`
    const opened = await $.process.run(
      ['open', '-na', 'Google Chrome', '--args', `--app=${url}`, '--window-size=520,1000'],
    ).catch(() => undefined)
    if (opened?.exitCode === 0) return shown('he-sidecar: opened the Hebrew window.')
    await $.process.run(['open', url]).catch(() => undefined)
    return shown('he-sidecar: opened the Hebrew window in your default browser.')
  })

  on('command.run', { command: 'he-new' }, async $ => {
    await post($, '/reset', {})
    return shown(server ? 'he-sidecar: new side chat.' : 'he-sidecar: no window yet; run /he-ui.')
  })

  on('session.end', async ($, e, next) => {
    await post($, '/shutdown', {}).catch(() => undefined)
    return next(e)
  })
}
