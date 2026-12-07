// A terminal's bridge to the shared daemon (SPEC #19: Daemon-to-mod channel).
// The mod spawns it and reads its stdout. It attaches to the user's daemon,
// starting a detached candidate when none answers, and holds the attachment
// until its parent goes: a write to the closed stdout pipe fails, and it exits.
// Prints { type: 'attached', role: 'started'|'joined', pid, generation },
// or { type: 'failed', reason, message } with what the developer can do.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discover, paths } from './discovery.mjs'
import { runtimeDir, startDetached } from './platform.mjs'

const PING_MS = 2000
const DAEMON = process.env.SIDECHAT_DAEMON ?? join(dirname(fileURLToPath(import.meta.url)), 'daemon.mjs')
const say = (m, then) => process.stdout.write(`${JSON.stringify(m)}\n`, then)

process.stdout.on('error', () => process.exit(0))
setInterval(() => say({ type: 'ping' }), PING_MS)

try {
  const p = paths(process.env.SIDECHAT_RUNTIME ?? runtimeDir())
  const { socket, welcome, candidate } = await discover(p, {
    // Run from the private folder, so the daemon holds no project directory open.
    startCandidate: () => startDetached(process.execPath, [DAEMON], { cwd: p.runtime }),
  })
  say({
    type: 'attached',
    role: welcome.pid === candidate?.pid ? 'started' : 'joined',
    pid: welcome.pid,
    generation: welcome.generation,
    ...(candidate && { candidate: candidate.pid }),
  })
  socket.on('close', () => say({ type: 'daemon-lost' }, () => process.exit(0)))
} catch (err) {
  // Exits once the line is written: a pipe write may still be pending (Windows).
  say({ type: 'failed', reason: err.code ?? 'error', message: err.message }, () => process.exit(1))
}
