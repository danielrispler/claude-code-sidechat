// PROTOTYPE — throwaway probe for the Sidechat "Send" feature. Not shipped.
// Logs every $.prompt.submit / $.prompt.fill return value and the events
// around it (prompt.submit, session.append, turn.start, turn.complete,
// session.end) to PROTOTYPE-send-poc.log in the plugin's parent folder.
//
// /poc <action> [args]   (immediate: runs mid-turn too)
//   submit <text>              asUser submit now
//   framed <text>              submit without asUser
//   two <a> | <b>              two asUser submits back to back
//   later <ms> <text>          asUser submit after <ms>
//   fill <text>                $.prompt.fill replace now
//   filllater <ms> <text>      fill after <ms>
//   onend <text>               submit from the session.end hook
//   abortlater <ms>            $.turn.abort the running main turn after <ms>
// Headless trigger: a prompt of exactly "POC-HEADLESS <text>" makes the
// prompt.submit hook fire a plugin submit + fill while the -p turn starts.
import type { EngineInterface, Register } from 'claude-code'

let LOG = ''
let lines: string[] = []
let onEndText: string | undefined
let runningTurn: string | undefined
let seq = 0
let writing: Promise<void> = Promise.resolve()

const t0 = Date.now()
async function log($: EngineInterface, ...parts: unknown[]) {
  const line = `${new Date().toISOString()} +${Date.now() - t0}ms ${parts
    .map(p => (typeof p === 'string' ? p : JSON.stringify(p)))
    .join(' ')}`
  lines.push(line)
  if (!LOG) LOG = `${$.plugin.root}/../PROTOTYPE-send-poc.log`
  // Serialized: concurrent read-modify-write lost lines in the first run.
  writing = writing.then(async () => {
    try {
      let prev = ''
      try { prev = await $.fs.read(LOG) } catch {}
      await $.fs.write(LOG, prev + line + '\n')
    } catch (err) {
      $.ui.log(`poc log failed ${String(err)}`)
    }
  })
  return writing
}

const textOf = (content: unknown) =>
  Array.isArray(content)
    ? content.map((b: any) => (b?.type === 'text' ? b.text : `[${b?.type}]`)).join(' | ').slice(0, 200)
    : String(content).slice(0, 200)

async function submit($: EngineInterface, text: string, asUser: boolean) {
  const id = ++seq
  await log($, `SUBMIT#${id} call`, { text, asUser, runningTurn })
  try {
    const r = await $.prompt.submit(asUser ? { text, asUser: true } : { text })
    await log($, `SUBMIT#${id} resolved`, r)
  } catch (err) {
    await log($, `SUBMIT#${id} rejected`, String(err), (err as any)?.stack?.slice(0, 300))
  }
}

async function fill($: EngineInterface, text: string) {
  try {
    const r = await $.prompt.fill({ text, mode: 'replace' })
    await log($, 'FILL resolved', r)
  } catch (err) {
    await log($, 'FILL rejected', String(err))
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'poc', description: 'PROTOTYPE send probe', argumentHint: '<action> [args]', immediate: true })
    await log($, 'session.start', { session: await $.session.id(), e })
    return r
  })

  on('command.run', { command: 'poc' }, async ($, e) => {
    const [action, ...rest] = e.args.trim().split(' ')
    const arg = rest.join(' ')
    await log($, 'command /poc', { action, arg, origin: e.origin })
    if (action === 'submit') void submit($, arg, true)
    else if (action === 'framed') void submit($, arg, false)
    else if (action === 'two') {
      const [a, b] = arg.split('|').map(s => s.trim())
      void submit($, a ?? "", true)
      void submit($, b ?? "", true)
    } else if (action === 'later' || action === 'filllater' || action === 'abortlater') {
      const [ms, ...t] = rest
      $.clock.after(Number(ms), () => {
        if (action === 'later') void submit($, t.join(' '), true)
        else if (action === 'filllater') void fill($, t.join(' '))
        else if (runningTurn) {
          $.turn.abort({ turnId: runningTurn }).then(
            () => log($, 'ABORT resolved', runningTurn),
            err => log($, 'ABORT rejected', String(err)),
          )
        }
      })
    } else if (action === 'fill') void fill($, arg)
    else if (action === 'onend') onEndText = arg
    return { text: `poc ${action} scheduled`, isTextDisplayOnly: true }
  })

  on('prompt.submit', async ($, e, next) => {
    await log($, 'prompt.submit hook IN', { text: e.text.slice(0, 120), origin: e.origin, turnId: e.turnId, wait: e.wait, isMeta: e.isMeta, command: e.command })
    if (e.origin.kind !== 'plugin' && e.text.startsWith('POC-HEADLESS ')) {
      // A submit inside this hook is rejected (it would wait on the turn the
      // hook holds), so fire it a moment later, mid-turn.
      const t = e.text.slice('POC-HEADLESS '.length)
      void fill($, 'headless fill test')
      $.clock.after(300, () => void submit($, t, true))
    }
    const r = await next(e)
    await log($, 'prompt.submit hook OUT (next resolved)', r)
    return r
  })

  on('session.append', async ($, e, next) => {
    if (!e.agentId) {
      await log($, 'session.append', {
        door: e.door,
        origin: e.origin,
        uuid: e.uuid,
        type: e.message.type,
        name: e.message.name,
        role: e.message.role,
        isMeta: e.message.isMeta,
        text: e.door === 'attachment' || e.door === 'hook-context' ? '(omitted)' : textOf(e.message.content),
      })
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      runningTurn = e.turnId
      await log($, 'turn.start', { turnId: e.turnId, text: e.text.slice(0, 120) })
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!(e as any).agentId) {
      await log($, 'turn.complete', { turnId: (e as any).turnId, keys: Object.keys(e) })
      runningTurn = undefined
    }
    return r
  })

  on('session.end', async ($, e, next) => {
    await log($, 'session.end', e)
    if (onEndText) await submit($, onEndText, true)
    return next(e)
  })
}
