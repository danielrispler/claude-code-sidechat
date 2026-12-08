// The shared daemon's discovery and process ownership (SPEC #19: Discovery and
// startup races), through the production bridge and daemon with killable parents.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHmac } from 'node:crypto'
import net from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { PROTOCOL } from '../server/discovery.mjs'
import { controlEndpoint, launch, launchCommands, runtimeDir } from '../server/platform.mjs'
import { descendants, isAlive, killRunning, modPost, terminals } from './clients.mjs'
import { bootstrapSecret, handshake, paths } from '../server/discovery.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))

test('the platform adapter keeps the daemon runtime folder private to the user on each OS', () => {
  assert.equal(runtimeDir({ platform: 'darwin', env: {}, home: '/Users/me', tmp: '/var/folders/xy/T', uid: 501 }), '/var/folders/xy/T/sidechat-501')
  assert.equal(runtimeDir({ platform: 'linux', env: {}, home: '/home/me', tmp: '/tmp', uid: 1000 }), '/tmp/sidechat-1000')
  assert.equal(runtimeDir({ platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000' }, home: '/home/me', tmp: '/tmp', uid: 1000 }), '/run/user/1000/sidechat')
  assert.equal(runtimeDir({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, home: 'C:\\Users\\me', tmp: 'C:\\Temp' }), 'C:\\Users\\me\\AppData\\Local\\sidechat\\run')
})

test('the control endpoint is a socket in the private folder, or a named pipe derived from it on Windows', () => {
  assert.deepEqual(controlEndpoint('/tmp/sidechat-1000', { platform: 'linux' }), { path: '/tmp/sidechat-1000/daemon.sock', isFile: true })
  assert.deepEqual(controlEndpoint('/var/folders/xy/T/sidechat-501', { platform: 'darwin' }), { path: '/var/folders/xy/T/sidechat-501/daemon.sock', isFile: true })
  const mine = controlEndpoint('C:\\Users\\me\\AppData\\Local\\sidechat\\run', { platform: 'win32' })
  assert.match(mine.path, /^\\\\\.\\pipe\\sidechat-[0-9a-f]{32}$/)
  assert.equal(mine.isFile, false)
  assert.deepEqual(controlEndpoint('c:\\users\\ME\\appdata\\local\\sidechat\\run', { platform: 'win32' }), mine, 'Windows paths compare without case')
  assert.notEqual(controlEndpoint('C:\\Users\\you\\AppData\\Local\\sidechat\\run', { platform: 'win32' }).path, mine.path, 'another user gets another pipe')
})

test('the Windows branch creates the bootstrap credential once and reads the same one back', () => {
  const p = paths(join(mkdtempSync(join(tmpdir(), 'sc-')), 'run'), { platform: 'win32' })
  let secret
  assert.doesNotThrow(() => { secret = bootstrapSecret(p) })
  assert.match(secret, /^[0-9a-f]{64}$/)
  assert.equal(bootstrapSecret(p), secret)
})

test('two spellings of one runtime folder reach one endpoint, as a Windows 8.3 short path and its long path must', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sc-'))
  mkdirSync(join(tmp, 'long-folder-name'))
  // A junction stands in for the alias: no privilege needed on Windows, where
  // LONG-F~1 itself is already the folder's real 8.3 name; POSIX ignores the type.
  symlinkSync(join(tmp, 'long-folder-name'), join(tmp, 'alias'), 'junction')
  const long = paths(join(tmp, 'long-folder-name', 'run'), { platform: 'win32' })
  const short = paths(join(tmp, 'alias', 'run'), { platform: 'win32' })
  assert.equal(short.endpoint.path, long.endpoint.path)
  assert.equal(short.runtime, long.runtime)
})

const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 50)) }
  return false
}

test('two terminals share one daemon that neither terminal process owns', async () => {
  const t = terminals()
  try {
    const a = await t.start()
    assert.equal(a.result?.type, 'attached', `first client attached: ${JSON.stringify(a.lines)}`)
    assert.equal(a.result.role, 'started')
    const b = await t.start()
    assert.equal(b.result?.type, 'attached')
    assert.equal(b.result.role, 'joined')
    assert.equal(b.result.pid, a.result.pid, 'one daemon')
    assert.equal(b.result.generation, a.result.generation)
    assert.notEqual(a.result.pid, a.bridgePid, 'the daemon is not the bridge')
  } finally { t.cleanup() }
})

