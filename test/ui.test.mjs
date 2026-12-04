// Seam 3: the window's page in a headless DOM. Its script runs against a fake
// event stream and a fetch that records every POST; tests feed it SSE events
// and assert on what a reader would see.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parseHTML } from 'linkedom'

const PAGE = readFileSync(new URL('../server/ui.html', import.meta.url), 'utf8')

function openWindow() {
  const { window, document } = parseHTML(PAGE.replace('__TITLE__', 'sidechat'))
  const posts = []
  const streams = []
  class FakeEventSource {
    static CLOSED = 2
    listeners = {}
    constructor() { streams.push(this) }
    addEventListener(type, f) { (this.listeners[type] ??= []).push(f) }
  }
  const fetch = async (path, init) => { posts.push({ path, body: JSON.parse(init.body) }); return { ok: true } }
  const navigator = { clipboard: { writeText: async () => {} } }
  const script = document.querySelector('script').textContent
  new Function('window', 'document', 'location', 'navigator', 'EventSource', 'fetch', script)(
    window, document, { search: '?t=tok' }, navigator, FakeEventSource, fetch)
  const emit = (type, data) => { for (const f of streams[0].listeners[type] ?? []) f({ data: JSON.stringify(data) }) }
  const log = document.getElementById('log')
  const rows = () => [...log.children].map(el => el.dataset.kind)
  const click = el => el.dispatchEvent(new window.Event('click', { bubbles: true }))
  return { window, document, posts, emit, log, rows, click }
}

const snapshot = ({ blocks = [], chat = [], history = [], title = 'sidechat · repo · main' } = {}) =>
  ({ chat, mirror: { blocks, history }, engines: [], settings: { askEngine: 'claude-fork', smartEngine: 'claude-haiku' }, title })
let n = 0
const block = (kind, fields) => ({ kind, key: `s:${kind}${++n}:0:h`, uuid: `${kind}${n}`, index: 0, seq: n, isEarlier: false, ...fields })
const prompt = text => block('prompt', { text })
const reply = (text, more) => block('reply', { text, ...more })
const tool = (toolUseId, name, input) => block('tool', { toolUseId, tool: name, input })
const result = (toolUseId, more) => block('tool-result', { toolUseId, text: 'ok', isError: false, ...more })
const card = (toolUseId, questions, more) => block('ask', { toolUseId, questions, ...more })
const QUESTIONS = [{ header: 'Storage', question: 'Where should the session be kept?', options: [
  { label: 'Per-port cookie', description: 'Servers never overwrite each other.' },
  { label: 'localStorage', description: 'Simpler, readable by page scripts.' },
] }]

test('a turn reads in order: divider, reply, collapsed tool steps, a side question where it was asked, then the card', () => {
  const w = openWindow()
  const p = prompt('fix the bug')
  const r1 = reply('Looking.')
  const t1 = tool('tu1', 'Read', '{"file_path":"server/server.mjs"}')
  const t2 = tool('tu2', 'Bash', '{"command":"node --test"}')
  const asked = { id: 'q1', seq: ++n, kind: 'user', text: 'why?', done: true }
  const r2 = reply('Fixed.')
  const c = card('tu3', QUESTIONS)
  w.emit('snapshot', snapshot({ blocks: [p, r1, t1, result('tu1'), t2, result('tu2', { isError: true }), r2, c], chat: [asked] }))
  assert.deepEqual(w.rows(), ['prompt', 'reply', 'tools', 'user', 'reply', 'ask'])
  const steps = w.log.querySelector('details.tools')
  assert.equal(steps.hasAttribute('open'), false, 'tool steps start collapsed')
  assert.match(steps.querySelector('summary').textContent, /^2 tool steps · Bash \{"command":"node --test"\}$/)
  assert.equal(steps.querySelectorAll('li').length, 2)
  assert.match(steps.querySelectorAll('li')[1].textContent, /error/)
  assert.match(w.log.querySelector('[data-kind="ask"]').textContent, /waiting: answer in the terminal/)

  w.emit('block', result('tu3'))
  assert.match(w.log.querySelector('[data-kind="ask"]').textContent, /answered in terminal/, 'the card turns answered on its tool result')
})

