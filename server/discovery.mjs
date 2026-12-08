// Finding the user's one Sidechat daemon, or starting it (SPEC #19: Discovery
// and startup races). Candidates compete to bind one control endpoint inside
// an owner-private folder; binding elects the owner. Both sides prove they
// hold the folder's bootstrap credential before anything else is sent, so a
// foreign or incompatible peer never sees session data. The credential lives
// only in that file: never in a URL, a log line or a command argument.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { controlEndpoint, privacyProblem } from './platform.mjs'

// 2: the attach carries the session, and `attached` the window address and the attachment's credential.
// 3: heartbeats, the terminal's `end`, resuming an attachment (`resume`, answered `gone` when it is over),
//    and the terminal's helper environment (`env`) in the attach.
export const PROTOCOL = 3
const MAX_LINE = 96 * 1024 // an attach carries a PATH, up to 32,767 characters on Windows
export const HANDSHAKE_MS = 2000
const LOCK_WAIT_MS = 5000
const LOCK_STALE_MS = 10_000 // a holder needs well under this: one bind and one identity check
const READY_MS = 5000
const ATTEMPTS = 3

export class DiscoveryError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// The folder is created and canonicalized first, so every spelling of it (a
// symlink, or a Windows 8.3 short path such as RUNNER~1) names one endpoint:
// the Windows pipe name is a hash of this path.
export const paths = (folder, { platform = process.platform } = {}) => {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const runtime = realpathSync.native(folder)
  return {
    runtime,
    platform,
    lock: join(runtime, 'startup.lock'),
    bootstrap: join(runtime, 'bootstrap'),
    log: join(runtime, 'daemon.log'),
    endpoint: controlEndpoint(runtime, { platform }),
  }
}

const alive = pid => { try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' } }
export const hmac = (secret, ...parts) => createHmac('sha256', secret).update(parts.join('\n')).digest('hex')
// Lengths compare in bytes: a string of as many characters can hold more of them.
export const sameProof = (given, expected) => {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given), b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

// The user's bootstrap credential, created once. Every contender reads the same
// one: written whole to a temp file, then linked into place only if absent.
export function bootstrapSecret(p) {
  const folder = privacyProblem(p.runtime, 'folder', p)
  if (folder) throw new DiscoveryError('private', `sidechat: ${p.runtime} ${folder}. It must be a folder only you can use (mode 700); remove it and run /sidechat again.`)
  // Whether it exists is asked apart from the privacy check, which reads nothing on Windows.
  if (!existsSync(p.bootstrap)) createOnce(p.bootstrap, randomBytes(32).toString('hex'))
  const problem = privacyProblem(p.bootstrap, 'file', p)
  const text = problem ? '' : readFileSync(p.bootstrap, 'utf8')
  if (problem || !/^[0-9a-f]{64}$/.test(text)) {
    throw new DiscoveryError('private', `sidechat: ${p.bootstrap} ${problem ?? 'is not a sidechat credential'}. Delete it and run /sidechat again.`)
  }
  return text
}

function createOnce(path, text) {
  const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
    linkSync(tmp, path)
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  } finally { rmSync(tmp, { force: true }) }
}

// Runs `fn` holding the user's startup lock: every bind and every stale
// endpoint removal happens under it, so a recheck can't go stale before the
// removal it allows. A lock whose holder died, or held far too long, is broken.
export async function withStartupLock(p, fn) {
  const mine = `${process.pid} ${randomBytes(8).toString('hex')}`
  const end = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      writeFileSync(p.lock, mine, { flag: 'wx', mode: 0o600 })
      break
    } catch (err) { if (err.code !== 'EEXIST') throw err }
    breakIfStale(p.lock)
    if (Date.now() > end) throw new DiscoveryError('unavailable', `sidechat: another start still holds ${p.lock}; run /sidechat again.`)
    await sleep(25)
  }
  try { return await fn() } finally {
    try { if (readFileSync(p.lock, 'utf8') === mine) rmSync(p.lock) } catch {}
  }
}

function breakIfStale(lock) {
  let text, age
  try {
    age = Date.now() - statSync(lock).mtimeMs
    text = readFileSync(lock, 'utf8')
  } catch { return }
  // An empty or partial lock is a holder still writing it: only age breaks it.
  const pid = Number(text.split(' ')[0])
  const isDead = Number.isInteger(pid) && pid > 0 && !alive(pid)
  if (!isDead && age < LOCK_STALE_MS) return
  // Renamed away, so of two contenders breaking it only one gets it; a fresh
  // lock taken in between by mistake goes back.
  const away = `${lock}.${randomBytes(8).toString('hex')}.stale`
  try { renameSync(lock, away) } catch { return }
  try { if (readFileSync(away, 'utf8') !== text) linkSync(away, lock) } catch {} finally { rmSync(away, { force: true }) }
}