test('terminals joining at once elect one daemon, and every losing candidate exits', async () => {
  const t = terminals()
  try {
    const clients = await Promise.all([t.start(), t.start(), t.start(), t.start()])
    for (const c of clients) assert.equal(c.result?.type, 'attached', JSON.stringify(c.lines))
    assert.equal(new Set(clients.map(c => c.result.pid)).size, 1, 'one daemon')
    assert.equal(clients.filter(c => c.result.role === 'started').length, 1, 'one starter')
    const losers = clients.map(c => c.result.candidate).filter(pid => pid && pid !== clients[0].result.pid)
    assert.ok(await waitFor(() => losers.every(pid => !isAlive(pid))), 'no losing candidate survives')
  } finally { t.cleanup() }
})

test('the first terminal dying leaves the daemon to the second; the last one ending removes the daemon and its helper trees', async () => {
  const pidsFile = join(terminals().tmp, 'tree.json')
  const t = terminals({ SIDECHAT_STUB_HELPER: join(here, 'tree.mjs'), SIDECHAT_TREE_PIDS: pidsFile })
  let tree = {}
  try {
    const a = await t.start()
    const b = await t.start()
    assert.equal(b.result?.pid, a.result?.pid)
    const daemon = a.result.pid
    assert.ok(await waitFor(() => existsSync(pidsFile) && readFileSync(pidsFile, 'utf8')), 'the daemon started its helper')
    tree = JSON.parse(readFileSync(pidsFile, 'utf8'))

    a.kill()
    assert.ok(await waitFor(() => !isAlive(a.bridgePid)), "the first terminal's bridge went with it")
    await new Promise(r => setTimeout(r, 500))
    assert.ok(isAlive(daemon), 'the daemon outlives the terminal that started it')
    assert.ok(!b.lines.some(m => m.type === 'daemon-lost'), 'the second terminal stays attached')
    const c = await t.start()
    assert.equal(c.result?.pid, daemon, 'a later terminal joins the same daemon')

    b.kill()
    c.kill()
    assert.ok(await waitFor(() => !isAlive(daemon)), 'the daemon exits after the last attachment ends')
    assert.ok(await waitFor(() => !isAlive(tree.child) && !isAlive(tree.grandchild)), 'no helper or grandchild survives')
    if (process.platform !== 'win32') assert.ok(!existsSync(join(t.runtime, 'daemon.sock')), 'the socket file is gone')
  } finally {
    t.cleanup()
    for (const pid of Object.values(tree)) killRunning(pid)
  }
})

// Claude Code's /exit kills its children by parent chain, not by process group
// (#49's macOS probe): the daemon must not descend from the terminal that started it.
test("killing the starting terminal's whole process tree, as Claude Code's /exit does, leaves the daemon serving the second", async () => {
  const t = terminals()
  try {
    const a = await t.start()
    const b = await t.start()
    assert.equal(b.result?.pid, a.result?.pid, 'one daemon')
    const daemon = a.result.pid
    const tree = descendants(a.parent.pid)
    assert.ok(tree.includes(a.bridgePid), 'the bridge is in the terminal\'s tree')
    for (const pid of [a.parent.pid, ...tree]) killRunning(pid)
    assert.ok(!tree.includes(daemon), 'the daemon does not descend from the terminal that started it')
    await new Promise(r => setTimeout(r, 500))
    assert.ok(isAlive(daemon), 'the daemon outlives the tree kill')
    assert.equal((await modPost(b, '/launch-code')).status, 200, 'the second terminal is still served')
    assert.ok(!b.lines.some(m => m.type === 'daemon-lost'), 'the second terminal stays attached')
  } finally { t.cleanup() }
})

test('a killed daemon leaves a stale endpoint that the next terminal recovers', async () => {
  const t = terminals()
  try {
    const a = await t.start()
    const old = a.result?.pid
    assert.ok(old)
    process.kill(old, 'SIGKILL')
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'daemon-lost')), 'the bridge saw its daemon go')
    if (process.platform !== 'win32') assert.ok(existsSync(join(t.runtime, 'daemon.sock')), 'a killed daemon leaves its socket file')
    const b = await t.start()
    assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
    assert.equal(b.result.role, 'started')
    assert.notEqual(b.result.generation, a.result.generation, 'a new generation')
  } finally { t.cleanup() }
})

