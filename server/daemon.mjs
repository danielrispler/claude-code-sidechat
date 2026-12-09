// The user's one Sidechat daemon (SPEC #19), started detached by a bridge
// (server/bridge.mjs) as an election candidate. It wins by binding the control
// endpoint under the startup lock, and loses (exit 0) when a live owner proves
// itself there. Once elected it starts the window's HTTP server (app.mjs).
// Each bridge holds one attachment's lease (lease.mjs) over its control
// connection, renewed by a heartbeat; the `attached` reply gives it the
// window's address and the attachment's own credential. A broken connection or
// missed heartbeats leave the attachment Reconnecting for a grace, in which the
// same bridge may resume it over a new connection by proving its credential.
// An attachment ends once: on the terminal's confirmed end, at once, or when
// its grace runs out. Once the last attachment ends the daemon stops
// accepting, kills every helper tree it owns and exits.

import { randomBytes } from 'node:crypto'
import { appendFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import { bootstrapSecret, handshake, HANDSHAKE_MS, hmac, paths, PROTOCOL, readLines, sameProof, sendLine, withStartupLock } from './discovery.mjs'
import { killTree, runtimeDir, spawnHelper, terminalEnv } from './platform.mjs'
import { startApp } from './app.mjs'
import { createLeases, graceMs, heartbeatMs } from './lease.mjs'

const UNCLAIMED_MS = 10_000 // a candidate its starter never attached to goes away

let p
// Lines name events and counts only, never a credential.
const log = line => { try { appendFileSync(p.log, `${new Date().toISOString()} ${process.pid} ${line}\n`, { mode: 0o600 }) } catch {} }
const generation = randomBytes(8).toString('hex') // tells daemons apart across restarts; not a secret
const attachments = new Map() // tab -> { token, socket? }: its credential and current control connection
const leases = createLeases({
  heartbeatMs,
  graceMs,
  onChange: (tab, state) => {
    log(`lease ${state}`)
    if (state === 'expired') void end(tab, 'expired')
    else app.setLive(tab, state === 'live')
  },
})
const helpers = new Set()
let app
let appStarted
const appReady = new Promise(resolve => { appStarted = resolve })
let state = 'serving'
let unclaimed

let secret
try {
  p = paths(process.env.SIDECHAT_RUNTIME ?? runtimeDir())
  secret = bootstrapSecret(p)
} catch (err) {
  log(`refused to start: ${err.message}`)
  process.exit(1)
}

const server = net.createServer(socket => {
  const nonce = randomBytes(16).toString('hex')
  let peerNonce
  let step = 'hello'
  socket.on('error', () => {})
  socket.setTimeout(HANDSHAKE_MS, () => { if (step !== 'attached') socket.destroy() })
  let onHeld // once attached: the lease's own line handler
  readLines(socket, async m => {
    if (step === 'attached') return onHeld?.(m)
    if (step === 'hello') {
      if (m?.type !== 'hello' || typeof m.nonce !== 'string' || m.nonce.length > 64) return socket.destroy()
      const now = state
      sendLine(socket, { type: 'hello', protocol: PROTOCOL, state: now, nonce, proof: hmac(secret, 'daemon', PROTOCOL, now, m.nonce, nonce) })
      if (now !== 'serving' || m.protocol !== PROTOCOL) return socket.end()
      peerNonce = m.nonce
      step = 'attach'
      return
    }
    if (step !== 'attach') return
    if (m?.type !== 'attach' || !sameProof(m.proof, hmac(secret, 'client', nonce, peerNonce))) {
      log('refused a peer without the owner proof')
      return socket.destroy()
    }
    if (m.resume !== undefined) {
      step = 'attached'
      await appReady
      return resume(socket, Object(m.resume), nonce, peerNonce, held => { onHeld = held })
    }
    const session = typeof m.session === 'string' && m.session.length <= 200 ? m.session : 'dev'
    const cwd = typeof m.cwd === 'string' && m.cwd.length <= 4096 ? m.cwd : p.runtime
    // Only the variables its helpers take from the terminal (PATH, CLAUDE_CONFIG_DIR).
    const env = terminalEnv({ env: Object(m.env) })
    step = 'attached'
    await appReady
    // Raced the last detach: the bridge retries discovery against a new generation.
    if (state !== 'serving' || socket.destroyed) return socket.destroy()
    socket.setTimeout(0)
    let tab, token
    try { ({ tab, token } = app.attach({ session, cwd, env })) } catch (err) {
      // Still unclaimed: with nobody else attached, the timer still ends it.
      log(`attach failed: ${err.code ?? err.message}`)
      return socket.destroy()
    }
    clearTimeout(unclaimed)
    attachments.set(tab, { token, socket })
    onHeld = hold(socket, tab, leases.open(tab))
    sendLine(socket, attached(tab, { token }))
    log(`attached, ${attachments.size} now`)
  })
})

// The reply that holds a connection to `tab`: where the window is, and which daemon.
const attached = (tab, more) => ({ type: 'attached', ...more, pid: process.pid, generation, url: app.url, tab })

// The same attachment, back over a new connection: it proves its credential
// (`proof`, over both nonces) for a tab of this generation. The connection it
// had, if any, is dropped and heard no more. Anything else is told `gone`.
function resume(socket, { tab, generation: of, proof } = {}, nonce, peerNonce, setHeld) {
  const attachment = typeof tab === 'string' ? attachments.get(tab) : undefined
  if (state !== 'serving' || socket.destroyed) return socket.destroy()
  if (!attachment || of !== generation || !sameProof(proof, hmac(attachment.token, 'resume', nonce, peerNonce))) {
    log('refused a resume')
    sendLine(socket, { type: 'gone' })
    return socket.end()
  }
  socket.setTimeout(0)
  const old = attachment.socket
  attachment.socket = socket
  // A replacement can arrive while its old connection still looks live.
  app.setLive(tab, true, { resumed: true })
  setHeld(hold(socket, tab, leases.resume(tab)))
  old?.destroy()
  sendLine(socket, attached(tab, { resumed: true }))
  log('resumed')
}

// The lease's current connection: its heartbeats renew the lease, its `end`
// is the terminal's confirmed end, and its close leaves the attachment
// Reconnecting. A replaced connection (an older `connection` number) is heard
// no more. Returns the handler for its lines.
function hold(socket, tab, connection) {
  socket.on('close', () => {
    if (attachments.get(tab)?.socket === socket) attachments.get(tab).socket = undefined
    leases.broke(tab, connection)
  })
  return m => {
    if (!leases.isCurrent(tab, connection)) return
    if (m?.type === 'heartbeat') leases.heard(tab, connection)
    else if (m?.type === 'end') void end(tab, 'terminal ended')
  }
}

// Ends one attachment, once: its connection is told (`ended`) or dropped, its
// credential revoked and its work cancelled. The last one ending stops the daemon.
async function end(tab, why) {
  const attachment = attachments.get(tab)
  if (!attachment) return
  attachments.delete(tab)
  leases.end(tab)
  if (attachment.socket) {
    sendLine(attachment.socket, { type: 'ended' })
    attachment.socket.end()
  }
  log(`ended (${why}), ${attachments.size} left`)
  await app.detach(tab)
  if (!attachments.size) void shutdown('the last attachment ended')
}

const listen = () => new Promise((resolve, reject) => {
  const onError = err => {
    server.off('listening', onListening)
    if (err.code === 'EADDRINUSE') resolve(false)
    else reject(err)
  }
  const onListening = () => {
    server.off('error', onError)
    resolve(true)
  }
  server.once('error', onError)
  server.once('listening', onListening)
  server.listen(p.endpoint.path)
})

// 'won', 'lost' (a live owner proved itself, or is shutting down) or why not.
const elect = () => withStartupLock(p, async () => {
  if (await listen()) return 'won'
  try {
    await handshake(p.endpoint, secret, { attach: false })
    return 'lost'
  } catch (err) {
    if (err.code === 'draining') return 'lost'
    // Only a socket file nothing answers on is stale; a live one is never removed.
    if (err.code !== 'absent' || !p.endpoint.isFile) return err.code
    rmSync(p.endpoint.path, { force: true })
    log('removed a stale endpoint')
    return (await listen()) ? 'won' : 'lost'
  }
})

async function shutdown(why) {
  if (state !== 'serving') return
  state = 'draining'
  log(`shutting down: ${why}`)
  clearTimeout(unclaimed)
  server.close() // stops accepting and removes the socket file
  for (const { socket } of attachments.values()) socket?.destroy()
  await Promise.all([...helpers].map(killTree))
  await app?.close()
  process.exit(0)
}

// Starts a helper the daemon owns, killed (tree and all) when it exits.
function startHelper(command, args, options) {
  const child = spawnHelper(command, args, options)
  helpers.add(child)
  child.on('error', err => log(`helper failed: ${err.code ?? err}`))
  child.on('exit', () => void killTree(child).finally(() => helpers.delete(child)))
  return child
}

const outcome = await elect().catch(err => `failed: ${err.code ?? err.message}`)
if (outcome !== 'won') {
  log(`not elected: ${outcome}`)
  process.exit(outcome === 'lost' ? 0 : 1)
}
log(`elected, generation ${generation}`)
// Elected first, then HTTP: only the owner ever serves a window.
try {
  app = await startApp({
    startHelper,
    // A terminal that ended its session, or a live tab the window dismissed:
    // no grace, and its bridge goes.
    onEnd: (tab, why) => void end(tab, why),
  })
} catch (err) {
  log(`the window server did not start: ${err.code ?? err.message}`)
  await shutdown('no window server')
}
appStarted()
setInterval(() => leases.tick(), heartbeatMs).unref()
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => void shutdown(sig))
unclaimed = setTimeout(() => void shutdown('nobody attached'), UNCLAIMED_MS)
// Tests stand a stub in for the helpers the daemon will own.
if (process.env.SIDECHAT_STUB_HELPER) startHelper(process.execPath, [process.env.SIDECHAT_STUB_HELPER], { stdio: 'ignore' })
