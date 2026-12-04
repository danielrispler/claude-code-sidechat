import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { startFakeGemini } from './fake-gemini.mjs'
import { configDir, launchCommands, writePrivateFile } from '../server/platform.mjs'

const gemini = await startFakeGemini()
test.after(() => gemini.close())

const here = fileURLToPath(new URL('.', import.meta.url))
const SERVER = join(here, '..', 'server', 'server.mjs')

function start(tmp = mkdtempSync(join(tmpdir(), 'sidechat-test-')), env = {}) {
  const parent = spawn(process.execPath, [join(here, 'parent.mjs'), SERVER, '--session', 'test-session'], {
    env: { ...process.env, SIDECHAT_GEMINI_URL: gemini.url, GEMINI_API_KEY: 'test-key', SIDECHAT_TMP: tmp, SIDECHAT_CONFIG: join(tmp, 'config'), ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return new Promise(resolve => {
    const got = { parent, tmp }
    let buf = ''
    parent.stdout.on('data', d => {
      buf += d
      for (const line of buf.split('\n').slice(0, -1)) {
        const m = JSON.parse(line)
        if (m.type === 'pid') got.pid = m.pid
        if (m.type === 'ready') Object.assign(got, m)
      }
      buf = buf.slice(buf.lastIndexOf('\n') + 1)
      if (got.pid && got.url) resolve(got)
    })
  })
}
const isAlive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const waitFor = async (check, ms = 6000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 100)) }
  return false
}

test('refuses requests without the token', async () => {
  const s = await start()
  try {
    assert.equal((await fetch(`${s.url}/`)).status, 403)
    assert.equal((await fetch(`${s.url}/?t=${s.token}`)).status, 200)
    const rebound = await new Promise(resolve => {
      const u = new URL(s.url)
      http.get({ host: u.hostname, port: u.port, path: `/?t=${s.token}`, headers: { host: 'evil.example' } }, r => { r.resume(); resolve(r.statusCode) })
    })
    assert.equal(rebound, 403, 'a foreign Host header is refused')
  } finally { s.parent.kill('SIGKILL') }
})

test('keeps its settings and temp folder under the sidechat name', async () => {
  const home = mkdtempSync(join(tmpdir(), 'sidechat-test-'))
  // The home, config and temp dirs, under the names each OS reads them from.
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData'), TMPDIR: home, TEMP: home, TMP: home }
  for (const name of ['XDG_CONFIG_HOME', 'SIDECHAT_CONFIG', 'SIDECHAT_TMP']) delete env[name]
  const config = process.platform === 'win32' ? join(home, 'AppData', 'sidechat') : join(home, '.config', 'sidechat')
  const parent = spawn(process.execPath, [join(here, 'parent.mjs'), SERVER], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    let out = ''
    parent.stdout.on('data', d => { out += d })
    assert.ok(await waitFor(() => /"ready".*\n/.test(out)), 'server is ready')
    const ready = JSON.parse(out.split('\n').find(l => l.includes('"ready"')))
    const headers = { 'x-sidechat-token': ready.token }
    assert.equal((await fetch(`${ready.url}/settings`, { method: 'POST', headers, body: '{"scope":"full"}' })).status, 204)
    assert.ok(existsSync(join(config, 'settings.json')), 'settings saved in the sidechat config dir')
    assert.ok(readdirSync(home).some(n => n.startsWith('sidechat-')), 'session folder is named for sidechat')
  } finally { parent.kill('SIGKILL') }
})

test('streams a Gemini answer over SSE, Hebrew intact across chunks, with a zero-Claude-token footer', async () => {
  const s = await start()
  try {
    const post = (p, b) => fetch(`${s.url}${p}`, { method: 'POST', headers: { 'x-sidechat-token': s.token }, body: JSON.stringify(b) })
    await post('/transcript', { messages: [{ role: 'user', text: 'fix the bug', isPrompt: true, tools: [] }, { role: 'assistant', text: 'done', isPrompt: false, tools: [] }] })
    const res = await fetch(`${s.url}/events?t=${s.token}`)
    const reader = res.body.getReader()
    await post('/ask', { question: 'מה קרה?', scope: 'last', model: 'gemini:gemini-test' })
    let text = ''
    const found = await waitFor(async () => {
      const { value } = await reader.read()
      text += new TextDecoder().decode(value)
      return /"done":true[^\n]*"claudeTokens":0/.test(text)
    })
    assert.ok(found, 'a finished answer arrives')
    assert.match(text, /שלום `code`/)
    assert.doesNotMatch(text, /\uFFFD/, 'no broken Hebrew characters')
    await reader.cancel()
  } finally { s.parent.kill('SIGKILL') }
})

