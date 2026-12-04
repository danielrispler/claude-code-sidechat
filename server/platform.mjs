// The platform adapter: every OS-specific choice lives here, and nothing else
// in sidechat branches on the OS (SPEC: Platform adapter).

import { execFile, spawn } from 'node:child_process'
import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { posix, win32 } from 'node:path'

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
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, path)
}

// The commands that open `url`, tried in order until one starts: app-style
// windows first, then the default browser. `url` never contains `&`, which
// `cmd`'s `start` would treat as a command separator.
export function launchCommands(url, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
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
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return
    await new Promise(resolve => {
      const t = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      t.on('exit', resolve)
      t.on('error', resolve)
    })
    return
  }
  if (!signalGroup(child.pid, 'SIGTERM')) return
  const end = Date.now() + KILL_GRACE_MS
  while (Date.now() < end && signalGroup(child.pid, 0)) await new Promise(r => setTimeout(r, 50))
  signalGroup(child.pid, 'SIGKILL')
}

// Signals a process group; false when no process is left in it.
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); return true } catch { return false }
}
