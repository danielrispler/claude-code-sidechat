// Headless DOM tests of the window (SPEC: seam 3): ui.html's own script runs
// against happy-dom, fed the server's SSE events.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Window } from 'happy-dom'

const UI = readFileSync(new URL('../server/ui.html', import.meta.url), 'utf8')

function openUi(snapshot) {
  const window = new Window({ url: 'http://127.0.0.1:1/?t=abc' })
  const { document } = window
  document.write(UI.replace(/<script>[\s\S]*<\/script>/, ''))
  const posts = []
  let events
  class FakeEventSource {
    static CLOSED = 2
    constructor() { events = this; this.on = {} }
    addEventListener(name, fn) { this.on[name] = fn }
  }
  const fetch = async (path, init) => { posts.push([path, JSON.parse(init.body)]); return { ok: true } }
  new Function('document', 'location', 'fetch', 'EventSource', UI.match(/<script>([\s\S]*)<\/script>/)[1])(document, window.location, fetch, FakeEventSource)
  const emit = (name, data) => events.on[name]({ data: JSON.stringify(data) })
  emit('snapshot', {
    chat: [], mirror: { blocks: [], history: [] }, engines: [],
    settings: { language: 'en', style: 'as-written', scope: 'last' },
    target: { code: 'en', name: 'English', dir: 'ltr' },
    languages: [{ code: 'en', native: 'English' }, { code: 'he', native: 'עברית' }, { code: 'es', native: 'Español' }],
    ...snapshot,
  })
  const $ = selector => document.querySelector(selector)
  const change = (selector, value) => { const el = $(selector); el.value = value; el.dispatchEvent(new window.Event('change')) }
  return { window, document, emit, posts, $, change }
}

const CODE = 'Run:\n```\nnpm test\n```'
const SAMPLES = [
  { lang: 'he', dir: 'rtl', question: 'API: מה קרה?', answer: `server.mjs תוקן ב-\`openai.mjs\`.\n\n- Fix ראשון\n\n${CODE}`, english: 'Fixed `openai.mjs`.' },
  { lang: 'es', dir: 'ltr', question: '¿Qué pasó?', answer: `Se arregló \`openai.mjs\`.\n\n${CODE}`, english: 'Fixed `openai.mjs`.' },
]

for (const sample of SAMPLES) {
  test(`${sample.lang}: target-language content is ${sample.dir}, code and English stay LTR`, () => {
    const { lang, dir } = sample
    const ui = openUi({ settings: { language: lang, style: 'as-written' }, target: { code: lang, dir } })
    ui.emit('msg', { id: 'q', kind: 'user', text: sample.question, done: true, lang, dir })
    ui.emit('msg', { id: 'a', kind: 'answer', text: sample.answer, done: true, lang, dir, meta: { engine: 'X', latencyMs: 1, claudeQuota: 0 } })
    ui.emit('block', { key: 'b', kind: 'reply', text: sample.english, translation: sample.answer, lang, dir })
    for (const id of ['m-q', 'm-a', 'm-b']) {
      const body = ui.document.getElementById(id).querySelector('.body')
      assert.equal(body.getAttribute('dir'), dir, id)
      assert.equal(body.getAttribute('lang'), lang, id)
    }
    const code = [...ui.document.querySelectorAll('#log code, #log pre')]
    assert.ok(code.length >= 6)
    for (const el of code) assert.equal(el.getAttribute('dir'), 'ltr', el.outerHTML)
    assert.equal(ui.$('#m-a .foot').getAttribute('dir'), 'ltr')
    for (const el of ui.document.querySelectorAll('#log .tag')) assert.equal(el.closest('[dir="rtl"]'), null, 'labels are English')
    assert.equal(ui.$('#input').getAttribute('dir'), dir)
    assert.equal(ui.document.documentElement.getAttribute('dir'), 'ltr')
  })
}

test('a failed translation shows the English text and the error, left to right', () => {
  const ui = openUi({ target: { code: 'he', dir: 'rtl' } })
  ui.emit('block', { key: 'b', kind: 'reply', text: 'Fixed it.', error: 'rate limited', lang: 'he', dir: 'rtl' })
  const body = ui.$('#m-b .body')
  assert.equal(body.getAttribute('dir'), 'ltr')
  assert.match(body.textContent, /Fixed it\./)
  assert.equal(ui.$('#m-b .error').getAttribute('dir'), 'ltr')
  assert.match(ui.$('#m-b .error').textContent, /rate limited/)
})