// Windows hands an exited process's pid to the next process at once, so
// SIGKILL to a pid that already exited can end another test's daemon.
test('cleanup kills only processes still running, never the pid of one that already exited', async () => {
  const t = terminals()
  const sent = []
  const kill = process.kill
  try {
    const a = await t.start()
    const daemon = a.result?.pid
    assert.ok(daemon)
    process.kill(daemon, 'SIGKILL')
    assert.ok(await waitFor(() => a.lines.some(m => m.type === 'daemon-lost')), 'the bridge saw its daemon go')
    assert.ok(await waitFor(() => !isAlive(a.bridgePid)), 'the bridge exited')
    const b = await t.start()
    assert.equal(b.result?.role, 'started')
    process.kill = (pid, signal) => { sent.push([pid, signal]); return kill.call(process, pid, signal) }
    t.cleanup()
    process.kill = kill
    const killed = sent.filter(([, signal]) => signal === 'SIGKILL').map(([pid]) => pid)
    assert.ok(!killed.includes(daemon), 'the exited daemon’s pid is left alone')
    assert.ok(!killed.includes(a.bridgePid), 'the exited bridge’s pid is left alone')
    assert.ok(killed.includes(b.result.pid) && killed.includes(b.bridgePid), 'the running daemon and bridge are killed')
  } finally { process.kill = kill; t.cleanup() }
})

// Windows hands a freed pid to the next process at once, so a terminal's new
// daemon or bridge can get a pid the harness saw gone in an earlier test.
// Played here by marking the next pids gone before the terminal starts, which
// needs pids handed out in order: POSIX only. On Windows the reuse itself
// happens, and the tests above meet it.
test('a pid seen gone earlier and then reported by a new terminal process is alive to the harness, and cleanup kills it', { skip: process.platform === 'win32' && 'Windows pids are not handed out in order, so the next ones cannot be marked in advance' }, async () => {
  const t = terminals()
  const sent = []
  const kill = process.kill
  try {
    const next = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }))
    process.kill = () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) }
    for (let pid = next + 1; pid < next + 400; pid++) isAlive(pid)
    process.kill = kill
    const a = await t.start()
    assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
    assert.ok(a.result.pid > next && a.result.pid < next + 400 && a.bridgePid > next && a.bridgePid < next + 400, 'its pids were marked gone before it started')
    assert.ok(isAlive(a.result.pid) && isAlive(a.bridgePid), 'its daemon and bridge are alive')
    process.kill = (pid, signal) => { sent.push([pid, signal]); return kill.call(process, pid, signal) }
    t.cleanup()
    process.kill = kill
    const killed = sent.filter(([, signal]) => signal === 'SIGKILL').map(([pid]) => pid)
    assert.ok(killed.includes(a.result.pid) && killed.includes(a.bridgePid), 'cleanup kills its daemon and bridge')
  } finally { process.kill = kill; t.cleanup() }
})

test('a startup lock left by a dead process, or held far too long, does not block startup', async () => {
  const dead = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' })
  for (const [holder, age] of [[dead, 0], [String(process.pid), 60]]) {
    const t = terminals()
    try {
      mkdirSync(t.runtime, { recursive: true, mode: 0o700 })
      const lock = join(t.runtime, 'startup.lock')
      writeFileSync(lock, `${holder} 0123456789abcdef`, { mode: 0o600 })
      if (age) utimesSync(lock, new Date(Date.now() - age * 1000), new Date(Date.now() - age * 1000))
      const a = await t.start()
      assert.equal(a.result?.type, 'attached', `holder ${holder}, ${age}s old: ${JSON.stringify(a.lines)}`)
    } finally { t.cleanup() }
  }
})

const startsOf = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : [])

test('a candidate that never gets ready is killed and startup retries', async () => {
  const t = terminals()
  const log = join(t.tmp, 'starts.txt')
  try {
    const a = await t.start({ SIDECHAT_DAEMON: join(here, 'stub-daemon.mjs'), STUB_DAEMON_MODE: 'hang-once', STUB_DAEMON_LOG: log })
    assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
    const [hung, ...rest] = startsOf(log)
    assert.equal(a.result.pid, rest.at(-1), 'the retry became the daemon')
    assert.ok(await waitFor(() => !isAlive(hung)), 'the hung candidate was killed')
  } finally { t.cleanup(); for (const pid of startsOf(log)) killRunning(pid) }
})

