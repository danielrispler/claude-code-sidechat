import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import test from 'node:test'
import { startFakeGemini } from './fake-gemini.mjs'

const gemini = await startFakeGemini()
test.after(() => gemini.close())

const here = new URL('.', import.meta.url).pathname
const SERVER = join(here, '..', 'server', 'server.mjs')

function start(tmp = mkdtempSync(join(tmpdir(), 'sidechat-test-'))) {
  const parent = spawn(process.execPath, [join(here, 'parent.mjs'), SERVER, '--session', 'test-session'], {
    env: { ...process.env, SIDECHAT_GEMINI_URL: gemini.url, GEMINI_API_KEY: 'test-key', SIDECHAT_TMP: tmp, SIDECHAT_CONFIG: join(tmp, 'config') },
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
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home }
  const parent = spawn(process.execPath, [join(here, 'parent.mjs'), SERVER], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    let out = ''
    parent.stdout.on('data', d => { out += d })
    assert.ok(await waitFor(() => /"ready".*\n/.test(out)), 'server is ready')
    const ready = JSON.parse(out.split('\n').find(l => l.includes('"ready"')))
    const headers = { 'x-sidechat-token': ready.token }
    assert.equal((await fetch(`${ready.url}/settings`, { method: 'POST', headers, body: '{"scope":"full"}' })).status, 204)
    assert.ok(existsSync(join(home, '.config', 'sidechat', 'settings.json')), 'settings saved in the sidechat config dir')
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

// An open window: collects every SSE frame as it arrives.
async function openWindow(s) {
  const res = await fetch(`${s.url}/events?t=${s.token}`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; text += decoder.decode(value, { stream: true }) } } catch {} })()
  const frames = () => text.split('\n\n').filter(f => f.startsWith('event:')).map(f => ({ event: f.match(/^event: (.*)/)[1], data: JSON.parse(f.match(/\ndata: (.*)/)[1]) }))
  await waitFor(() => frames().some(f => f.event === 'snapshot'))
  return { frames, snapshot: () => frames().filter(f => f.event === 'snapshot').at(-1).data, close: () => reader.cancel() }
}
const modPost = (s, p, b) => fetch(`${s.url}${p}`, { method: 'POST', headers: { 'x-sidechat-token': s.token }, body: JSON.stringify(b) })
const prompt = (uuid, text) => ({ kind: 'prompt', uuid, index: 0, text })
const reply = (uuid, text) => ({ kind: 'reply', uuid, index: 0, text })

test('auto-mirror translates each live reply block once; the opening load and a re-sent buffer never translate again, and a reload keeps translations', async () => {
  const s = await start()
  try {
    const win = await openWindow(s)
    await modPost(s, '/settings', { autoTranslate: true, autoEngine: 'gemini:gemini-test' })
    const before = gemini.requests.length
    await modPost(s, '/mirror', { session: 'test-session', isOpening: true, blocks: [prompt('p1', 'fix the bug'), reply('r1', 'Looking.')] })
    await modPost(s, '/mirror', { session: 'test-session', blocks: [
      prompt('p2', 'and the test'),
      { kind: 'tool', uuid: 't1', index: 0, toolUseId: 'tu1', tool: 'Bash', input: '{"command":"git status"}' },
      reply('r2', 'The bug is fixed in `server.mjs`.'),
    ] })
    assert.ok(await waitFor(() => win.frames().some(f => f.event === 'block' && f.data.uuid === 'r2' && f.data.translation)), 'the live reply is translated')
    // The buffer is sent again (a second /sidechat): nothing new to translate.
    await modPost(s, '/mirror', { session: 'test-session', isOpening: true, blocks: [prompt('p1', 'fix the bug'), reply('r1', 'Looking.'), prompt('p2', 'and the test'), reply('r2', 'The bug is fixed in `server.mjs`.')] })
    await new Promise(r => setTimeout(r, 200))
    assert.equal(gemini.requests.length, before + 1, 'one translation in all')
    const sent = JSON.stringify(gemini.requests.at(-1).contents)
    assert.match(sent, /The bug is fixed in `server\.mjs`\./)
    assert.doesNotMatch(sent, /git status|fix the bug|Looking/)
    win.close()

    const reloaded = await openWindow(s)
    const blocks = reloaded.snapshot().mirror.blocks
    assert.deepEqual(blocks.map(b => b.uuid), ['p1', 'r1', 'p2', 't1', 'r2'], 'merged without duplicates, in order')
    assert.equal(blocks.find(b => b.uuid === 'r2').translation, 'שלום `code`')
    assert.equal(blocks.find(b => b.uuid === 'r1').translation, undefined, 'the opening load stays untranslated')
    assert.equal(blocks.find(b => b.uuid === 'r1').isEarlier, true)
    reloaded.close()
  } finally { s.parent.kill('SIGKILL') }
})

test('/sidechat new keeps the mirror; a new session id resets it and adds a divider to the Ask thread', async () => {
  const s = await start()
  try {
    const history = [{ kind: 'prompt', text: 'before the mod loaded' }]
    await modPost(s, '/mirror', { session: 'test-session', isOpening: true, history, blocks: [prompt('p1', 'fix the bug')] })
    await modPost(s, '/ask', { question: 'what?', model: 'gemini:gemini-test' })
    await modPost(s, '/reset', {})
    let win = await openWindow(s)
    assert.deepEqual(win.snapshot().mirror.blocks.map(b => b.uuid), ['p1'], 'the mirror outlives a new Ask thread')
    assert.deepEqual(win.snapshot().mirror.history, history, 'earlier turns are kept as read-only history')
    assert.equal(win.snapshot().mirror.history[0].key, undefined, 'history has no dedup key')

    await modPost(s, '/mirror', { session: 'next-session', blocks: [prompt('p1', 'fix the bug')] })
    assert.ok(await waitFor(() => win.snapshot().chat.some(m => m.kind === 'divider')), 'a new-session divider in the Ask thread')
    win.close()
    win = await openWindow(s)
    const { mirror } = win.snapshot()
    assert.deepEqual(mirror.history, [], 'history went with the old session')
    assert.equal(mirror.blocks.length, 1, 'only the new session\'s block')
    assert.match(mirror.blocks[0].key, /^next-session:p1:0:/, 'keyed by the new session')
    win.close()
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
