// A terminal's bridge to the shared daemon (SPEC #19: Daemon-to-mod channel).
// The mod spawns it with `--session <id> --cwd <folder>` and reads its stdout;
// it inherits the terminal's environment.
// It attaches to the user's daemon, starting a detached candidate when none
// answers, and holds the attachment until its parent goes (a write to the
// closed stdout pipe fails) or it is sent SIGTERM or SIGHUP: then it tells the
// daemon the terminal ended and exits. It renews the attachment's lease with a heartbeat on the control
// connection, whatever else is going on, and when that connection breaks it
// takes the same attachment back while its grace lasts. Meanwhile it
// long-polls the window server for this attachment's commands (Claude calls)
// and prints each once.
//
// Prints { type: 'attached', role: 'started'|'joined', pid, generation, url,
// tab, token }, the token being this attachment's own credential for the
// mod's posts; then each command line, and { type: 'reconnecting' } and
// { type: 'reconnected' } around a break; then { type: 'ended' } when the
// attachment ended (the terminal's end, or its grace ran out), or
// { type: 'daemon-lost' }. A failed start prints { type: 'failed', reason,
// message } with what the developer can do.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bootstrapSecret, discover, handshake, paths, readLines, sendLine } from './discovery.mjs'
import { GRACE_MS, HEARTBEAT_MS } from './lease.mjs'
import { runtimeDir, startDetached, terminalEnv } from './platform.mjs'

const PING_MS = 2000
const RETRY_MS = 500
const DAEMON = process.env.SIDECHAT_DAEMON ?? join(dirname(fileURLToPath(import.meta.url)), 'daemon.mjs')
const arg = name => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
const say = (m, then) => process.stdout.write(`${JSON.stringify(m)}\n`, then)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const leave = type => say({ type }, () => process.exit(0))

let control // the control connection, while attached
// The terminal's confirmed end, so the daemon need not wait out a grace: the
// parent is gone, or ends this bridge (Claude Code's /exit sends SIGTERM
// before the mod's session end runs), or the terminal hangs up (its window closed).
const endAttachment = () => {
  if (!control || control.destroyed) process.exit(0)
  control.end(`${JSON.stringify({ type: 'end' })}\n`, () => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.stdout.on('error', endAttachment)
for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, endAttachment)
setInterval(() => say({ type: 'ping' }), PING_MS)
setInterval(() => { if (control && !control.destroyed) sendLine(control, { type: 'heartbeat' }) }, Number(process.env.SIDECHAT_HEARTBEAT_MS) || HEARTBEAT_MS)

// Each poll acknowledges the commands printed so far; a command sent again
// (its earlier answer lost) is never printed twice.
async function relay({ url, token }) {
  let after = 0
  for (;;) {
    try {
      const res = await fetch(`${url}/commands`, { method: 'POST', headers: { 'x-sidechat-token': token }, body: JSON.stringify({ after }) })
      if (!res.ok) { await res.body?.cancel(); await sleep(RETRY_MS); continue }
      for (const { seq, command } of (await res.json()).commands) {
        if (seq <= after) continue
        after = seq
        say(command)
      }
    } catch { await sleep(RETRY_MS) }
  }
}

// Holds the attachment over `socket`. A break the daemon did not announce
// (`ended`) starts taking it back.
function hold(socket, p, welcome) {
  control = socket
  let ended = false
  readLines(socket, m => { if (m?.type === 'ended') ended = true })
  socket.on('close', () => (ended ? leave('ended') : void reconnect(p, welcome)))
}

// Resumes the same attachment, proving its credential, until its grace is
// over. A daemon that no longer holds it, or is gone, ends this bridge.
async function reconnect(p, welcome) {
  control = undefined
  say({ type: 'reconnecting' })
  const { tab, token, generation } = welcome
  const end = Date.now() + (Number(process.env.SIDECHAT_GRACE_MS) || GRACE_MS)
  while (Date.now() < end) {
    try {
      const { socket } = await handshake(p.endpoint, bootstrapSecret(p), { resume: { tab, token, generation } })
      say({ type: 'reconnected' })
      return hold(socket, p, welcome)
    } catch (err) {
      if (err.code === 'gone') return leave('ended')
      if (err.code !== 'closed' && err.code !== 'timeout') return leave('daemon-lost')
    }
    await sleep(RETRY_MS)
  }
  leave('daemon-lost')
}

try {
  const p = paths(process.env.SIDECHAT_RUNTIME ?? runtimeDir())
  const { socket, welcome, candidate } = await discover(p, {
    // Run from the private folder, so the daemon holds no project directory open.
    startCandidate: () => startDetached(process.execPath, [DAEMON], { cwd: p.runtime }),
    // The attachment's helpers run with this terminal's PATH and Claude config folder.
    joining: { session: arg('session'), cwd: arg('cwd'), env: terminalEnv() },
  })
  say({
    type: 'attached',
    role: welcome.pid === candidate?.pid ? 'started' : 'joined',
    pid: welcome.pid,
    generation: welcome.generation,
    url: welcome.url,
    tab: welcome.tab,
    token: welcome.token,
    ...(candidate && { candidate: candidate.pid }),
  })
  hold(socket, p, welcome)
  void relay(welcome)
} catch (err) {
  // Exits once the line is written: a pipe write may still be pending (Windows).
  say({ type: 'failed', reason: err.code ?? 'error', message: err.message }, () => process.exit(1))
}