test('startup gives up after a bounded number of failed candidates, saying where to look', async () => {
  const t = terminals()
  const log = join(t.tmp, 'starts.txt')
  try {
    const a = await t.start({ SIDECHAT_DAEMON: join(here, 'stub-daemon.mjs'), STUB_DAEMON_MODE: 'crash', STUB_DAEMON_LOG: log })
    assert.equal(a.result?.type, 'failed', JSON.stringify(a.lines))
    assert.equal(a.result.reason, 'unavailable')
    assert.ok(a.result.message.includes(paths(t.runtime).log), a.result.message)
    assert.equal(startsOf(log).length, 3, 'three candidates, no more')
  } finally { t.cleanup() }
})

// A peer squatting on the endpoint: it answers each hello with `reply(hello,
// secret)` and records every line it receives.
async function squatter(t, reply) {
  mkdirSync(t.runtime, { recursive: true, mode: 0o700 })
  const received = []
  const server = net.createServer(socket => {
    let buf = ''
    socket.on('error', () => {})
    socket.on('data', d => {
      buf += d
      for (const line of buf.split('\n').slice(0, -1)) {
        const m = JSON.parse(line)
        received.push(m)
        if (m.type === 'hello') {
          const file = join(t.runtime, 'bootstrap')
          socket.write(`${JSON.stringify(reply(m, existsSync(file) ? readFileSync(file, 'utf8') : ''))}\n`)
        }
      }
      buf = buf.slice(buf.lastIndexOf('\n') + 1)
    })
  })
  await new Promise(r => server.listen(paths(t.runtime).endpoint.path, r))
  return { received, close: () => server.close() }
}
const proof = (secret, ...parts) => createHmac('sha256', secret).update(parts.join('\n')).digest('hex')

test('a foreign peer on the endpoint is refused with what to do, and is sent nothing but a hello', async () => {
  const t = terminals()
  const peer = await squatter(t, m => ({ type: 'hello', protocol: PROTOCOL, state: 'serving', nonce: 'n', proof: 'f'.repeat(64) }))
  try {
    const a = await t.start()
    assert.equal(a.result?.type, 'failed', JSON.stringify(a.lines))
    assert.equal(a.result.reason, 'foreign')
    assert.match(a.result.message, /not your Sidechat.*Nothing was sent/)
    assert.deepEqual(peer.received.map(m => Object.keys(m).sort()), [['nonce', 'protocol', 'type']], 'one hello: a nonce and a version')
  } finally { peer.close(); t.cleanup() }
})

test('a daemon of another protocol version is refused with what to do, and is sent nothing but a hello', async () => {
  const t = terminals()
  const peer = await squatter(t, (m, secret) => ({ type: 'hello', protocol: 99, state: 'serving', nonce: 'n', proof: proof(secret, 'daemon', 99, 'serving', m.nonce, 'n') }))
  try {
    const a = await t.start()
    assert.equal(a.result?.type, 'failed', JSON.stringify(a.lines))
    assert.equal(a.result.reason, 'incompatible')
    assert.match(a.result.message, /protocol 99/)
    assert.deepEqual(peer.received.map(m => m.type), ['hello'])
  } finally { peer.close(); t.cleanup() }
})

test('the daemon answers a peer without the owner proof with nothing and does not count it', async () => {
  const t = terminals()
  try {
    const a = await t.start()
    assert.equal(a.result?.type, 'attached')
    const lines = await new Promise(resolve => {
      const got = []
      const socket = net.connect(paths(t.runtime).endpoint.path)
      let buf = ''
      socket.on('connect', () => socket.write(`${JSON.stringify({ type: 'hello', protocol: PROTOCOL, nonce: 'abc' })}\n`))
      socket.on('data', d => {
        buf += d
        for (const line of buf.split('\n').slice(0, -1)) {
          const m = JSON.parse(line)
          got.push(m)
          if (m.type === 'hello') socket.write(`${JSON.stringify({ type: 'attach', proof: '0'.repeat(64), pid: 1 })}\n`)
        }
        buf = buf.slice(buf.lastIndexOf('\n') + 1)
      })
      socket.on('close', () => resolve(got))
      socket.on('error', () => {})
      socket.setTimeout(3000, () => socket.destroy())
    })
    assert.deepEqual(lines.map(m => m.type), ['hello'], 'no attachment for a wrong proof')
    a.kill()
    assert.ok(await waitFor(() => !isAlive(a.result.pid)), 'the refused peer held nothing open')
  } finally { t.cleanup() }
})