test('the card shows translated prose with English option labels, and Show Original needs no call', () => {
  const w = openWindow()
  const translation = [{ header: 'אחסון', question: 'איפה לשמור את הסשן?', options: ['שרתים לא דורסים זה את זה.', 'פשוט יותר.'] }]
  const c = card('tu1', QUESTIONS, { translation, via: 'smart' })
  w.emit('snapshot', snapshot({ blocks: [prompt('pick'), c] }))
  const el = w.log.querySelector('[data-kind="ask"]')
  assert.match(el.textContent, /איפה לשמור את הסשן\?/)
  assert.doesNotMatch(el.textContent, /Where should the session be kept\?/)
  const labels = [...el.querySelectorAll('li > strong')]
  assert.deepEqual(labels.map(l => l.textContent), ['Per-port cookie', 'localStorage'])
  assert.ok(labels.every(l => l.getAttribute('dir') === 'ltr'), 'option labels stay English, left to right')
  assert.equal(el.querySelector('[lang="he"]').getAttribute('dir'), 'rtl')

  w.click(el.querySelector('[data-original]'))
  const shown = w.log.querySelector('[data-kind="ask"]')
  assert.match(shown.textContent, /Where should the session be kept\?/)
  assert.equal(w.posts.length, 0)
})

test('Translate and Retry post only when clicked; the retry label follows the mode that translated', () => {
  const w = openWindow()
  const p = prompt('fix the bug')
  const r = reply('Looking.')
  const c = card('tu1', QUESTIONS)
  const done = reply('Fixed.', { translation: 'תוקן.', via: 'smart', meta: { engine: 'Claude Haiku', latencyMs: 900, claudeQuota: 12 } })
  const fast = reply('Tests pass.', { translation: 'הבדיקות עוברות.', via: 'fast' })
  w.emit('snapshot', snapshot({ blocks: [p, r, c, done, fast] }))
  assert.equal(w.posts.length, 0, 'drawing spends nothing')

  w.click(w.log.querySelector('[data-translate]'))
  assert.deepEqual(w.posts, [{ path: '/translate', body: { keys: [p.key, r.key, c.key] } }], 'Translate sends the turn\'s untranslated blocks')

  const retries = [...w.log.querySelectorAll('[data-retry]')]
  assert.deepEqual(retries.map(b => b.textContent), ['Retry', 'Retry with Smart'])
  w.click(retries[1])
  assert.deepEqual(w.posts.at(-1), { path: '/translate', body: { keys: [fast.key], retry: true } })

  for (const x of [p, r, c]) w.emit('block', { ...x, isTranslating: true })
  assert.equal(w.log.querySelector('[data-translate]'), null, 'no second Translate while the turn is translating')
  assert.match(w.log.querySelector('[data-kind="prompt"]').textContent, /Translating…/)
})

test('a turn the buffer joined mid-way gets its Translate on its first reply', () => {
  const w = openWindow()
  const t = tool('tu1', 'Read', '{}')
  const r = reply('Halfway.', { isEarlier: true })
  const c = card('tu2', QUESTIONS, { isEarlier: true })
  w.emit('snapshot', snapshot({ history: [{ kind: 'prompt', text: 'old ask' }], blocks: [t, r, c, prompt('next')] }))
  const buttons = [...w.log.querySelectorAll('[data-translate]')]
  assert.equal(buttons.length, 2, 'one per turn')
  assert.equal(buttons[0].closest('[data-kind]').dataset.kind, 'reply')
  w.click(buttons[0])
  assert.deepEqual(w.posts.at(-1).body, { keys: [r.key, c.key] })
})