test('auto-translate translates the reply text, not the tool calls, while a window is open', async () => {
  const s = await start()
  try {
    const post = (p, b) => fetch(`${s.url}${p}`, { method: 'POST', headers: { 'x-sidechat-token': s.token }, body: JSON.stringify(b) })
    const res = await fetch(`${s.url}/events?t=${s.token}`)
    const reader = res.body.getReader()
    await post('/settings', { autoTranslate: true, autoEngine: 'gemini:gemini-test' })
    await post('/transcript', {
      isTurnEnd: true,
      messages: [
        { role: 'user', text: 'fix the bug', isPrompt: true, tools: [] },
        { role: 'assistant', text: '', isPrompt: false, tools: ['tool Bash {"command":"git status"}'] },
        { role: 'assistant', text: 'The bug is fixed in `server.mjs`.', isPrompt: false, tools: [] },
      ],
    })
    let text = ''
    assert.ok(await waitFor(async () => {
      const { value } = await reader.read()
      text += new TextDecoder().decode(value)
      return /"kind":"mirror"[^\n]*"done":true/.test(text)
    }), 'a finished translation arrives')
    const prompt = JSON.stringify(gemini.requests.at(-1).contents)
    assert.match(prompt, /The bug is fixed in `server\.mjs`\./)
    assert.doesNotMatch(text, /\uFFFD/)
    assert.doesNotMatch(prompt, /git status/)
    assert.doesNotMatch(prompt, /fix the bug/)
    await reader.cancel()
  } finally { s.parent.kill('SIGKILL') }
})

test('UI choices survive a new server (the next session)', async () => {
  const first = await start()
  await fetch(`${first.url}/settings`, { method: 'POST', headers: { 'x-sidechat-token': first.token }, body: JSON.stringify({ autoTranslate: true, qaModel: 'gemini:gemini-test', scope: 'full' }) })
  first.parent.kill('SIGKILL')
  const second = await start(first.tmp)
  try {
    const res = await fetch(`${second.url}/events?t=${second.token}`)
    const reader = res.body.getReader()
    const { value } = await reader.read()
    const snapshot = JSON.parse(new TextDecoder().decode(value).split('data: ')[1])
    assert.equal(snapshot.settings.autoTranslate, true)
    assert.equal(snapshot.settings.qaModel, 'gemini:gemini-test')
    assert.equal(snapshot.settings.scope, 'full')
    await reader.cancel()
  } finally { second.parent.kill('SIGKILL') }
})

test('exits and removes its folder when the parent dies', async () => {
  const s = await start()
  assert.ok(isAlive(s.pid))
  const dir = readdirSync(s.tmp).find(n => n.startsWith('sidechat-'))
  assert.ok(dir, 'session folder exists')
  s.parent.kill('SIGKILL')
  assert.ok(await waitFor(() => !isAlive(s.pid)), 'server exited after its parent died')
  assert.ok(!existsSync(join(s.tmp, dir)), 'session folder removed')
})

test('two quick questions run one after the other', async () => {
  const s = await start()
  try {
    const post = (p, b) => fetch(`${s.url}${p}`, { method: 'POST', headers: { 'x-sidechat-token': s.token }, body: JSON.stringify(b) })
    const before = gemini.requests.length
    await Promise.all([post('/ask', { question: 'one', model: 'gemini:gemini-test' }), post('/ask', { question: 'two', model: 'gemini:gemini-test' })])
    assert.ok(await waitFor(() => gemini.requests.length === before + 2))
    const second = JSON.stringify(gemini.requests.at(-1).contents)
    assert.match(second, /שלום `code`/, 'the second question saw the first answer in its history')
  } finally { s.parent.kill('SIGKILL') }
})

test('exits on POST /shutdown', async () => {
  const s = await start()
  try {
    await fetch(`${s.url}/shutdown`, { method: 'POST', headers: { 'x-sidechat-token': s.token } })
    assert.ok(await waitFor(() => !isAlive(s.pid)), 'server exited')
  } finally { s.parent.kill('SIGKILL') }
})

// A server whose helper (test/tree.mjs) has started a grandchild; resolves once both pids are known.
async function startWithTree(env = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'sidechat-test-'))
  const pidsFile = join(tmp, 'tree.json')
  const s = await start(tmp, { SIDECHAT_STUB_HELPER: join(here, 'tree.mjs'), SIDECHAT_TREE_PIDS: pidsFile, ...env })
  if (!await waitFor(() => existsSync(pidsFile) && readFileSync(pidsFile, 'utf8'))) {
    s.parent.kill('SIGKILL')
    assert.fail('the helper started its grandchild')
  }
  return { ...s, tree: JSON.parse(readFileSync(pidsFile, 'utf8')) }
}