// Reads newline-delimited JSON; a peer that sends anything else, or an
// overlong line, is dropped.
export function readLines(socket, onLine) {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', d => {
    buffer += d
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      let m
      try { m = JSON.parse(line) } catch { socket.destroy(); return }
      onLine(m)
      if (socket.destroyed) return
    }
    if (buffer.length > MAX_LINE) socket.destroy()
  })
}
export const sendLine = (socket, m) => socket.write(`${JSON.stringify(m)}\n`)

// Connects and checks the peer proves it holds the credential. With `attach`,
// proves this side too, sending `joining` (the session it attaches) only then,
// and resolves { socket, welcome }; without, it only identifies the owner and
// hangs up. With `resume` ({ tab, token, generation }) it takes back that
// attachment over this connection, proving its credential without sending it.
// Rejects with a DiscoveryError: absent, foreign, incompatible, draining,
// closed, timeout, or gone (the attachment to resume is over).
export function handshake(endpoint, secret, { attach = true, joining = {}, resume, timeoutMs = HANDSHAKE_MS } = {}) {
  return new Promise((resolve, reject) => {
    const nonce = randomBytes(16).toString('hex')
    const socket = net.connect(endpoint.path)
    let step = 'hello'
    const fail = (code, message) => {
      if (step === 'done') return
      step = 'done'
      socket.destroy()
      reject(new DiscoveryError(code, message))
    }
    const timer = setTimeout(() => fail('timeout', 'sidechat: its background process did not answer.'), timeoutMs)
    socket.on('connect', () => sendLine(socket, { type: 'hello', protocol: PROTOCOL, nonce }))
    socket.on('error', err => fail(err.code === 'EACCES' || err.code === 'EPERM' ? 'foreign' : 'absent', foreign(endpoint)))
    socket.on('close', () => fail('closed', 'sidechat: its background process hung up.'))
    readLines(socket, m => {
      if (step === 'hello') {
        if (m?.type !== 'hello' || typeof m.nonce !== 'string' || !sameProof(m.proof, hmac(secret, 'daemon', m.protocol, m.state, nonce, m.nonce))) return fail('foreign', foreign(endpoint))
        if (m.protocol !== PROTOCOL) {
          return fail('incompatible', `sidechat: another Sidechat version (protocol ${m.protocol}, this one ${PROTOCOL}) is running. Close its terminals, or update the plugin there, then run /sidechat again.`)
        }
        if (m.state !== 'serving') return fail('draining', 'sidechat: its background process is shutting down.')
        if (!attach) {
          clearTimeout(timer)
          step = 'done'
          socket.destroy()
          return resolve({ welcome: m })
        }
        step = 'attach'
        return sendLine(socket, {
          ...joining, type: 'attach', proof: hmac(secret, 'client', m.nonce, nonce), pid: process.pid,
          ...(resume && { resume: { tab: resume.tab, generation: resume.generation, proof: hmac(resume.token, 'resume', m.nonce, nonce) } }),
        })
      }
      if (step === 'attach') {
        if (m?.type === 'gone') return fail('gone', 'sidechat: this terminal\'s session tab has ended; run /sidechat again.')
        if (m?.type !== 'attached') return fail('foreign', foreign(endpoint))
        clearTimeout(timer)
        step = 'done'
        socket.removeAllListeners('close')
        socket.removeAllListeners('error')
        socket.on('error', () => {})
        resolve({ socket, welcome: m })
      }
    })
  })
}

const foreign = endpoint =>
  `sidechat: something that is not your Sidechat holds ${endpoint.path}. Nothing was sent to it. Stop that process, then run /sidechat again.`

// Attaches to the running daemon, or starts candidates until one is elected:
// at most ATTEMPTS, each waiting at most READY_MS. A candidate that never got
// ready is killed. `startCandidate` resolves startDetached's { pid, exited(),
// kill() }. `joining` is what the attachment is for ({ session, cwd, env }).
// Resolves { socket, welcome, candidate? }.
export async function discover(p, { startCandidate, joining }) {
  const secret = bootstrapSecret(p)
  let candidate
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const running = await attachTo(p, secret, joining)
    if (running) return { ...running, candidate }
    candidate = await startCandidate()
    const connection = await whenReady(p, secret, candidate, joining)
    if (connection) return { ...connection, candidate }
    await candidate.kill()
  }
  throw new DiscoveryError('unavailable', `sidechat: its background process did not start after ${ATTEMPTS} tries; see ${p.log}.`)
}

// One attach: { socket, welcome }, or undefined when nobody answered as our
// daemon yet. A foreign or incompatible peer is final, so it is thrown.
async function attachTo(p, secret, joining) {
  try { return await handshake(p.endpoint, secret, { joining }) } catch (err) {
    if (err.code === 'foreign' || err.code === 'incompatible') throw err
  }
}

// Polls for the elected daemon, ours or a rival's; undefined once the
// candidate has exited with nobody answering, or the wait is over.
async function whenReady(p, secret, candidate, joining) {
  const end = Date.now() + READY_MS
  while (Date.now() < end) {
    const exited = candidate.exited()
    const connection = await attachTo(p, secret, joining)
    if (connection) return connection
    if (exited) return undefined
    await sleep(50)
  }
  return undefined
}