test('the card\'s chrome and every action row read left to right', () => {
  const w = openWindow()
  w.emit('snapshot', snapshot({ blocks: [prompt('pick'), card('tu1', QUESTIONS), tool('tu2', 'Bash', 'ls')] }))
  const el = w.log.querySelector('[data-kind="ask"]')
  assert.match(el.className, /\bcard\b/)
  assert.equal(el.querySelector('header').getAttribute('dir'), 'ltr')
  assert.ok([...w.log.querySelectorAll('.actions, details.tools')].every(x => x.getAttribute('dir') === 'ltr'))
})

test('earlier turns are English and read-only', () => {
  const w = openWindow()
  w.emit('snapshot', snapshot({ history: [{ kind: 'prompt', text: 'old ask' }, { kind: 'reply', text: 'old answer' }, { kind: 'tool', text: 'Bash ls' }] }))
  assert.deepEqual(w.rows(), ['prompt', 'reply', 'tools'])
  assert.equal(w.log.querySelector('[data-translate], [data-retry]'), null)
  assert.ok([...w.log.querySelectorAll('[lang="en"]')].every(el => el.getAttribute('dir') === 'ltr'))
})

test('a streaming redraw keeps an opened tool group and a shown original', () => {
  const w = openWindow()
  const t = tool('tu1', 'Read', '{}')
  const r = reply('Looking.', { translation: 'מחפש', via: 'smart' })
  const next = reply('More.', { translation: '', isTranslating: true })
  w.emit('snapshot', snapshot({ blocks: [prompt('go'), t, r, next] }))
  const details = w.log.querySelector('details.tools')
  details.setAttribute('open', '')
  details.dispatchEvent(new w.window.Event('toggle', { bubbles: true }))
  w.click(w.log.querySelector(`[data-original="${r.key}"]`))
  for (const piece of ['ע', 'עו', 'עוד']) w.emit('block', { ...next, translation: piece })
  assert.equal(w.log.querySelector('details.tools').hasAttribute('open'), true)
  const shown = [...w.log.querySelectorAll('[data-kind="reply"]')].map(el => el.querySelector('.body').textContent)
  assert.ok(shown.some(t => t.includes('Looking.') && !t.includes('מחפש')), 'the original stays shown')
  assert.match(w.log.textContent, /עוד/)
})

test('the title follows the server', () => {
  const w = openWindow()
  w.emit('snapshot', snapshot())
  assert.equal(w.document.title, 'sidechat · repo · main')
  w.emit('title', 'sidechat · repo · 1a2b3c4')
  assert.equal(w.document.title, 'sidechat · repo · 1a2b3c4')
  assert.equal(w.document.getElementById('title').textContent, 'sidechat · repo · 1a2b3c4')
})

test('XSS payloads in replies, prompts, tool summaries and AskUserQuestion cards render inert', () => {
  const w = openWindow()
  const X = '<img src=x onerror="globalThis.pwned=1"><script>globalThis.pwned=1</script><a href="javascript:alert(1)" onclick="x()">l</a>'
  const evil = [{ header: X, question: X, options: [{ label: X, description: X }] }]
  w.emit('snapshot', snapshot({
    blocks: [
      prompt(X), reply(X), tool('tu1', X, X), result('tu1'),
      card('tu2', evil), card('tu3', evil, { translation: [{ header: X, question: X, options: [X] }], via: 'smart' }),
      reply('ok', { translation: X, via: 'smart', meta: { engine: X, latencyMs: 1, claudeQuota: 0 } }),
    ],
    chat: [{ id: X, seq: 999, kind: 'answer', text: X, done: true, meta: { engine: X, latencyMs: 1 } }],
    history: [{ kind: 'tool', text: X }, { kind: 'prompt', text: X }],
  }))
  assert.equal(w.log.querySelectorAll('img, script, iframe, object, a[href^="javascript"]').length, 0)
  for (const el of w.log.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) assert.doesNotMatch(name, /^on/i, `<${el.tagName}> has no ${name} handler`)
  }
  assert.ok(w.log.textContent.includes('<img src=x onerror='), 'the payload shows as text')
  assert.equal(globalThis.pwned, undefined)
})