test('a peer whose proof has as many characters as the real one but more bytes is refused, and the daemon keeps serving', async () => {
  const t = terminals()
  try {
    const a = await t.start()
    assert.equal(a.result?.type, 'attached')
    await new Promise(resolve => {
      const socket = net.connect(paths(t.runtime).endpoint.path)
      socket.on('connect', () => socket.write(`${JSON.stringify({ type: 'hello', protocol: PROTOCOL, nonce: 'abc' })}\n`))
      socket.once('data', () => socket.write(`${JSON.stringify({ type: 'attach', proof: 'é'.repeat(64), pid: 1 })}\n`))
      socket.on('close', resolve)
      socket.on('error', () => {})
      socket.setTimeout(3000, () => socket.destroy())
    })
    const b = await t.start()
    assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
    assert.equal(b.result.pid, a.result.pid, 'the same daemon still serves')
  } finally { t.cleanup() }
})

test('a daemon whose first attach fails still goes away when nobody else attaches', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sc-'))
  const runtime = join(tmp, 'run')
  const config = join(tmp, 'config')
  const daemon = spawn(process.execPath, [join(here, '..', 'server', 'daemon.mjs')], {
    env: { ...process.env, SIDECHAT_RUNTIME: runtime, SIDECHAT_CONFIG: config, SIDECHAT_TMP: tmp, SIDECHAT_MACOS_VERSION: 'none', SIDECHAT_LAUNCHER: join(here, 'recorded-browser.mjs') },
    stdio: 'ignore',
  })
  try {
    const p = paths(runtime)
    assert.ok(await waitFor(async () => {
      try { await handshake(p.endpoint, bootstrapSecret(p), { attach: false }); return true } catch { return false }
    }), 'the daemon is elected and serving')
    // The saved settings turn unreadable before the first terminal attaches.
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'settings.json'), '{')
    await assert.rejects(handshake(p.endpoint, bootstrapSecret(p), { joining: { session: 's', cwd: tmp } }))
    assert.ok(await waitFor(() => daemon.exitCode !== null, 15_000), 'the unclaimed daemon exits')
  } finally { if (daemon.exitCode === null) killRunning(daemon.pid) }
})

for (const [what, spoil] of [
  ['runtime folder', runtime => chmodSync(runtime, 0o755)],
  ['bootstrap credential', runtime => chmodSync(join(runtime, 'bootstrap'), 0o644)],
]) {
  test(`a ${what} other users can use is refused with what to do`, { skip: process.platform === 'win32' && 'Windows has no owner bits: the user profile ACL protects it' }, async () => {
    const t = terminals()
    try {
      const first = await t.start()
      assert.equal(first.result?.type, 'attached')
      first.kill()
      assert.ok(await waitFor(() => !isAlive(first.result.pid)))
      spoil(t.runtime)
      const a = await t.start()
      assert.equal(a.result?.type, 'failed', JSON.stringify(a.lines))
      assert.equal(a.result.reason, 'private')
      assert.match(a.result.message, /other users.*run \/sidechat again/)
    } finally { t.cleanup() }
  })
}

// A running process's full command line.
const commandLine = pid => process.platform === 'win32'
  ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' })
  : execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })

test('the bootstrap credential stays out of command lines, the daemon log and bridge output', async () => {
  const t = terminals()
  try {
    const a = await t.start()
    const b = await t.start()
    assert.equal(b.result?.pid, a.result?.pid)
    const secret = readFileSync(join(t.runtime, 'bootstrap'), 'utf8')
    assert.match(secret, /^[0-9a-f]{64}$/)
    for (const pid of [a.result.pid, a.bridgePid, b.bridgePid]) {
      const line = commandLine(pid)
      assert.ok(line.trim(), `read the command line of ${pid}`)
      assert.ok(!line.includes(secret), `no credential in ${line}`)
    }
    a.kill()
    b.kill()
    assert.ok(await waitFor(() => !isAlive(a.result.pid)))
    const log = readFileSync(join(t.runtime, 'daemon.log'), 'utf8')
    assert.match(log, /elected/)
    assert.ok(!log.includes(secret), 'no credential in the log')
    assert.ok(![...a.lines, ...b.lines].some(m => JSON.stringify(m).includes(secret)), 'no credential on bridge stdout')
  } finally { t.cleanup() }
})

