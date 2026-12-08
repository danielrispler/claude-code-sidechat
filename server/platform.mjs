// The platform adapter: every OS-specific choice lives here, and nothing else
// in sidechat branches on the OS (SPEC: Platform adapter).

import { createHash, randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { existsSync, lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const KILL_GRACE_MS = 1000
const LAUNCH_SETTLE_MS = 1500 // a launcher still running by then is a browser that stayed up

// Where settings and keys live across sessions.
export function configDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') return win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'sidechat')
  if (platform === 'linux') return posix.join(env.XDG_CONFIG_HOME || posix.join(home, '.config'), 'sidechat')
  return posix.join(home, '.config', 'sidechat')
}

export const tempDir = () => tmpdir()

// Where built helpers are cached across sessions.
export function cacheDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') return win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'sidechat', 'cache')
  if (platform === 'linux') return posix.join(env.XDG_CACHE_HOME || posix.join(home, '.cache'), 'sidechat')
  return posix.join(home, 'Library', 'Caches', 'sidechat')
}

// The macOS version (`26.0`), or null on any other OS.
export function macosVersion({ platform = process.platform } = {}) {
  if (platform !== 'darwin') return Promise.resolve(null)
  return new Promise(resolve => execFile('sw_vers', ['-productVersion'], (err, out) => resolve(err ? null : out.trim())))
}

// Writes a secret atomically, readable by its owner only. Windows has no chmod:
// the file relies on the user profile's ACL (a documented caveat).
export function writePrivateFile(path, text) {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, path)
  } finally { rmSync(tmp, { force: true }) }
}

// The commands that open `url`, tried in order until one starts: app-style
// windows first, then the default browser. `url` never contains `&`, which
// `cmd`'s `start` would treat as a command separator.
// SIDECHAT_LAUNCHER names a node script to run with the URL instead, on any OS
// (the test harness records launches with it).
export function launchCommands(url, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (env.SIDECHAT_LAUNCHER) return [{ argv: [process.execPath, env.SIDECHAT_LAUNCHER, url], kind: 'app' }]
  const app = [`--app=${url}`, '--window-size=520,1000']
  if (platform === 'darwin') {
    return [
      { argv: ['open', '-na', 'Google Chrome', '--args', ...app], kind: 'app' },
      { argv: ['open', url], kind: 'browser' },
    ]
  }
  if (platform === 'win32') {
    // Launched directly, never through cmd, so the URL meets no shell.
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
    const browsers = [win32.join('Google', 'Chrome', 'Application', 'chrome.exe'), win32.join('Microsoft', 'Edge', 'Application', 'msedge.exe')]
    const found = browsers.flatMap(b => roots.map(r => win32.join(r, b))).filter(p => exists(p))
    return [
      ...found.map(exe => ({ argv: [exe, ...app], kind: 'app' })),
      // `start` is built into cmd.exe; its first quoted argument is the window title.
      { argv: ['cmd.exe', '/d', '/c', `start "" "${url}"`], kind: 'browser', verbatim: true },
    ]
  }
  return [
    { argv: ['google-chrome', ...app], kind: 'app' },
    { argv: ['chromium', ...app], kind: 'app' },
    { argv: ['xdg-open', url], kind: 'browser' },
  ]
}

// Runs one launch command, detached so the browser outlives the server.
// Resolves true when it exits 0 or is still running after a moment (a browser
// that stays up), false when it can't start or exits non-zero.
export function launch({ argv, verbatim }) {
  return new Promise(resolve => {
    const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: !!verbatim })
    const timer = setTimeout(() => resolve(true), LAUNCH_SETTLE_MS)
    child.on('error', () => { clearTimeout(timer); resolve(false) })
    child.on('exit', code => { clearTimeout(timer); resolve(code === 0) })
    child.unref()
  })
}

// Starts a helper process the server owns. On POSIX it leads its own process
// group, so killTree reaches its grandchildren too.
export const spawnHelper = (command, args, options = {}) =>
  spawn(command, args, { ...options, detached: process.platform !== 'win32', windowsHide: true })

