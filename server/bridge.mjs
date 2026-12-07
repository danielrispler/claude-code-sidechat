// A terminal's bridge to the shared daemon (SPEC #19: Daemon-to-mod channel).
// The mod spawns it with `--session <id> --cwd <folder>` and reads its stdout.
// It attaches to the user's daemon, starting a detached candidate when none
// answers, and holds the attachment until its parent goes: a write to the
// closed stdout pipe fails, and it exits. Meanwhile it long-polls the window
// server for this attachment's commands (Claude calls) and prints each once.
//
// Prints { type: 'attached', role: 'started'|'joined', pid, generation, url,
// tab, token }, the token being this attachment's own credential for the
// mod's posts; then each command line; then { type: 'ended' } when the
// terminal ended its attachment, or { type: 'daemon-lost' }. A failed start
// prints { type: 'failed', reason, message } with what the developer can do.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discover, paths, readLines } from './discovery.mjs'
import { runtimeDir, startDetached } from './platform.mjs'

const PING_MS = 2000
const RETRY_MS = 500
const DAEMON = process.env.SIDECHAT_DAEMON ?? join(dirname(fileURLToPath(import.meta.url)), 'daemon.mjs')
const arg = name => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
const say = (m, then) => process.stdout.write(`${JSON.stringify(m)}\n`, then)
const sleep = ms => new Promise(r => setTimeout(r, ms))

process.stdout.on('error', () => process.exit(0))
setInterval(() => say({ type: 'ping' }), PING_MS)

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

try {
  const p = paths(process.env.SIDECHAT_RUNTIME ?? runtimeDir())
  const { socket, welcome, candidate } = await discover(p, {
    // Run from the private folder, so the daemon holds no project directory open.
    startCandidate: () => startDetached(process.execPath, [DAEMON], { cwd: p.runtime }),
    joining: { session: arg('session'), cwd: arg('cwd') },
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
  let ended = false
  readLines(socket, m => { if (m?.type === 'ended') ended = true })
  socket.on('close', () => say({ type: ended ? 'ended' : 'daemon-lost' }, () => process.exit(0)))
  void relay(welcome)
} catch (err) {
  // Exits once the line is written: a pipe write may still be pending (Windows).
  say({ type: 'failed', reason: err.code ?? 'error', message: err.message }, () => process.exit(1))
}