test('/shutdown kills every helper process tree', async () => {
  const s = await startWithTree()
  try {
    await fetch(`${s.url}/shutdown`, { method: 'POST', headers: { 'x-sidechat-token': s.token } })
    assert.ok(await waitFor(() => !isAlive(s.pid)), 'server exited')
    assert.ok(await waitFor(() => !isAlive(s.tree.child) && !isAlive(s.tree.grandchild)), 'no helper or grandchild survives')
  } finally { s.parent.kill('SIGKILL'); for (const pid of Object.values(s.tree ?? {})) try { process.kill(pid, 'SIGKILL') } catch {} }
})

test('exits, killing every helper process tree, when the parent dies and its pipe closes', async () => {
  const s = await startWithTree()
  try {
    s.parent.kill('SIGKILL')
    assert.ok(await waitFor(() => !isAlive(s.pid)), 'server exited')
    assert.ok(await waitFor(() => !isAlive(s.tree.child) && !isAlive(s.tree.grandchild)), 'no helper or grandchild survives')
  } finally { for (const pid of [s.pid, ...Object.values(s.tree)]) try { process.kill(pid, 'SIGKILL') } catch {} }
})

test('/open with a window already connected launches nothing and says where it is', async () => {
  const s = await start()
  try {
    const res = await fetch(`${s.url}/events?t=${s.token}`)
    const reader = res.body.getReader()
    await reader.read()
    const opened = await fetch(`${s.url}/open`, { method: 'POST', headers: { 'x-sidechat-token': s.token } })
    assert.deepEqual(await opened.json(), { state: 'already-open', url: s.url })
    await reader.cancel()
  } finally { s.parent.kill('SIGKILL') }
})

test('the platform adapter opens app windows, then the default browser, per OS', () => {
  const url = 'http://127.0.0.1:5555/?t=abc'
  const argvs = (platform, opts = {}) => launchCommands(url, { platform, ...opts }).map(c => c.argv)
  assert.deepEqual(argvs('darwin'), [
    ['open', '-na', 'Google Chrome', '--args', `--app=${url}`, '--window-size=520,1000'],
    ['open', url],
  ])
  assert.deepEqual(argvs('linux'), [
    ['google-chrome', `--app=${url}`, '--window-size=520,1000'],
    ['chromium', `--app=${url}`, '--window-size=520,1000'],
    ['xdg-open', url],
  ])
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }
  const edgeOnly = p => p === 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  const windows = launchCommands(url, { platform: 'win32', env, exists: edgeOnly })
  assert.deepEqual(windows.map(c => c.argv), [
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', `--app=${url}`, '--window-size=520,1000'],
    ['cmd.exe', '/d', '/c', `start "" "${url}"`],
  ], 'Edge launched directly from its install path, without cmd; cmd start only as the fallback')
  assert.deepEqual(argvs('win32', { env, exists: () => false }), [['cmd.exe', '/d', '/c', `start "" "${url}"`]])
})

test('the platform adapter puts the config dir where each OS keeps it', () => {
  assert.equal(configDir({ platform: 'darwin', env: {}, home: '/Users/me' }), '/Users/me/.config/sidechat')
  assert.equal(configDir({ platform: 'linux', env: {}, home: '/home/me' }), '/home/me/.config/sidechat')
  assert.equal(configDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/xdg' }, home: '/home/me' }), '/xdg/sidechat')
  assert.equal(configDir({ platform: 'win32', env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, home: 'C:\\Users\\me' }), 'C:\\Users\\me\\AppData\\Roaming\\sidechat')
})

test('a key file is readable by its owner only', { skip: process.platform === 'win32' && 'Windows has no chmod: the user profile ACL protects it' }, () => {
  const file = join(mkdtempSync(join(tmpdir(), 'sidechat-test-')), 'keys.json')
  writePrivateFile(file, '{"k":"secret"}')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(readFileSync(file, 'utf8'), '{"k":"secret"}')
})

test('a helper that exits takes its grandchildren with it, while the server runs on', { skip: process.platform === 'win32' && 'Windows cannot reach the grandchildren of an exited helper (SPEC: Further Notes)' }, async () => {
  const s = await startWithTree({ SIDECHAT_TREE_EXIT: '1' })
  try {
    assert.ok(await waitFor(() => !isAlive(s.tree.grandchild)), 'the grandchild of an exited helper is killed')
    assert.ok(isAlive(s.pid), 'the server keeps running')
  } finally { s.parent.kill('SIGKILL'); try { process.kill(s.tree.grandchild, 'SIGKILL') } catch {} }
})