// Kills a helper and every process it started.
// On POSIX the group outlives its leader, so this reaches grandchildren of a
// helper that already exited; on Windows those are out of reach (a caveat).
export async function killTree(child) {
  if (process.platform === 'win32' && (child.exitCode !== null || child.signalCode !== null)) return
  await killGroup(child.pid)
}

// Kills the process `pid` and its tree: on POSIX its process group (it must
// lead one), on Windows its tree by parent.
async function killGroup(pid) {
  if (process.platform === 'win32') {
    await new Promise(resolve => {
      const t = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      t.on('exit', resolve)
      t.on('error', resolve)
    })
    return
  }
  if (!signalGroup(pid, 'SIGTERM')) return
  const end = Date.now() + KILL_GRACE_MS
  while (Date.now() < end && signalGroup(pid, 0)) await new Promise(r => setTimeout(r, 50))
  signalGroup(pid, 'SIGKILL')
}

// Signals a process group; false when no process is left in it.
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); return true } catch { return false }
}

// Why a CLI engine's command can't run here, or undefined. Node refuses to
// spawn a .cmd or .bat file without a shell (CVE-2024-27980), and a shell must
// never see transcript text.
export function shimRefusal(command, platform = process.platform) {
  if (platform !== 'win32') return undefined
  const ext = win32.extname(command).toLowerCase()
  if (ext !== '.cmd' && ext !== '.bat') return undefined
  return `The CLI engine's command is a ${ext} shim, which can only run through a shell, and a shell must never see transcript text. ` +
    'Point "command" in the config file at the real .exe, or at node.exe with the CLI\'s script as the first argument.'
}

const ARG_HEADROOM = 4096 // bytes kept free for what the OS adds to the command line

