// The user's one Sidechat daemon (SPEC #19), started detached by a bridge
// (server/bridge.mjs) as an election candidate. It wins by binding the control
// endpoint under the startup lock, and loses (exit 0) when a live owner proves
// itself there. Each bridge holds one attachment for as long as its control
// connection lasts; once the last ends it stops accepting, kills every helper
// tree it owns and exits.

import { randomBytes } from 'node:crypto'
import { appendFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import { bootstrapSecret, handshake, hmac, paths, PROTOCOL, readLines, sameProof, sendLine, withStartupLock } from './discovery.mjs'
import { killTree, runtimeDir, spawnHelper } from './platform.mjs'

const HANDSHAKE_MS = 2000
const UNCLAIMED_MS = 10_000 // a candidate its starter never attached to goes away

let p
// Lines name events and counts only, never a credential.
const log = line => { try { appendFileSync(p.log, `${new Date().toISOString()} ${process.pid} ${line}\n`, { mode: 0o600 }) } catch {} }
const generation = randomBytes(8).toString('hex') // tells daemons apart across restarts; not a secret
const attachments = new Set()
const helpers = new Set()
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
  readLines(socket, m => {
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
    // Raced the last detach: the bridge retries discovery against a new generation.
    if (state !== 'serving') return socket.destroy()
    step = 'attached'
    socket.setTimeout(0)
    clearTimeout(unclaimed)
    attachments.add(socket)
    socket.on('close', () => {
      attachments.delete(socket)
      log(`detached, ${attachments.size} left`)
      if (!attachments.size) void shutdown('the last attachment ended')
    })
    sendLine(socket, { type: 'attached', pid: process.pid, generation })
    log(`attached, ${attachments.size} now`)
  })
})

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
  for (const socket of attachments) socket.destroy()
  await Promise.all([...helpers].map(killTree))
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
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => void shutdown(sig))
unclaimed = setTimeout(() => void shutdown('nobody attached'), UNCLAIMED_MS)
// Tests stand a stub in for the helpers the daemon will own.
if (process.env.SIDECHAT_STUB_HELPER) startHelper(process.execPath, [process.env.SIDECHAT_STUB_HELPER], { stdio: 'ignore' })
