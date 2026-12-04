// The `apple` Translator: Apple on-device translation through a long-lived
// JSON-lines Swift helper (SPEC: Apple helper). The helper is compiled on first
// use and cached by a hash of its source. One process serves every request; it
// is started again after a crash, stopped after a few idle minutes, and, being
// started through the server's `start`, killed with the server.
//
// Test overrides (the stub helper stands in for Swift on any OS):
//   SIDECHAT_APPLE_HELPER   a helper to run instead of building one (`.mjs` runs on node)
//   SIDECHAT_MACOS_VERSION  the macOS version to assume, or `none` for another OS
//   SIDECHAT_XCODE_SELECT   `ok` or `missing`, instead of running `xcode-select -p`
//   SIDECHAT_APPLE_IDLE_MS  how long an idle helper lives

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { cacheDir, macosVersion } from './platform.mjs'

// TranslationSession(installedSource:target:), the headless session, is
// `@available(macOS 26.0)` in the macOS 27.2 SDK's Translation.swiftinterface.
export const MIN_MACOS = '26.0'
const SOURCE = join(dirname(fileURLToPath(import.meta.url)), 'apple', 'SidechatApple.swift')
const IDLE_MS = 5 * 60_000
const BUILD_TIMEOUT_MS = 300_000
const REQUEST_TIMEOUT_MS = 120_000
const SMART = 'Use Smart for the mirror instead.'

const run = (cmd, args, timeout) =>
  new Promise((resolve, reject) => execFile(cmd, args, { timeout }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout))))
const atLeast = (version, min) => {
  const [a, b] = [version, min].map(v => v.split('.').map(Number))
  return a[0] !== b[0] ? a[0] > b[0] : (a[1] ?? 0) >= (b[1] ?? 0)
}
const languageName = tag => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(tag) } catch { return tag } }
const disabled = (reason, fix) => ({ state: 'disabled', reason, fix })

