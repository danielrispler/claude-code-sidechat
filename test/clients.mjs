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
  const base = { SIDECHAT_RUNTIME: runtime, SIDECHAT_LAUNCHER: join(here, 'recorded-browser.mjs'), SIDECHAT_LAUNCH_LOG: launches, ...env }
  return {
    tmp,
    runtime,
    // The URLs the browser launcher was asked to open, in order.
    launches: () => (existsSync(launches) ? readFileSync(launches, 'utf8').split('\n').filter(Boolean) : []),
    start: async (extra = {}) => {
      const client = await startClient({ ...base, ...extra })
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
export function startClient(env) {
  const parent = spawn(process.execPath, [join(here, 'parent.mjs'), BRIDGE], {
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