// Whether `argv` fits the OS limit on a command line, measured in bytes (so
// never under a character count), minus headroom. Linux caps one argument at
// 128 KiB (MAX_ARG_STRLEN); Windows the whole command line at 32,767
// characters (CreateProcessW), where Node escapes each quote and backslash;
// macOS arguments plus environment at ARG_MAX, 1 MiB.
export function argumentsFit(argv, { platform = process.platform, env = process.env } = {}) {
  const bytes = s => Buffer.byteLength(s) + 1
  if (platform === 'linux') return argv.every(a => bytes(a) <= 128 * 1024 - ARG_HEADROOM)
  if (platform === 'win32') {
    const line = argv.reduce((n, a) => n + bytes(a) + (a.match(/["\\]/g)?.length ?? 0) + 2, 0) // escapes and the quotes around it
    return line <= 32_767 - ARG_HEADROOM
  }
  const environment = Object.entries(env).reduce((n, [k, v]) => n + bytes(`${k}=${v}`), 0)
  return argv.reduce((n, a) => n + bytes(a), 0) + environment <= 1024 * 1024 - ARG_HEADROOM
}

// The owner-private folder holding the shared daemon's endpoint, startup lock
// and bootstrap credential (SPEC #19: Discovery and startup races). macOS's
// temp dir is already per user; Linux prefers its per-user runtime dir.
export function runtimeDir({ platform = process.platform, env = process.env, home = homedir(), tmp = tmpdir(), uid = process.getuid?.() } = {}) {
  if (platform === 'win32') return win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'sidechat', 'run')
  if (platform === 'linux' && env.XDG_RUNTIME_DIR) return posix.join(env.XDG_RUNTIME_DIR, 'sidechat')
  return posix.join(tmp, `sidechat-${uid}`)
}

// Where the daemon is reached: a Unix-domain socket file inside the private
// folder, or on Windows a named pipe. Pipes share one machine-wide namespace,
// so the name comes from the user's own folder; the owner proof does the rest.
export function controlEndpoint(runtime, { platform = process.platform } = {}) {
  if (platform === 'win32') {
    const id = createHash('sha256').update(runtime.toLowerCase()).digest('hex').slice(0, 32)
    return { path: `\\\\.\\pipe\\sidechat-${id}`, isFile: false }
  }
  return { path: posix.join(runtime, 'daemon.sock'), isFile: true }
}

// Why `path` (a 'folder' or 'file') isn't private to this user, or undefined.
// lstat, so a symlink is never taken for what it points at. Windows has no
// owner bits: the user profile's ACL protects the folder (a documented caveat).
export function privacyProblem(path, kind, { platform = process.platform } = {}) {
  if (platform === 'win32') return undefined
  const st = lstatSync(path)
  if (kind === 'folder' ? !st.isDirectory() : !st.isFile()) return `is not a ${kind}`
  if (st.uid !== process.getuid()) return 'belongs to another user'
  if (st.mode & 0o077) return 'can be used by other users'
  return undefined
}

const DETACH = fileURLToPath(new URL('./detach.mjs', import.meta.url))

// Starts a process that outlives its starter and the terminal, and is no
// descendant of either: Claude Code's /exit kills its children's whole tree
// by parent, not by process group (#49). A middle process (detach.mjs) starts
// it detached and exits at once. On POSIX it then leads its own session, so a
// hangup or the terminal's group kill misses it, and init or launchd adopts it.
// On Windows its recorded parent is gone, so a tree kill by parent (taskkill
// /T) can't find it, and being detached keeps it out of the middle process's
// kill-on-close job; the starter's own job lets its children break away
// silently (libuv's does). Its command line carries no credential.
// Resolves { pid, exited(), kill() }: `pid` is undefined if it never started,
// and `exited()` turns true once it has exited, seen as end-of-file on a pipe
// only it still holds, never by a pid that may already be another process's.
export function startDetached(command, args, { cwd } = {}) {
  return new Promise(resolve => {
    const middle = spawn(process.execPath, [DETACH, command, ...args], { cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let gone = false
    let out = ''
    const started = {
      pid: undefined,
      exited: () => gone,
      kill: async () => { if (!gone && started.pid) await killGroup(started.pid) },
    }
    const over = () => { gone = true; resolve(started) }
    middle.on('error', over)
    middle.stdout.setEncoding('utf8')
    middle.stdout.on('data', d => {
      out += d
      const pid = /^(\d+)\n/.exec(out)?.[1]
      if (pid && !started.pid) { started.pid = Number(pid); resolve(started) }
    })
    middle.stdout.on('close', over)
  })
}

// What a terminal's helpers (Investigate, CLI engines) take from that terminal
// rather than from the daemon, which inherited the first terminal's
// environment: where its programs are, and which Claude configuration it uses.
// Nothing else crosses, so no key or token ever does (SPEC #19).
const TERMINAL_ENV = ['PATH', 'CLAUDE_CONFIG_DIR']
const MAX_VALUE = 32_767 // the longest variable Windows allows
// Windows names are case-insensitive: `Path` is PATH.
const isNamed = (key, name, platform) => (platform === 'win32' ? key.toUpperCase() === name : key === name)

// The terminal's own values of those variables, as its bridge sends them (and
// as the daemon takes them back, dropping anything else).
export function terminalEnv({ platform = process.platform, env = process.env } = {}) {
  const picked = {}
  for (const [key, value] of Object.entries(env)) {
    const name = TERMINAL_ENV.find(n => isNamed(key, n, platform))
    if (name && typeof value === 'string' && value.length <= MAX_VALUE) picked[name] = value
  }
  return picked
}

// The environment for a terminal's helper: the daemon's own (`base`), its
// PATH and Claude config folder replaced by the terminal's, or removed where
// the terminal has none. Every spelling of a replaced name goes, so Windows
// never sees two PATHs; the rest (PATHEXT, SystemRoot) stays.
export function helperEnv(terminal, { platform = process.platform, base = process.env } = {}) {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !TERMINAL_ENV.some(n => isNamed(key, n, platform))))
  for (const name of TERMINAL_ENV) if (typeof terminal[name] === 'string') env[name] = terminal[name]
  return env
}