test('the language is picked from native names or typed', () => {
  const ui = openUi()
  const options = [...ui.document.querySelectorAll('#language option')].map(o => o.textContent)
  assert.deepEqual(options.slice(0, 3), ['English', 'עברית', 'Español'])
  ui.change('#language', 'he')
  assert.deepEqual(ui.posts.at(-1), ['/settings', { language: 'he' }])
  assert.equal(ui.$('#language-other').hidden, true)
  ui.change('#language', '')
  assert.equal(ui.$('#language-other').hidden, false)
  ui.change('#language-other', 'Klingon')
  assert.deepEqual(ui.posts.at(-1), ['/settings', { language: 'Klingon' }])
  // The server answers with what it made of it; the input box follows.
  ui.emit('settings', { settings: { language: 'he', style: 'as-written' }, target: { code: 'he', dir: 'rtl' } })
  assert.equal(ui.$('#language').value, 'he')
  assert.equal(ui.$('#input').getAttribute('dir'), 'rtl')
})

test('for an unrecognized language the input keeps the direction of the last text written in it', () => {
  const ui = openUi({ target: { name: 'Klingon' } })
  ui.emit('msg', { id: 'a', kind: 'answer', text: 'שלום', done: true, dir: 'rtl' })
  ui.emit('msg', { id: 'd', kind: 'divider', text: 'new session', done: true })
  ui.emit('block', { key: 'b', kind: 'reply', text: 'Hi', translation: 'Hola', lang: 'es', dir: 'ltr' })
  assert.equal(ui.$('#input').getAttribute('dir'), 'rtl')
})

test('a new unrecognized language drops the old direction, and another setting leaves a half-typed language alone', () => {
  const ui = openUi({ settings: { language: 'he', style: 'as-written' }, target: { code: 'he', dir: 'rtl' } })
  ui.emit('settings', { settings: { language: 'zh-TW', style: 'as-written' }, target: { name: 'zh-TW' } })
  assert.equal(ui.$('#input').getAttribute('dir'), 'ltr')
  ui.change('#language', 'he')
  ui.emit('settings', { settings: { language: 'he', style: 'as-written' }, target: { code: 'he', dir: 'rtl' } })
  ui.change('#language', '')
  ui.emit('settings', { settings: { language: 'he', style: 'explain-simply' }, target: { code: 'he', dir: 'rtl' } })
  assert.equal(ui.$('#language-other').hidden, false)
  assert.equal(ui.$('#language').value, '')
})

test('explain simply disables Fast with "Requires Smart"', () => {
  const ui = openUi()
  assert.notEqual(ui.$('#fast').title, 'Requires Smart')
  ui.change('#style', 'explain-simply')
  assert.deepEqual(ui.posts.at(-1), ['/settings', { style: 'explain-simply' }])
  assert.equal(ui.$('#fast').disabled, true)
  assert.equal(ui.$('#fast').title, 'Requires Smart')
  assert.equal(ui.$('#smart').getAttribute('aria-pressed'), 'true')
})

test('Fast is disabled with its reason and fix until it is ready for the target, then picks the Fast mirror', () => {
  const he = { code: 'he', dir: 'rtl' }
  const settings = { language: 'he', style: 'as-written', mirrorMode: 'smart' }
  const ui = openUi({ settings, target: he, fast: { state: 'disabled', target: 'he', reason: 'The English → Hebrew language pack isn\'t downloaded.', fix: 'Download it in System Settings.' } })
  assert.equal(ui.$('#fast').disabled, true)
  assert.match(ui.$('#fast').title, /pack isn't downloaded\. Download it in System Settings/)
  ui.emit('settings', { settings, target: he, fast: { state: 'ready', target: 'he' } })
  assert.equal(ui.$('#fast').disabled, false)
  ui.$('#fast').click()
  assert.deepEqual(ui.posts.at(-1), ['/settings', { mirrorMode: 'fast' }])
  assert.equal(ui.$('#fast').getAttribute('aria-pressed'), 'true')
  assert.equal(ui.$('#smart').getAttribute('aria-pressed'), 'false')
})