test('a terminal joining as the last one leaves gets a live daemon: the old one or a new generation', async () => {
  const t = terminals()
  try {
    for (let round = 0; round < 3; round++) {
      const a = await t.start()
      assert.equal(a.result?.type, 'attached')
      const [, b] = await Promise.all([new Promise(r => setTimeout(() => r(a.kill()), round * 15)), t.start()])
      assert.equal(b.result?.type, 'attached', `round ${round}: ${JSON.stringify(b.lines)}`)
      await new Promise(r => setTimeout(r, 300))
      assert.ok(isAlive(b.result.pid), `round ${round}: the daemon it joined is still running`)
      assert.ok(!b.lines.some(m => m.type === 'daemon-lost'), `round ${round}: and keeps it attached`)
      b.kill()
      assert.ok(await waitFor(() => !isAlive(b.result.pid)), `round ${round}: then exits with it`)
    }
  } finally { t.cleanup() }
})

test('an attach that lands while the daemon drains is refused, and the next start is a new generation', { skip: process.platform === 'win32' && 'taskkill /F leaves no drain window to land in' }, async () => {
  const t = terminals({ SIDECHAT_STUB_HELPER: join(here, 'stubborn.mjs') })
  try {
    const a = await t.start()
    assert.equal(a.result?.type, 'attached')
    const secret = readFileSync(join(t.runtime, 'bootstrap'), 'utf8')
    const socket = net.connect(paths(t.runtime).endpoint.path)
    const got = []
    let buf = ''
    let hello
    const helloSeen = new Promise(resolve => {
      socket.on('data', d => {
        buf += d
        for (const line of buf.split('\n').slice(0, -1)) {
          const m = JSON.parse(line)
          got.push(m)
          if (m.type === 'hello') resolve((hello = m))
        }
        buf = buf.slice(buf.lastIndexOf('\n') + 1)
      })
    })
    const closed = new Promise(resolve => socket.on('close', resolve))
    socket.on('error', () => {})
    socket.setTimeout(4000, () => socket.destroy())
    socket.write(`${JSON.stringify({ type: 'hello', protocol: PROTOCOL, nonce: 'late' })}\n`)
    await helloSeen
    assert.equal(hello.state, 'serving')

    a.kill()
    const log = join(t.runtime, 'daemon.log')
    assert.ok(await waitFor(() => readFileSync(log, 'utf8').includes('shutting down')), 'the daemon started draining')
    socket.write(`${JSON.stringify({ type: 'attach', proof: proof(secret, 'client', hello.nonce, 'late'), pid: process.pid })}\n`)
    await closed
    assert.deepEqual(got.map(m => m.type), ['hello'], 'no attachment to a draining daemon')

    const b = await t.start()
    assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
    assert.notEqual(b.result.generation, a.result.generation)
    b.kill()
    assert.ok(await waitFor(() => !isAlive(b.result.pid)), 'the new daemon exits too, its stubborn helper killed')
  } finally { t.cleanup() }
})

test('every terminal of the harness opens windows through one recorded browser launcher', async () => {
  const t = terminals()
  const env = { SIDECHAT_LAUNCHER: join(here, 'recorded-browser.mjs'), SIDECHAT_LAUNCH_LOG: join(t.tmp, 'launches.txt') }
  for (const platform of ['darwin', 'linux', 'win32']) {
    const commands = launchCommands('http://127.0.0.1:5555/?code=abc', { platform, env, exists: () => true })
    assert.deepEqual(commands.map(c => c.argv), [[process.execPath, env.SIDECHAT_LAUNCHER, 'http://127.0.0.1:5555/?code=abc']], platform)
  }
  const [command] = launchCommands('http://127.0.0.1:5555/?code=one', { env })
  process.env.SIDECHAT_LAUNCH_LOG = env.SIDECHAT_LAUNCH_LOG
  try { assert.equal(await launch(command), true) } finally { delete process.env.SIDECHAT_LAUNCH_LOG }
  assert.deepEqual(t.launches(), ['http://127.0.0.1:5555/?code=one'])
})
