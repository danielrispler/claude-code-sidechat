// Independently killable terminals for the shared daemon: each client is a fake
// parent (test/parent.mjs, standing in for Claude Code) running the production
// bridge, which discovers or starts the daemon. Every client of one runtime
// folder shares the same recorded browser launcher.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
export const BRIDGE = join(here, '..', 'server', 'bridge.mjs')

// A fresh private runtime folder (kept short: a socket path has a ~100-byte cap)
// and the env every client of it gets.
export function terminals(env = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'sc-'))
  const runtime = join(tmp, 'run')
  const launches = join(tmp, 'launches.txt')
  const started = []
  // The daemon reads its config and keeps its temp folder here, never in the user's own; no test builds the Apple helper.
  const base = {
    SIDECHAT_RUNTIME: runtime, SIDECHAT_LAUNCHER: join(here, 'recorded-browser.mjs'), SIDECHAT_LAUNCH_LOG: launches,
    SIDECHAT_CONFIG: join(tmp, 'config'), SIDECHAT_TMP: tmp, SIDECHAT_MACOS_VERSION: 'none', ...env,
  }
  return {
    tmp,
    runtime,
    // The URLs the browser launcher was asked to open, in order.
    launches: () => (existsSync(launches) ? readFileSync(launches, 'utf8').split('\n').filter(Boolean) : []),
    // `args` go to the bridge, as the mod passes them (--session, --cwd).
    start: async (extra = {}, args = []) => {
      const client = await startClient({ ...base, ...extra }, args)
      started.push(client)
      return client
    },
    // Kills every client, bridge and daemon these terminals started.
    cleanup: () => {
      for (const c of started) {
        c.kill()
        for (const pid of [c.bridgePid, c.result?.pid, c.result?.candidate]) if (pid) try { process.kill(pid, 'SIGKILL') } catch {}
      }
    },
  }
}

// Resolves once the bridge reports `attached` or `failed`, or its parent exits.
export function startClient(env, args = []) {
  const parent = spawn(process.execPath, [join(here, 'parent.mjs'), BRIDGE, ...args], {
    env: Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([, v]) => v !== undefined)),
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const client = { parent, lines: [], kill: () => parent.kill('SIGKILL') }
  let buf = ''
  return new Promise(resolve => {
    parent.stdout.on('data', d => {
      buf += d
      for (const line of buf.split('\n').slice(0, -1)) {
        let m
        try { m = JSON.parse(line) } catch { continue }
        client.lines.push(m)
        if (m.type === 'pid') client.bridgePid = m.pid
        if (m.type === 'attached' || m.type === 'failed') { Object.assign(client, { result: m }); resolve(client) }
      }
      buf = buf.slice(buf.lastIndexOf('\n') + 1)
    })
    parent.on('exit', () => resolve(client))
    setTimeout(() => resolve(client), 10_000).unref()
  })
}

export const isAlive = pid => { try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' } }

// ---- talking to a joined terminal's window server --------------------------
// `c` is a client with its `attached` result.
export const modPost = (c, path, body = {}) =>
  fetch(`${c.result.url}${path}`, { method: 'POST', headers: { 'x-sidechat-token': c.result.token }, body: JSON.stringify(body) })
export const browserPost = (c, cookie, path, tab, body) =>
  fetch(`${c.result.url}${path}${tab ? `?tab=${tab}` : ''}`, { method: 'POST', headers: { cookie, origin: c.result.url }, body: JSON.stringify(body) })

// The browser's cookie, from a launch code the terminal `c` asked for.
export async function cookieOf(c) {
  const url = await (await modPost(c, '/launch-code')).text()
  return (await fetch(url)).headers.get('set-cookie').split(';')[0]
}

// An open window: every SSE frame as it arrives. `tab(id)` is that tab's frames, unwrapped;
// `tabs()` each `tabs` list in order.
export async function openWindow(url, cookie) {
  const res = await fetch(`${url}/events`, { headers: { cookie } })
  if (res.status !== 200) throw Error(`events: HTTP ${res.status}`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; text += decoder.decode(value, { stream: true }) } } catch {} })()
  const frames = () => text.split('\n\n').slice(0, -1).filter(f => f.startsWith('event:')).map(f => ({ event: f.match(/^event: (.*)/)[1], data: JSON.parse(f.match(/\ndata: (.*)/)[1]) }))
  const tab = id => frames().filter(f => f.data?.tab === id).map(f => ({ event: f.event, data: f.data.data }))
  return {
    frames, tab, raw: () => text,
    tabs: () => frames().filter(f => f.event === 'tabs').map(f => f.data),
    snapshot: id => tab(id).filter(f => f.event === 'snapshot').at(-1)?.data,
    close: () => reader.cancel(),
  }
}

export const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 50)) }
  return false
}