// `start(command, args, options)` spawns a child the server owns.
export function createApple({ start, log, env = process.env }) {
  const idleMs = Number(env.SIDECHAT_APPLE_IDLE_MS) || IDLE_MS
  let command // Promise<[command, ...args]>, built once
  let child = null
  let idleTimer
  let nextId = 1
  const pending = new Map() // id -> { resolve, reject }

  const helperCommand = () => {
    const stub = env.SIDECHAT_APPLE_HELPER
    if (stub) return Promise.resolve(stub.endsWith('.mjs') ? [process.execPath, stub] : [stub])
    command ??= build().then(path => [path])
    return command
  }

  // Compiles the helper into the cache, named by the hash of its source, so an edit rebuilds it.
  async function build() {
    const dir = cacheDir()
    const hash = createHash('sha256').update(readFileSync(SOURCE)).digest('hex').slice(0, 12)
    const path = join(dir, `sidechat-apple-${hash}`)
    if (existsSync(path)) return path
    mkdirSync(dir, { recursive: true })
    const building = `${path}.${process.pid}.tmp`
    // Through `start`, so a server that exits mid-build takes the compiler with it.
    const compiler = start('xcrun', ['swiftc', '-parse-as-library', '-O', SOURCE, '-o', building], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    compiler.stderr.on('data', d => { stderr += d })
    const timer = setTimeout(() => compiler.kill(), BUILD_TIMEOUT_MS)
    const code = await new Promise(resolve => { compiler.on('exit', resolve); compiler.on('error', err => { stderr += err.message; resolve(-1) }) })
    clearTimeout(timer)
    if (code !== 0) {
      rmSync(building, { force: true })
      command = undefined // the next use tries again
      throw new Error(`the Apple helper did not build: ${(stderr || `swiftc exited ${code}`).trim().split('\n').slice(-3).join(' ')}`)
    }
    renameSync(building, path)
    return path
  }

  function spawnHelper([cmd, ...args]) {
    const proc = start(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    proc.stdin.on('error', () => {}) // a crash shows on `exit`
    // A helper that can't start may never emit `exit`.
    proc.on('error', err => {
      if (child === proc) child = null
      for (const [id, waiter] of pending) if (waiter.proc === proc) { pending.delete(id); waiter.reject(err) }
    })
    createInterface({ input: proc.stdout }).on('line', line => {
      let reply
      try { reply = JSON.parse(line) } catch { return }
      const waiter = pending.get(reply.id)
      if (!waiter) return
      pending.delete(reply.id)
      if (reply.error) waiter.reject(new Error(reply.error))
      else waiter.resolve(reply)
    })
    proc.on('exit', code => {
      if (child === proc) child = null
      for (const [id, waiter] of pending) if (waiter.proc === proc) { pending.delete(id); waiter.reject(Object.assign(new Error(`the Apple helper stopped (${code})`), { crashed: true })) }
    })
    return proc
  }

  // Sends one request, starting the helper if it isn't running. A helper that
  // dies under a request is started again and gets it once more.
  async function request(req, isRetry = false) {
    const cmd = await helperCommand()
    clearTimeout(idleTimer)
    child ??= spawnHelper(cmd)
    const proc = child
    const id = nextId++
    try {
      return await new Promise((resolve, reject) => {
        // A hung helper is stopped, so the next request starts a fresh one.
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error('the Apple helper timed out'))
          if (child === proc) child = null
          proc.kill()
        }, REQUEST_TIMEOUT_MS)
        const settle = fn => v => { clearTimeout(timer); fn(v) }
        pending.set(id, { resolve: settle(resolve), reject: settle(reject), proc })
        proc.stdin.write(`${JSON.stringify({ ...req, id })}\n`)
      })
    } catch (err) {
      if (err.crashed && !isRetry) { log(`${err.message}; starting it again`); return request(req, true) }
      throw err
    } finally {
      clearTimeout(idleTimer)
      if (!pending.size) idleTimer = setTimeout(stop, idleMs).unref()
    }
  }

  // Closing stdin ends the helper's read loop, and so the helper.
  function stop() {
    if (!child || pending.size) return
    log('the Apple helper is idle; stopping it')
    child.stdin.end()
    child = null
  }

  return {
    // Fast eligibility, in the spec's order; nothing Swift runs before `xcode-select -p` passes.
    async check(from, to) {
      const version = env.SIDECHAT_MACOS_VERSION ?? (await macosVersion())
      if (!version || version === 'none') return disabled(`Fast needs macOS ${MIN_MACOS} or later, and this computer isn't a Mac.`, SMART)
      if (!atLeast(version, MIN_MACOS)) return disabled(`Fast needs macOS ${MIN_MACOS} or later; this Mac runs ${version}.`, 'Update macOS, or use Smart for the mirror instead.')
      const tools = env.SIDECHAT_XCODE_SELECT ?? (await run('xcode-select', ['-p'], 10_000).then(() => 'ok', () => 'missing'))
      if (tools !== 'ok') return disabled('Fast needs the Xcode Command Line Tools to build its on-device translator.', 'Run `xcode-select --install`, then reopen sidechat.')
      let status
      try { ({ status } = await request({ op: 'status', from, to })) } catch (err) {
        log(`apple: ${err.message}`)
        return disabled(`Fast's on-device translator didn't start: ${err.message}`, SMART)
      }
      const pair = `${languageName(from)} → ${languageName(to)}`
      if (status === 'installed') return { state: 'ready' }
      if (status === 'supported') return disabled(`The ${pair} language pack isn't downloaded.`, 'Download it in System Settings → General → Language & Region → Translation Languages.')
      return disabled(`Apple on-device translation doesn't support ${pair}.`, SMART)
    },
    // The Translator: translated texts, in order.
    async translate(texts, from, to) {
      if (!texts.length) return []
      return (await request({ op: 'translate', from, to, texts })).texts
    },
  }
}
