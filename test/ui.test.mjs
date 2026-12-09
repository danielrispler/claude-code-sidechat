// Headless DOM tests of the window (SPEC: seam 3): ui.html's own script runs
// against happy-dom, fed the server's SSE events.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Window } from 'happy-dom'
import { LANGUAGES, targetOf } from '../server/language.mjs'
import { windowPack } from '../server/packs.mjs'

const UI = readFileSync(new URL('../server/ui.html', import.meta.url), 'utf8')

// `tab` is the tab the launch named; `tabs` the first `tabs` list; `browserLanguages` the browser's language list;
// `storage` stands in for the browser's localStorage: a Storage, or a function that throws as a refusing browser does.
function openUi(snapshot, { tab = 't1', tabs: list = [{ tab: 't1', title: 'sidechat · a' }, { tab: 't2', title: 'sidechat · b' }], browserLanguages = ['en-US'], storage, IntersectionObserver, draftResponse, automaticStatus = 202 } = {}) {
  const window = new Window({ url: 'http://127.0.0.1:1/?code=abc' })
  const { document } = window
  if (IntersectionObserver) window.IntersectionObserver = IntersectionObserver
  if (storage) Object.defineProperty(window, 'localStorage', { configurable: true, get: typeof storage === 'function' ? storage : () => storage })
  document.write(UI.replace(/<script\b[^>]*>[\s\S]*<\/script>/, ''))
  // Each post's path, and the tab it named (`?tab=`) in `tabs`.
  const posts = []
  const tabs = []
  // Every stream the window opened; `emit` feeds the newest, as the launch's tab unless told otherwise.
  const sources = []
  class FakeEventSource {
    static CLOSED = 2
    constructor(url) { sources.push(this); this.url = url; this.on = {} }
    addEventListener(name, fn) { this.on[name] = fn }
    close() { this.closed = true }
  }
  const fetch = async (path, init) => {
    const url = new URL(path, 'http://127.0.0.1:1')
    const body = JSON.parse(init.body)
    posts.push([url.pathname, body])
    tabs.push(url.searchParams.get('tab'))
    if (url.pathname === '/send-draft' && draftResponse) return { ok: true, json: () => draftResponse(body) }
    return { ok: url.pathname !== '/models', status: body.automatic ? automaticStatus : 204, json: async () => ({ estimate: 42, confirmation: 'current' }) }
  }
  // The launch named `tab`, as the server writes it into the page.
  const navigator = { languages: browserLanguages }
  new Function('document', 'location', 'history', 'fetch', 'EventSource', 'navigator', UI.match(/<script\b[^>]*>([\s\S]*)<\/script>/)[1].replaceAll('__TAB__', tab))(document, window.location, window.history, fetch, FakeEventSource, navigator)
  assert.equal(window.location.search, '')
  const emit = (name, data, to = tab) => sources.at(-1).on[name]?.({ data: JSON.stringify(name === 'tabs' || name === 'select' || name === 'hello' ? data : { tab: to, data }) })
  emit('tabs', list)
  emit('snapshot', {
    chat: [], mirror: { blocks: [] }, engines: [],
    settings: { language: 'en', style: 'as-written', scope: 'last' },
    target: { code: 'en', name: 'English', dir: 'ltr' },
    languages: [{ code: 'en', native: 'English' }, { code: 'he', native: 'עברית' }, { code: 'es', native: 'Español' }],
    ...snapshot,
  }, tab)
  const $ = selector => document.querySelector(selector)
  const change = (selector, value) => { const el = $(selector); el.value = value; el.dispatchEvent(new window.Event('change')) }
  return { window, document, emit, posts, tabs, sources, $, change }
}

// A `settings` event carrying a pack of just these strings, as the server sends a window pack.
const relabel = (ui, strings) => ui.emit('settings', { pack: { lang: 'de', dir: 'ltr', strings } })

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
    assert.equal(ui.$('#m-a .foot').closest('[dir]').dir, 'ltr')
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
  assert.equal(ui.$('#m-b .error').closest('[dir]').dir, 'ltr')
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

// What the window saved of its own accord on first open.
test('the top bar opens Mirror and Ask settings, and changing Style saves while the panel stays open', () => {
  const ui = openUi()
  const gear = ui.$('header button[aria-label="Settings"]')
  assert.ok(gear, 'the top bar has a named Settings button')
  for (const id of ['title', 'language', 'language-other', 'fast', 'smart', 'budget']) assert.ok(ui.$(`header #${id}`), id)
  const panel = ui.document.getElementById(gear.getAttribute('aria-controls'))
  assert.ok(panel?.matches('[popover]') && !panel.closest('header'))
  const controls = name => [...panel.querySelectorAll('fieldset')].find(group => group.querySelector('legend').textContent === name)
  const ids = group => [...group.querySelectorAll('input, select, button')].map(el => el.id)
  assert.deepEqual(ids(controls('Mirror')), ['auto', 'style', 'smart-engine'])
  assert.deepEqual(ids(controls('Ask')), ['ask-engine', 'scope-last', 'scope-full'])

  gear.click()
  assert.equal(gear.getAttribute('aria-expanded'), 'true')
  assert.equal(panel.hidden, false)
  ui.change('#style', 'explain-simply')
  assert.deepEqual(ui.posts.at(-1), ['/settings', { style: 'explain-simply' }])
  ui.emit('settings', { settings: { language: 'en', style: 'explain-simply' }, target: { code: 'en', dir: 'ltr' } })
  assert.equal(gear.getAttribute('aria-expanded'), 'true')
})

test('Escape and a click outside dismiss Settings and return focus to its button', () => {
  const ui = openUi()
  const gear = ui.$('header button[aria-label="Settings"]')
  gear.click()
  const style = ui.$('#style')
  style.focus()
  style.dispatchEvent(new ui.window.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
  assert.equal(gear.getAttribute('aria-expanded'), 'false', 'Escape closes Settings')
  assert.equal(ui.document.activeElement, gear)

  gear.click()
  const input = ui.$('#input')
  input.focus()
  input.click()
  assert.equal(gear.getAttribute('aria-expanded'), 'false', 'clicking outside closes Settings')
  assert.equal(ui.document.activeElement, gear)
})

const settingsPosts = ui => ui.posts.filter(([path]) => path === '/settings')

test('on first open, the first non-English browser language becomes the target language, posted once', () => {
  const ui = openUi({ languageChosen: false }, { browserLanguages: ['en-US', 'zh-CN'] })
  assert.deepEqual(settingsPosts(ui), [['/settings', { language: 'zh' }]])
  assert.equal(ui.tabs.at(-1), 't1', 'for the tab the window opened on')
  ui.emit('snapshot', { chat: [], mirror: { blocks: [] }, engines: [], languageChosen: false,
    settings: { language: 'en', style: 'as-written' }, target: { code: 'en', dir: 'ltr' }, languages: [{ code: 'en', native: 'English' }] })
  assert.equal(settingsPosts(ui).length, 1, 'a later snapshot guesses nothing more')
})

test('a saved target language is never overridden by the browser language', () => {
  const ui = openUi({ languageChosen: true }, { browserLanguages: ['zh-CN'] })
  assert.deepEqual(settingsPosts(ui), [])
})

test('an English-only or empty browser language list leaves the target English', () => {
  for (const browserLanguages of [['en-US', 'en-GB', 'en'], []]) {
    const ui = openUi({ languageChosen: false }, { browserLanguages })
    assert.deepEqual(settingsPosts(ui), [], JSON.stringify(browserLanguages))
  }
})

test('a browser language loses its region, except where it decides the Chinese script', () => {
  for (const [browser, language] of [['es-MX', 'es'], ['pt-BR', 'pt'], ['zh-CN', 'zh'], ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-Hant', 'zh-TW']]) {
    const ui = openUi({ languageChosen: false }, { browserLanguages: [browser] })
    assert.deepEqual(settingsPosts(ui), [['/settings', { language }]], browser)
  }
})

test('a browser language the picker does not list is posted as typed', () => {
  const ui = openUi({ languageChosen: false }, { browserLanguages: ['en-US', 'sw-KE'] })
  assert.equal(ui.$('#language option[value="sw"]'), null, 'not in the picker')
  assert.deepEqual(settingsPosts(ui), [['/settings', { language: 'sw' }]])
})

test('New thread posts the browser reset, labels its divider and only offers Cancel once an answer starts', () => {
  const ui = openUi()
  const more = ui.$('button[aria-label="More actions: sidechat · a"]')
  assert.ok(more, 'the selected row has a ⋯ button')
  more.click()
  ui.$('#new-chat').click()
  assert.deepEqual(ui.posts.at(-1), ['/new-chat', {}])
  ui.emit('msg', { id: 'a', kind: 'answer', text: '', done: false, queued: true, seq: 1 })
  ui.emit('msg', { id: 'd', kind: 'divider', text: 'new thread', done: true, seq: 2 })
  assert.equal(ui.$('#m-d .tag').textContent, 'New thread')
  assert.equal(ui.$('#m-a .cancel'), null)
  ui.emit('msg', { id: 'a', kind: 'answer', text: 'working', done: false, seq: 1 })
  assert.ok(ui.$('#m-a .cancel'))
  assert.deepEqual([...ui.document.querySelectorAll('#log .msg')].map(el => el.id), ['m-a', 'm-d'])
})

test('a running answer shows Thinking… until its first text arrives', () => {
  const ui = openUi()
  ui.emit('msg', { id: 'a', kind: 'answer', text: '', done: false, seq: 1 })
  assert.equal(ui.$('#m-a .body').textContent.trim(), 'Thinking…')
  ui.emit('msg', { id: 'a', kind: 'answer', text: 'The first words', done: false, seq: 1 })
  assert.equal(ui.$('#m-a .body').textContent.trim(), 'The first words')
  ui.emit('msg', { id: 'b', kind: 'answer', text: '', done: true, error: 'failed', seq: 2 })
  assert.equal(ui.$('#m-b .body').textContent.trim(), '', 'a finished answer never says Thinking…')
})

test('a narrow top bar can hide the title’s leading "sidechat ·" and its branch, never the only name it has', () => {
  const parts = ui => [...ui.$('#title').childNodes].map(n => [n.className || 'text', n.textContent])
  const two = openUi(undefined, { tabs: [{ tab: 't1', title: 'sidechat · scratch' }] })
  assert.deepEqual(parts(two), [['lead', 'sidechat · '], ['text', 'scratch']])
  const three = openUi(undefined, { tabs: [{ tab: 't1', title: 'sidechat · app · main' }] })
  assert.deepEqual(parts(three), [['lead', 'sidechat · '], ['text', 'app'], ['branch', ' · main']])
})

test('without the Popover API the ⋯ menu stays hidden until a row opens it, and hides again when it closes', () => {
  const w = openSpaces()
  assert.equal(w.$('#row-menu').hidden, true)
  w.more('main #2').click()
  assert.equal(w.$('#row-menu').hidden, false)
  w.key(w.document.activeElement, 'Escape')
  assert.equal(w.$('#row-menu').hidden, true)
})

test('for an unrecognized language the input keeps the direction of the last text written in it', () => {
  const ui = openUi({ target: { name: 'Klingon' } })
  ui.emit('msg', { id: 'a', kind: 'answer', text: 'שלום', done: true, dir: 'rtl' })
  ui.emit('msg', { id: 'd', kind: 'divider', text: 'new session', done: true })
  ui.emit('block', { key: 'b', kind: 'reply', text: 'Hi', translation: 'Hola', lang: 'es', dir: 'ltr' })
  assert.equal(ui.$('#input').getAttribute('dir'), 'rtl')
})

test('a draft follows its first strong character and clearing it restores the target direction', () => {
  const ui = openUi({ settings: { language: 'he', style: 'as-written' }, target: { code: 'he', dir: 'rtl' } })
  const input = ui.$('#input')
  const type = value => {
    input.value = value
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }))
  }

  assert.equal(input.dir, 'rtl')
  type('… ١٢٣ What changed? שלום')
  assert.equal(input.dir, 'ltr')
  type('… שלום What changed?')
  assert.equal(input.dir, 'rtl')
  type('What changed?')
  assert.equal(input.dir, 'ltr')
  type('')
  assert.equal(input.dir, 'rtl')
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
  assert.equal(ui.$('#smart').disabled, true)
})

// ---- the mirror timeline (#10): a Hebrew target, each test feeding its own snapshot
function openWindow() {
  const ui = openUi()
  const log = ui.$('#log')
  return {
    ...ui,
    log,
    get posts() { return ui.posts.map(([path, body]) => ({ path, body })) },
    rows: () => [...log.children].map(el => el.dataset.kind),
    click: el => el.dispatchEvent(new ui.window.Event('click', { bubbles: true })),
  }
}

const snapshot = ({ blocks = [], chat = [], title = 'sidechat · repo · main' } = {}) => ({
  chat, mirror: { blocks }, engines: [{ id: 'api', label: 'API', revision: 'v1' }], title,
  settings: { language: 'he', style: 'as-written', scope: 'last', smartEngine: 'api' }, target: { code: 'he', dir: 'rtl' },
  languages: [{ code: 'en', native: 'English' }, { code: 'he', native: 'עברית' }],
})
const HE = { lang: 'he', dir: 'rtl' }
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

function catchUpSnapshot(blocks, preferences = {}) {
  const s = snapshot({ blocks })
  return { ...s, settings: { ...s.settings, mirrorMode: 'fast', autoTranslate: true, ...preferences },
    fast: { state: 'ready', target: 'he' }, mirrorRoute: { kind: 'free' } }
}
const translationPosts = ui => ui.posts.filter(([path]) => path === '/translate').map(([, body]) => body)
const watched = async ui => {
  ui.emit('hello', { stream: 'reader' })
  await new Promise(resolve => setImmediate(resolve))
}

test('opening Fast catch-up posts only the last three untranslated turns in one automatic request', async () => {
  const [old, a, b, c] = ['Old', 'First', 'Second', 'Third'].map(prompt)
  const r = reply('Answer')
  const done = block('prompt', { text: 'Already read', translation: 'נקרא', translationLanguage: 'he' })
  const busy = block('prompt', { text: 'Queued elsewhere', isTranslating: true })
  const ui = openUi(catchUpSnapshot([old, a, b, c, r, done, busy]))
  assert.deepEqual(translationPosts(ui), [], 'the daemon has yet to acknowledge the watched tab')
  await watched(ui)
  const expected = [{ automatic: true, keys: [a.key, b.key, c.key, r.key] }]
  assert.deepEqual(translationPosts(ui), expected)
  ui.emit('block', { ...a, isTranslating: true })
  ui.emit('block', { ...a, translation: 'א', translationLanguage: 'he' })
  assert.deepEqual(translationPosts(ui), expected, 'redraws do not request another batch')
})

// The observer reports each newly watched row once, as a browser does: the ones on screen are requested.
test('Earlier turns that land after the catch-up started, or after a resume, are requested as they come into view', async () => {
  const s = catchUpSnapshot([])
  const io = intersections()
  const ui = openUi(s, { IntersectionObserver: io.Observer })
  await watched(ui)
  const row = b => ui.document.getElementById('m-' + b.key)
  const earlier = texts => texts.map(text => block('prompt', { text, isEarlier: true }))
  const first = earlier(['Old', 'One'])
  for (const b of first) ui.emit('block', b)
  const live = prompt('Live, translated by the attachment')
  ui.emit('block', live)
  io.change(row(first[1]))()
  io.change(row(live))()
  ui.emit('snapshot', { ...s, boundary: true })
  const resumed = earlier(['Resumed old', 'Resumed new'])
  for (const b of resumed) ui.emit('block', b)
  io.change(row(resumed[0]), false)()
  io.change(row(resumed[1]))()
  assert.deepEqual(translationPosts(ui), [
    { automatic: true, keys: [first[1].key] },
    { automatic: true, keys: [resumed[1].key] },
  ])
})

test('opening with Smart, paid consent, or Auto-mirror off posts no catch-up', async () => {
  for (const [mode, route, auto] of [['smart', 'paid', true], ['smart', 'free', true], ['fast', 'paid', true], ['fast', 'free', false]]) {
    const s = catchUpSnapshot([prompt('Unread')], { mirrorMode: mode, autoTranslate: auto })
    s.mirrorRoute = { kind: route }
    const ui = openUi(s)
    await watched(ui)
    assert.deepEqual(translationPosts(ui), [], [mode, route, auto].join(' '))
  }
})

test('Fast catch-up requests the last three untranslated turns again for each new target language', async () => {
  const [old, a, b, c] = ['Old', 'First', 'Second', 'Third'].map(prompt)
  const s = catchUpSnapshot([old, a, b, c])
  const ui = openUi(s)
  await watched(ui)
  ui.emit('block', { ...a, translation: 'ראשון', translationLanguage: 'he' })
  const target = (language, route) => ui.emit('settings', { settings: { ...s.settings, language, autoTranslate: route === 'free' },
    target: { code: language }, mirrorRoute: { kind: route }, fast: { state: route === 'free' ? 'ready' : 'checking', target: language } })
  const batch = { automatic: true, keys: [a.key, b.key, c.key] }
  target('en', 'free') // pass-through is ready immediately
  assert.deepEqual(translationPosts(ui), [batch, batch])
  target('de', 'checking')
  assert.deepEqual(translationPosts(ui), [batch, batch])
  target('de', 'free')
  target('de', 'free')
  assert.deepEqual(translationPosts(ui), [batch, batch, batch])
})

// happy-dom has no layout. Deliver the visibility changes a browser would report
// for these rows, including callbacks already queued when a redraw happens.
function intersections() {
  const observers = []
  class Observer {
    constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this) }
    observe(el) { this.targets.add(el) }
    unobserve(el) { this.targets.delete(el) }
    disconnect() { this.targets.clear() }
  }
  return { Observer, change(el, isIntersecting = true) {
    const listeners = observers.filter(o => o.targets.has(el))
    return () => listeners.forEach(o => o.callback([{ target: el, isIntersecting }], o))
  } }
}

test('an older turn scrolling into view is requested once across redraws, skipping translated and queued blocks', async () => {
  const older = prompt('Older')
  const r = reply('Older answer')
  const done = prompt('Translated while scrolling')
  const queued = prompt('Queued while scrolling')
  const recent = ['One', 'Two', 'Three'].map(prompt)
  const io = intersections()
  const ui = openUi(catchUpSnapshot([older, r, done, queued, ...recent]), { IntersectionObserver: io.Observer })
  await watched(ui)
  const row = b => ui.document.getElementById('m-' + b.key)
  const enterDone = io.change(row(done))
  const enterQueued = io.change(row(queued))
  ui.emit('block', { ...queued, isTranslating: true })
  ui.emit('block', { ...done, translation: 'סיום', translationLanguage: 'he' })
  enterDone()
  enterQueued()
  io.change(row(older), false)()
  io.change(row(r))()
  io.change(row(older))()
  ui.emit('msg', { kind: 'user', id: 'q', text: 'What changed?', seq: ++n })
  io.change(row(r))()
  assert.deepEqual(translationPosts(ui), [
    { automatic: true, keys: recent.map(b => b.key) },
    { automatic: true, keys: [older.key, r.key] },
  ])
})

test('a queued visibility callback cannot translate in a reconnecting tab', async () => {
  const blocks = ['Old', 'One', 'Two', 'Three'].map(prompt)
  const io = intersections()
  const ui = openUi(catchUpSnapshot(blocks), { IntersectionObserver: io.Observer })
  await watched(ui)
  const enter = io.change(ui.document.getElementById('m-' + blocks[0].key))
  ui.emit('tabs', [{ tab: 't1', title: 'sidechat', state: 'reconnecting' }])
  enter()
  assert.equal(translationPosts(ui).length, 1)
})

test('Translate and Fast catch-up share queued turns before the attachment echoes their blocks', async () => {
  const [older, a, b, c] = ['Older', 'One', 'Two', 'Three'].map(prompt)
  const io = intersections()
  const ui = openUi(catchUpSnapshot([older, a, b, c]), { IntersectionObserver: io.Observer })
  await watched(ui)
  const row = block => ui.document.getElementById('m-' + block.key)
  const enterOlder = io.change(row(older))
  row(older).querySelector('[data-translate]').click()
  enterOlder()
  row(c).querySelector('[data-translate]')?.click()
  assert.deepEqual(translationPosts(ui), [
    { automatic: true, keys: [a.key, b.key, c.key] },
    { engine: { id: 'api', revision: 'v1' }, keys: [older.key] },
  ])
})

test('choosing a new target waits for its free route even if blocks redraw during the settings save', async () => {
  const p = prompt('Unread')
  const s = catchUpSnapshot([p])
  const ui = openUi(s)
  await watched(ui)
  ui.change('#language', 'en')
  ui.emit('block', { ...p, translation: 'נקרא', translationLanguage: 'he' })
  assert.equal(translationPosts(ui).length, 1, 'the displayed free route still belongs to Hebrew')
  ui.emit('settings', { ...s, settings: { ...s.settings, language: 'en' }, target: { code: 'en' } })
  assert.equal(translationPosts(ui).length, 2)
})

test('an explicit Translate queued before the view acknowledgment is skipped by the opening batch', async () => {
  const [a, b, c, d] = ['One', 'Two', 'Three', 'Four'].map(prompt)
  const ui = openUi(catchUpSnapshot([a, b, c, d]))
  ui.document.getElementById('m-' + c.key).querySelector('[data-translate]').click()
  await watched(ui)
  assert.deepEqual(translationPosts(ui), [
    { engine: { id: 'api', revision: 'v1' }, keys: [c.key] },
    { automatic: true, keys: [a.key, b.key, d.key] },
  ])
})

test('a catch-up the attachment ignores leaves manual Translate available', async () => {
  const p = prompt('Unread')
  const ui = openUi(catchUpSnapshot([p]), { automaticStatus: 204 })
  await watched(ui)
  ui.$('[data-translate]')?.click()
  assert.deepEqual(translationPosts(ui), [
    { automatic: true, keys: [p.key] },
    { engine: { id: 'api', revision: 'v1' }, keys: [p.key] },
  ])
})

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
  assert.match(steps.querySelectorAll('li')[1].textContent, /Error/)
  assert.match(w.log.querySelector('[data-kind="ask"]').textContent, /waiting: answer in the terminal/)

  w.emit('block', result('tu3'))
  assert.match(w.log.querySelector('[data-kind="ask"]').textContent, /answered in terminal/, 'the card turns answered on its tool result')
})

test('the card shows translated prose with English option labels, and Show Original needs no call', () => {
  const w = openWindow()
  const translation = [{ header: 'אחסון', question: 'איפה לשמור את הסשן?', options: ['שרתים לא דורסים זה את זה.', 'פשוט יותר.'] }]
  const c = card('tu1', QUESTIONS, { translation, via: 'smart', ...HE })
  w.emit('snapshot', snapshot({ blocks: [prompt('pick'), c] }))
  const el = w.log.querySelector('[data-kind="ask"]')
  assert.match(el.textContent, /איפה לשמור את הסשן\?/)
  assert.doesNotMatch(el.textContent, /Where should the session be kept\?/)
  const labels = [...el.querySelectorAll('li > strong')]
  assert.deepEqual(labels.map(l => l.textContent), ['Per-port cookie', 'localStorage'])
  assert.ok(labels.every(l => l.getAttribute('dir') === 'ltr'), 'option labels stay English, left to right')
  assert.equal(el.querySelector('.body').getAttribute('dir'), 'rtl', 'the translated prose reads right to left')
  assert.equal(el.querySelector('.body').getAttribute('lang'), 'he')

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
  const done = reply('Fixed.', { translation: 'תוקן.', via: 'smart', translationLanguage: 'he', meta: { engine: 'Claude Haiku', latencyMs: 900, claudeQuota: 12 } })
  const fast = reply('Tests pass.', { translation: 'הבדיקות עוברות.', via: 'fast', translationLanguage: 'he' })
  w.emit('snapshot', snapshot({ blocks: [p, r, c, done, fast] }))
  assert.equal(w.posts.length, 0, 'drawing spends nothing')

  w.click(w.log.querySelector('[data-translate]'))
  assert.deepEqual(w.posts, [{ path: '/translate', body: { engine: { id: 'api', revision: 'v1' }, keys: [p.key, r.key, c.key] } }], 'Translate sends the turn\'s untranslated blocks')

  const retries = [...w.log.querySelectorAll('[data-retry]')]
  assert.deepEqual(retries.map(b => b.textContent), ['Retry', 'Retry with Smart'])
  w.click(retries[1])
  assert.deepEqual(w.posts.at(-1), { path: '/translate', body: { engine: { id: 'api', revision: 'v1' }, keys: [fast.key], retry: true } })

  for (const x of [p, r, c]) w.emit('block', { ...x, isTranslating: true })
  assert.equal(w.log.querySelector('[data-translate]'), null, 'no second Translate while the turn is translating')
  assert.match(w.log.querySelector('[data-kind="prompt"]').textContent, /Translating…/)
})

test('Smart batches the next ten untranslated turns newest first, including after a target change', () => {
  const w = openWindow()
  const turns = Array.from({ length: 14 }, (_, i) => block('prompt', { text: `Earlier turn ${i + 1}`, isEarlier: true }))
  const s = snapshot({ blocks: [...turns].reverse() })
  const paid = { kind: 'paid', token: 'smart-route' }
  const smart = { ...s.settings, mirrorMode: 'smart', autoTranslate: true }
  w.emit('snapshot', { ...s, settings: smart, mirrorRoute: paid })

  const batch = () => w.$('#translate-batch:not([hidden])')
  assert.equal(batch()?.textContent, 'Translate next 10 (14 left)')
  assert.ok(w.log.querySelector('[data-translate]'), 'per-turn Translate stays available')
  assert.deepEqual(w.posts, [], 'opening on Smart spends nothing')
  const request = keys => ({ path: '/translate', body: { engine: { id: 'api', revision: 'v1' }, keys } })
  const newest = turns.slice(4).reverse()
  w.click(batch())
  assert.deepEqual(w.posts, [request(newest.map(b => b.key))])

  const land = b => w.emit('block', { ...b, translation: 'תרגום', via: 'smart', translationLanguage: 'he', ...HE })
  newest.forEach(land)
  assert.equal(batch()?.textContent, 'Translate next 4 (4 left)')
  const oldest = turns.slice(0, 4).reverse()
  w.click(batch())
  assert.deepEqual(w.posts, [request(newest.map(b => b.key)), request(oldest.map(b => b.key))])
  oldest.forEach(land)
  assert.equal(batch(), null, 'the button disappears when the backlog is empty')

  const changed = { settings: { ...smart, language: 'es', autoTranslate: false }, target: { code: 'es', dir: 'ltr' }, mirrorRoute: paid }
  w.emit('settings', changed)
  assert.equal(batch()?.textContent, 'Translate next 10 (14 left)', 'old-language turns count with Auto-mirror off')
  assert.equal(w.posts.length, 2, 'switching languages spends nothing')
  w.emit('settings', { ...changed, settings: { ...changed.settings, mirrorMode: 'fast' }, fast: { state: 'ready', target: 'es' }, mirrorRoute: { kind: 'free' } })
  assert.equal(batch(), null, 'a free route has no batch button')
})

test('Retry and Retranslate with… send the selected and the one-message engine respectively', () => {
  const w = openWindow()
  const r = reply('Try again.', { error: 'Failed', via: 'fast' })
  const s = snapshot({ blocks: [r] })
  s.engines.push(
    { id: 'other', label: 'Other API', revision: 'v2' },
    { id: 'claude-fork', label: 'Fork', usesClaudeQuota: true },
    { id: 'claude-haiku', label: 'Haiku', usesClaudeQuota: true },
    { id: 'cli', label: 'My CLI', isAskOnly: true },
  )
  w.emit('snapshot', s)
  w.$('[data-retry]').click()
  const caret = w.$('#log button[aria-haspopup="menu"]')
  assert.equal(caret?.getAttribute('aria-label'), 'Retranslate with…')
  caret.click()
  const menu = w.document.getElementById(caret.getAttribute('aria-controls'))
  assert.equal(menu.getAttribute('role'), 'menu')
  assert.equal(caret.getAttribute('aria-expanded'), 'true')
  const groups = [...menu.querySelectorAll('[role="group"]')]
  assert.deepEqual(groups.map(g => [g.getAttribute('aria-label'), [...g.querySelectorAll('[role="menuitem"]')].map(b => b.textContent)]), [
    ['Your API (no Claude quota)', ['API', 'Other API']], ['Claude (uses Claude quota)', ['Haiku']],
  ])
  groups[0].querySelectorAll('button')[1].click()
  assert.deepEqual(w.posts, [
    { path: '/translate', body: { keys: [r.key], retry: true, engine: { id: 'api', revision: 'v1' } } },
    { path: '/translate', body: { keys: [r.key], retry: true, engine: { id: 'other', revision: 'v2' } } },
  ])
  assert.equal(caret.getAttribute('aria-expanded'), 'false')
  assert.equal(w.$('#smart-engine').value, 'api')
})

test('the keyboard retry menu keeps the focused engine through a card redraw and returns focus on Escape', () => {
  const w = openWindow()
  const key = (el, key) => el.dispatchEvent(new w.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const c = card('q', QUESTIONS, { translation: [{ question: 'איפה?', options: ['כאן', 'שם'] }], via: 'smart' })
  const s = snapshot({ blocks: [c] })
  s.engines.push({ id: 'claude-haiku', label: 'Haiku', usesClaudeQuota: true })
  w.emit('snapshot', s)
  const caret = () => w.$('#log button[aria-haspopup="menu"]')
  const menu = w.document.getElementById(caret().getAttribute('aria-controls'))
  caret().focus()
  key(caret(), 'ArrowDown')
  assert.equal(w.document.activeElement.textContent, 'API')
  key(w.document.activeElement, 'ArrowDown')
  assert.equal(w.document.activeElement.textContent, 'Haiku')
  w.emit('block', result('q'))
  assert.equal(caret().getAttribute('aria-expanded'), 'true')
  assert.equal(w.document.activeElement.textContent, 'Haiku')
  key(w.document.activeElement, 'Escape')
  assert.ok(menu.hidden)
  assert.equal(w.document.activeElement, caret())
  assert.equal(caret().getAttribute('aria-expanded'), 'false')
  assert.deepEqual(w.posts, [])
})

test('an open retry menu follows window label changes and keeps the same engine focused', () => {
  const w = openWindow()
  const r = reply('Done.', { translation: 'תוקן.', via: 'smart' })
  w.emit('snapshot', snapshot({ blocks: [r] }))
  w.$('#log [aria-haspopup="menu"]').click()
  const menu = w.$('[role="menu"][aria-label="Retranslate with…"]')
  menu.querySelector('[role="menuitem"]').focus()
  relabel(w, { retranslateWith: 'Erneut übersetzen mit…', apiGroup: 'Eigene API' })
  assert.match(menu.textContent, /Erneut übersetzen mit…/)
  assert.equal(menu.querySelector('[role="group"]').getAttribute('aria-label'), 'Eigene API')
  assert.equal(w.document.activeElement.textContent, 'API')
})

test('translated prompts and AskUserQuestion cards identify the engine that produced each translation', () => {
  const w = openWindow()
  const p = { ...prompt('Pick one.'), translation: 'בחרו.', via: 'fast', meta: { engine: 'Apple (on device)', latencyMs: 100, claudeQuota: 0 } }
  const c = card('q', QUESTIONS, { translation: [{ question: 'איפה?', options: ['כאן', 'שם'] }], via: 'smart',
    meta: { engine: 'Claude Haiku', latencyMs: 500, claudeQuota: 42 } })
  w.emit('snapshot', snapshot({ blocks: [p, c] }))
  assert.match(w.$('[data-kind="prompt"] .foot')?.textContent ?? '', /Apple \(on device\) · 0\.1s/)
  assert.match(w.$('[data-kind="ask"] .foot')?.textContent ?? '', /Claude Haiku · 0\.5s/)
})

test('after a language switch, a turn translated into the old language shows that translation and a Translate action', () => {
  const w = openWindow()
  const p = block('prompt', { text: 'fix the bug', translation: 'תקן את הבאג', via: 'smart', translationLanguage: 'he', ...HE })
  const r = reply('Fixed.', { translation: 'תוקן.', via: 'smart', translationLanguage: 'he', ...HE })
  w.emit('snapshot', snapshot({ blocks: [p, r] }))
  assert.equal(w.log.querySelector('[data-translate]'), null, 'a turn in the current language has nothing to translate')

  w.emit('settings', { settings: { ...snapshot().settings, language: 'ar' }, target: { code: 'ar', dir: 'rtl' } })
  assert.match(w.log.querySelector('[data-kind="reply"] .body').textContent, /תוקן\./, 'the old translation stays')
  w.click(w.log.querySelector('[data-kind="reply"] [data-original]'))
  assert.match(w.log.querySelector('[data-kind="reply"] .body').textContent, /^Fixed\.$/, 'Show Original shows the English')
  const translate = w.log.querySelector('[data-translate]')
  assert.ok(translate, 'the turn offers Translate into the new language')
  w.click(translate)
  assert.deepEqual(w.posts.at(-1), { path: '/translate', body: { engine: { id: 'api', revision: 'v1' }, keys: [p.key, r.key] } })
})

test('a turn the buffer joined mid-way gets its Translate on its first reply', () => {
  const w = openWindow()
  const t = tool('tu1', 'Read', '{}')
  const r = reply('Halfway.', { isEarlier: true })
  const c = card('tu2', QUESTIONS, { isEarlier: true })
  w.emit('snapshot', snapshot({ blocks: [t, r, c, prompt('next')] }))
  const buttons = [...w.log.querySelectorAll('[data-translate]')]
  assert.equal(buttons.length, 2, 'one per turn')
  assert.equal(buttons[0].closest('[data-kind]').dataset.kind, 'reply')
  w.click(buttons[0])
  assert.deepEqual(w.posts.at(-1).body, { engine: { id: 'api', revision: 'v1' }, keys: [r.key, c.key] })
})

test('the card\'s chrome and every action row read left to right', () => {
  const w = openWindow()
  w.emit('snapshot', snapshot({ blocks: [prompt('pick'), card('tu1', QUESTIONS), tool('tu2', 'Bash', 'ls')] }))
  const el = w.log.querySelector('[data-kind="ask"]')
  assert.match(el.className, /\bcard\b/)
  assert.equal(el.querySelector('header').closest('[dir]').dir, 'ltr')
  assert.ok([...w.log.querySelectorAll('.actions, details.tools')].every(x => x.closest('[dir]').dir === 'ltr'))
})

test('Earlier turns from before Sidechat joined show Translate, Show Original and Copy; their tool entries are tool steps', () => {
  const w = openWindow()
  // As the attachment sends them: keyed blocks with no row uuid, ahead of the buffer.
  const earlier = (kind, place, fields) => ({ kind, key: `s:earlier:${place}:h`, seq: -place, isEarlier: true, isNew: false, ...fields })
  const p = earlier('prompt', 4, { text: 'old ask' })
  const r = earlier('reply', 3, { text: 'old answer' })
  const t = earlier('tool', 2, { tool: 'Bash', input: '{"command":"ls"}' })
  const done = earlier('reply', 1, { text: 'old done', translation: 'ישן', via: 'smart', translationLanguage: 'he', ...HE })
  w.emit('snapshot', snapshot({ blocks: [prompt('in the buffer'), p, r, t, done] }))
  assert.deepEqual(w.rows(), ['prompt', 'reply', 'tools', 'reply', 'prompt'], 'Earlier turns come first')
  assert.equal(w.log.firstElementChild.querySelector('.body').textContent.trim(), 'old ask')
  assert.match(w.log.querySelector('details.tools summary').textContent, /^1 tool step · Bash \{"command":"ls"\}$/)
  const first = w.log.firstElementChild
  assert.ok(first.querySelector('[data-copy]'), 'Copy')
  w.click(first.querySelector('[data-translate]'))
  assert.deepEqual(w.posts.at(-1), { path: '/translate', body: { engine: { id: 'api', revision: 'v1' }, keys: [p.key, r.key] } })
  const translated = w.log.querySelector(`[id="m-${done.key}"]`)
  assert.ok(translated.querySelector('[data-original]'), 'a translated Earlier turn has Show Original')
  assert.ok(translated.querySelector('[data-retry]'))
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
  }))
  assert.equal(w.log.querySelectorAll('img, script, iframe, object, a[href^="javascript"]').length, 0)
  for (const el of w.log.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) assert.doesNotMatch(name, /^on/i, `<${el.tagName}> has no ${name} handler`)
  }
  assert.ok(w.log.textContent.includes('<img src=x onerror='), 'the payload shows as text')
  assert.equal(w.document.querySelectorAll('#profile-editor').length, 1)
  assert.equal(globalThis.pwned, undefined)
})

test('Fast is disabled with its reason and fix until it is ready for the target, then picks the Fast mirror', () => {
  const he = { code: 'he', dir: 'rtl' }
  const settings = { language: 'he', style: 'as-written', mirrorMode: 'smart' }
  const ui = openUi({ settings, target: he, fast: { state: 'disabled', target: 'he', notice: { key: 'fastNeedsDownload', values: { from: 'en', to: 'he' } } } })
  assert.equal(ui.$('#fast').disabled, true)
  assert.match(ui.$('#fast').title, /English → Hebrew language pack isn't downloaded\. Download it in System Settings/)
  ui.emit('settings', { ...hePreferences, fast: { state: 'disabled', target: 'he', notice: { key: 'fastNeedsDownload', values: { from: 'en', to: 'he' } } } })
  assert.match(ui.$('#fast').title, /מאנגלית לעברית/)
  ui.emit('settings', { settings, target: he, pack: hebrewPack, fast: { state: 'ready', target: 'he' },
    smartUsesCredit: true, smartRouteKey: 'shown-smart-engine', mirrorRoute: { kind: 'paid', token: 'shown-smart-engine' } })
  assert.equal(ui.$('#fast').disabled, false)
  ui.$('#fast').click()
  assert.deepEqual(ui.posts.at(-1), ['/settings', { mirrorMode: 'fast' }])
  assert.equal(ui.$('#fast').getAttribute('aria-pressed'), 'true')
  assert.equal(ui.$('#smart').getAttribute('aria-pressed'), 'false')
  assert.match(ui.$('#smart').textContent, /מכסה/)
  ui.$('#smart').click()
  assert.deepEqual(ui.posts.at(-1), ['/settings', { mirrorMode: 'smart', smartRouteKey: 'shown-smart-engine' }])
  assert.equal(ui.$('#smart').disabled, true)
})

test('Smart keeps its whole quota wording as its text and tooltip, so a narrow top bar can shorten it without losing it', () => {
  const settings = { language: 'en', style: 'as-written', mirrorMode: 'smart' }
  const ui = openUi({ settings, smartUsesCredit: true })
  assert.equal(ui.$('#smart').textContent, 'Smart (uses quota or API credit)')
  assert.equal(ui.$('#smart').title, 'Smart (uses quota or API credit)')
  ui.emit('settings', { settings, target: { code: 'en', dir: 'ltr' }, smartUsesCredit: false })
  assert.deepEqual([ui.$('#smart').textContent, ui.$('#smart').title], ['Smart', 'Smart'])
})

test('a Fast block that lost a mask shows English, its error and Retry with Smart', () => {
  const w = openWindow()
  const r = reply('Fixed in `a.ts`.', { error: 'A masked span did not come back.', via: 'fast' })
  w.emit('snapshot', snapshot({ blocks: [prompt('go'), r] }))
  const el = w.log.querySelector('[data-kind="reply"]')
  assert.match(el.textContent, /Fixed in/)
  assert.match(el.textContent, /masked span/)
  const retry = el.querySelector('[data-retry]')
  assert.equal(retry.textContent, 'Retry with Smart')
  w.click(retry)
  assert.deepEqual(w.posts.at(-1), { path: '/translate', body: { engine: { id: 'api', revision: 'v1' }, keys: [r.key], retry: true } })
})

test('a line starting with an inline triple-backtick span keeps the next paragraph outside code', () => {
  const w = openWindow()
  w.emit('snapshot', snapshot({ blocks: [reply('```code```\nRead this.')] }))
  const body = w.log.querySelector('.body')
  assert.ok(!body.querySelector('pre'))
  assert.equal(body.querySelector('code').textContent, 'code')
  assert.match(body.textContent, /Read this\./)
})

function chooseAddEngine(ui, selector) {
  const menu = ui.$(selector)
  assert.equal(menu.options[menu.options.length - 1]?.textContent, 'Add engine…')
  menu.selectedIndex = menu.options.length - 1
  menu.dispatchEvent(new ui.window.Event('change'))
}

test('Add engine opens the dialog from both menus without posting or changing the selected engine', () => {
  const ui = openUi({ settings: { askEngine: 'cli', smartEngine: 'api' }, engines: [
    { id: 'claude-haiku', label: 'Haiku', usesClaudeQuota: true },
    { id: 'cli', label: 'Local CLI', isAskOnly: true },
    { id: 'api', label: 'Local API', revision: 'v1' },
  ] })
  for (const [selector, previous] of [['#ask-engine', 'cli'], ['#smart-engine', 'api']]) {
    assert.equal(ui.$('#profile-editor').open, false)
    assert.equal(ui.$(selector).value, previous)
    chooseAddEngine(ui, selector)
    assert.ok(ui.$('dialog#profile-editor[open]'))
    assert.equal(ui.$(selector).value, previous)
    assert.deepEqual(ui.posts, [])
    ui.$('#close-profile').click()
  }
  assert.equal(ui.$('#profile-editor').open, false)
})

test('profile editor warns for Gemini and accepts a manual model after listing fails', async () => {
  const ui = openUi({ presets: { gemini: 'https://example.test/v1' } })
  chooseAddEngine(ui, '#smart-engine')
  assert.ok(ui.$('dialog#profile-editor[open]'))
  ui.change('#profile-preset', 'gemini')
  assert.equal(ui.$('#profile-url').value, 'https://example.test/v1')
  assert.equal(ui.$('#gemini-warning').hidden, false)
  await ui.$('#list-models').onclick()
  assert.equal(ui.posts.at(-1)[0], '/models')
  assert.equal(ui.$('#profile-status').textContent, 'Type a model ID manually.')
  ui.$('#profile-name').value = 'Translation'
  ui.$('#profile-model').value = 'manual-model'
  ui.$('#profile-key').value = 'new-key'
  await ui.$('#profile-form').onsubmit({ preventDefault() {} })
  const [path, body] = ui.posts.at(-1)
  assert.equal(path, '/profiles')
  assert.equal(body.model, 'manual-model')
  assert.equal(body.key, 'new-key')
  assert.equal(ui.$('#profile-key').value, '')
})

test('edit a saved profile without reading its key and select Ask and Smart independently', async () => {
  const profile = { id: 'api', label: 'Local API', baseUrl: 'http://localhost:11434/v1', model: 'original', revision: 'v1', hasKey: true }
  const ui = openUi({ engines: [profile, { id: 'claude-haiku', label: 'Haiku', usesClaudeQuota: true }] })
  ui.change('#ask-engine', 'claude-haiku')
  ui.change('#smart-engine', 'api')
  assert.deepEqual(ui.posts, [['/settings', { askEngine: 'claude-haiku' }], ['/settings', { smartEngine: 'api' }]])
  chooseAddEngine(ui, '#ask-engine')
  assert.ok(ui.$('dialog#profile-editor[open]'))
  ui.change('#profile-choice', 'api')
  assert.equal(ui.$('#profile-key').value, '')
  assert.match(ui.$('#key-state').textContent, /key saved/i)
  ui.$('#profile-model').value = 'replacement'
  await ui.$('#profile-form').onsubmit({ preventDefault() {} })
  assert.deepEqual(ui.posts.at(-1), ['/profiles', {
    id: 'api', revision: 'v1', baseUrl: profile.baseUrl, label: profile.label, model: 'replacement',
  }])
})

test('restored settings reset both engine selectors and scope after a failed save', () => {
  const settings = { language: 'en', style: 'as-written', askEngine: 'fork', smartEngine: 'hosted', scope: 'last' }
  const ui = openUi({ settings, engines: [
    { id: 'fork', label: 'Fork', hasScope: false }, { id: 'hosted', label: 'Hosted' }, { id: 'local', label: 'Local' },
  ] })
  ui.change('#ask-engine', 'local')
  ui.change('#smart-engine', 'local')
  ui.emit('settings', { settings, target: { code: 'en', dir: 'ltr' } })
  assert.equal(ui.$('#ask-engine').value, 'fork')
  assert.equal(ui.$('#smart-engine').value, 'hosted')
  assert.equal(ui.$('#scope').hidden, true)
})

test('the header warns at 80% of the session’s estimated Claude usage, live and on reload', () => {
  const ui = openUi({ usage: { estimatedBudgetTokens: 1599999 } })
  assert.doesNotMatch(ui.$('header').textContent, /80%/i)
  assert.match(openUi({ usage: { estimatedBudgetTokens: 1600000 } }).$('header').textContent, /80%.*estimate.*this session/i)
  ui.emit('usage', { estimatedBudgetTokens: 1600000 })
  assert.match(ui.$('header').textContent, /80%.*estimate.*this session/i)
  assert.doesNotMatch(ui.$('header').textContent, /server/i, 'the daemon is shared: the budget is the session’s')
})

test('Set up an engine on a budget-denied answer opens the engine dialog', () => {
  const ui = openUi({ settings: { askEngine: 'claude-fork' }, engines: [
    { id: 'claude-fork', label: 'Fork', usesClaudeQuota: true },
  ] })
  ui.emit('msg', { kind: 'answer', id: 'a', text: '', done: true, error: { key: 'claudeBudgetDenied' } })
  const setup = ui.$('#m-a .error button')
  assert.equal(setup?.textContent, 'Set up an engine')
  assert.equal(ui.$('dialog#profile-editor[open]'), null)
  setup.click()
  assert.ok(ui.$('dialog#profile-editor[open]'))
  assert.deepEqual(ui.posts, [])
})

test('a Claude budget denial switches Ask, while Smart opens setup when only a CLI is configured', () => {
  const ui = openUi({ settings: { askEngine: 'claude-fork', smartEngine: 'claude-haiku' }, engines: [
    { id: 'claude-fork', label: 'Fork', usesClaudeQuota: true }, { id: 'claude-haiku', label: 'Haiku', usesClaudeQuota: true },
    { id: 'broken', label: 'Incomplete API', isConfigured: false },
    { id: 'cli', label: 'Local CLI', isAskOnly: true, isConfigured: true },
  ] })
  ui.emit('msg', { kind: 'answer', id: 'a', text: '', done: true, error: { key: 'claudeBudgetDenied' } })
  assert.match(ui.$('#m-a .error').textContent, /Claude.*budget.*Local CLI/i)
  ui.$('#m-a .error button').click()
  assert.deepEqual(ui.posts, [['/settings', { askEngine: 'cli' }]])
  ui.emit('block', { kind: 'reply', key: 'b', text: 'Hello', error: { key: 'claudeBudgetDenied' } })
  ui.$('#m-b .error button').click()
  assert.ok(ui.$('#profile-editor').open)
  assert.equal(ui.posts.length, 1)
})

test('Enter sends an Ask unless Shift is held or an input method is composing', () => {
  const ui = openUi()
  const input = ui.$('#input')
  input.value = 'What changed?'
  const pressEnter = options => input.dispatchEvent(new ui.window.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...options,
  }))

  assert.equal(pressEnter({ shiftKey: true }), true, 'Shift+Enter allows a newline')
  pressEnter({ isComposing: true })
  pressEnter({ keyCode: 229 })
  assert.deepEqual(ui.posts, [])

  assert.equal(pressEnter({}), false, 'Enter prevents a newline when sending')
  assert.deepEqual(ui.posts, [['/ask', { question: 'What changed?', scope: 'last', engine: {} }]])
})

test('Investigate asks for confirmation and safely renders file activity', async () => {
  const ui = openUi()
  const launch = ui.$('#investigate')
  assert.ok(launch)
  ui.$('#input').value = 'Which files?'
  launch.click()
  launch.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(ui.$('#investigate-dialog').open)
  assert.match(ui.$('#investigate-estimate').textContent, /42/)
  assert.equal(ui.posts.length, 1)
  ui.$('#confirm-investigate').click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(ui.posts.at(-1), ['/investigate', { question: 'Which files?', confirmation: 'current' }])
  ui.emit('msg', { id: 'inv', kind: 'answer', text: 'answer', done: true, files: ['<img src=x>'], meta: { engine: 'Investigate', latencyMs: 10 } })
  assert.match(ui.$('#m-inv').textContent, /<img src=x>/)
  assert.match(ui.$('#m-inv').textContent, /last saved turn/)
  assert.equal(ui.$('#m-inv img'), null)
})

// ---- spaces and session tabs (#53): two clones of `app`, one with two sessions on main
const ALPHA = { id: '/w/alpha/app/.git', label: 'app (alpha)' }
const BETA = { id: '/w/beta/app/.git', label: 'app (beta)' }
const entry = (tab, space, label) => ({ tab, title: 'sidechat · app · main', space, label, state: 'live' })
const TABS = [entry('t1', ALPHA, 'main #1'), entry('t2', ALPHA, 'main #2'), entry('t3', BETA, 'main')]
// A window on `TABS` (or `tabs`), launched from `tab`, each tab's snapshot holding one Ask naming it.
function openSpaces({ tab = 't1', tabs = TABS } = {}) {
  const ui = openUi({ chat: [{ id: `q-${tab}`, kind: 'user', text: `asked in ${tab}`, done: true }] }, { tab, tabs })
  for (const t of tabs) if (t.tab !== tab) ui.emit('snapshot', snapshotOf(t.tab), t.tab)
  // The sidebar is one list: each space's heading, then its session tabs' rows.
  const items = () => [...ui.document.querySelector('nav[aria-label="Sessions"]').querySelectorAll('[data-space], [data-tab]')]
  const text = el => el.textContent.replace(/\s+/g, ' ').trim()
  const nameOf = el => (el.querySelector('.name') ?? el).textContent.trim()
  const headings = () => items().filter(el => el.dataset.space !== undefined)
  const selected = () => items().find(el => el.getAttribute('aria-current') === 'true')
  // The rows under the selected tab's heading: what the old tab row showed.
  const group = () => {
    const all = items()
    const at = all.indexOf(selected())
    if (at < 0) return []
    let start = at
    while (start > 0 && all[start].dataset.space === undefined) start--
    const out = []
    for (let i = start + 1; i < all.length && all[i].dataset.space === undefined; i++) out.push(all[i])
    return out
  }
  const headingOf = el => { const all = items(); let i = all.indexOf(el); while (i >= 0 && all[i].dataset.space === undefined) i--; return all[i] }
  const found = (el, what) => { assert.ok(el, `the sidebar has a ${what}`); return el }
  const listOf = which => (which === 'spaces' ? headings() : group())
  return {
    ...ui,
    spaces: () => headings().map(el => el.textContent.trim()), sessions: () => group().map(el => el.textContent.trim()),
    space: () => (selected() ? nameOf(headingOf(selected())) : undefined), session: () => selected()?.textContent.trim(),
    shown: () => [...ui.document.querySelectorAll('#log .msg.user .body')].map(el => el.textContent.trim()),
    heading: name => found(headings().find(el => nameOf(el) === name), `heading ${name}`),
    row: name => found(items().find(el => el.dataset.space === undefined && nameOf(el) === name), `row ${name}`),
    // The ⋯ button that opens the shared row menu for the row named `name`.
    more: name => found([...ui.document.querySelectorAll('button[aria-haspopup="menu"]')].find(el => /^More actions: (.* · )?(.*)$/.exec(el.getAttribute('aria-label') ?? '')?.[2] === name), `⋯ button for ${name}`),
    // Each item's whole text, markers included: what a screen reader names it.
    read: which => listOf(which).map(text),
    key: (el, key) => el.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true })),
  }
}
const snapshotOf = tab => ({
  chat: [{ id: `q-${tab}`, kind: 'user', text: `asked in ${tab}`, done: true }], mirror: { blocks: [] }, engines: [],
  settings: { language: 'en', style: 'as-written', scope: 'last' }, target: { code: 'en', dir: 'ltr' },
  languages: [{ code: 'en', native: 'English' }], title: 'sidechat · app · main',
})

test('the sidebar lists every space as a heading with its session tabs as rows under it, in one named list; clicking switches the shown tab and title, and a space remembers its tab', () => {
  const w = openSpaces()
  const lists = w.document.querySelectorAll('nav')
  assert.equal(lists.length, 1, 'one list: the top tab row is gone')
  assert.equal(lists[0].getAttribute('aria-label'), 'Sessions')
  assert.deepEqual([...lists[0].querySelectorAll('[data-space], [data-tab]')].map(el => el.textContent.trim()), ['app (alpha)', 'main #1', 'main #2', 'app (beta)', 'main'])
  assert.deepEqual(w.spaces(), ['app (alpha)', 'app (beta)'])
  assert.deepEqual(w.sessions(), ['main #1', 'main #2'])
  assert.deepEqual([w.space(), w.session()], ['app (alpha)', 'main #1'])
  assert.deepEqual(w.shown(), ['asked in t1'])
  assert.equal(w.document.title, 'sidechat · app (alpha) · main #1')

  w.row('main #2').click()
  assert.equal(w.session(), 'main #2')
  assert.deepEqual(w.shown(), ['asked in t2'])
  assert.equal(w.document.title, 'sidechat · app (alpha) · main #2')
  w.row('main').click()
  assert.deepEqual([w.space(), w.sessions(), w.session()], ['app (beta)', ['main'], 'main'])
  assert.deepEqual(w.shown(), ['asked in t3'])
  assert.equal(w.document.title, 'sidechat · app (beta) · main')
  w.heading('app (alpha)').click()
  assert.equal(w.session(), 'main #2', 'the heading selects the tab last selected in its space')
  assert.deepEqual(w.shown(), ['asked in t2'])
})

test('a space heading is a heading holding a button, never a tab left unselected, and the shown session\'s row is marked current', () => {
  const w = openSpaces()
  const list = w.$('nav[aria-label="Sessions"]')
  assert.equal(list.querySelector('[role="tab"], [role="tablist"], [aria-selected]')?.outerHTML, undefined, 'no tab roles: a heading is not a tab')
  const heading = w.heading('app (beta)')
  assert.equal(heading.tagName, 'BUTTON')
  assert.equal(heading.parentElement.tagName, 'H2')
  const current = () => [...list.querySelectorAll('[aria-current="true"]')].map(el => el.querySelector('.name').textContent)
  assert.deepEqual(current(), ['main #1'])
  heading.click()
  assert.deepEqual(current(), ['main'], 'the heading selects its space\'s tab, which is marked current')
  assert.equal(heading.hasAttribute('aria-current'), false)
})

test('a tab whose space is not known yet stands alone as its own group, named by its title', () => {
  const w = openSpaces({ tabs: [entry('t1', ALPHA, 'main #1'), { tab: 't9', title: 'sidechat · scratch', state: 'live' }] })
  assert.deepEqual(w.spaces(), ['app (alpha)', 'sidechat · scratch'])
  w.row('sidechat · scratch').click()
  assert.deepEqual([w.space(), w.sessions()], ['sidechat · scratch', ['sidechat · scratch']])
})

test('activity in another tab or a newly joined tab never changes the selection, while a terminal\'s /sidechat selects its tab and space', () => {
  const w = openSpaces()
  w.emit('msg', { id: 'b1', kind: 'user', text: 'busy in t3', done: true }, 't3')
  w.emit('block', { key: 'k', kind: 'reply', text: 'reply in t2', seq: 1 }, 't2')
  w.emit('title', 'sidechat · app · other', 't2')
  w.emit('tabs', [...TABS, entry('t4', BETA, 'feature')])
  w.emit('snapshot', snapshotOf('t4'), 't4')
  assert.deepEqual([w.space(), w.session()], ['app (alpha)', 'main #1'])
  assert.deepEqual(w.shown(), ['asked in t1'])
  assert.doesNotMatch(w.$('#log').textContent, /reply in t2|busy in t3/)
  assert.equal(w.document.title, 'sidechat · app (alpha) · main #1')

  w.emit('select', { tab: 't3' })
  assert.deepEqual([w.space(), w.sessions(), w.session()], ['app (beta)', ['main', 'feature'], 'main'])
  assert.deepEqual(w.shown(), ['asked in t3', 'busy in t3'], 'what happened there meanwhile is in its tab')
  w.heading('app (alpha)').click()
  w.row('main #2').click()
  assert.match(w.$('#log').textContent, /reply in t2/)
  assert.equal(w.sources.length, 1, 'one stream all along')
})

test('each tab keeps its unsent draft and scroll position across switches', () => {
  const w = openSpaces()
  const log = w.$('#log')
  Object.defineProperty(log, 'scrollHeight', { value: 1000 })
  Object.defineProperty(log, 'clientHeight', { value: 100 })
  w.$('#input').value = 'half a question for t1'
  log.scrollTop = 40
  w.row('main #2').click()
  assert.equal(w.$('#input').value, '', 'a fresh tab has no draft')
  assert.equal(log.scrollTop, 1000, 'and starts at the newest')
  w.$('#input').value = 'draft for t2'
  log.scrollTop = 300
  w.heading('app (beta)').click()
  w.heading('app (alpha)').click()
  assert.deepEqual([w.$('#input').value, log.scrollTop], ['draft for t2', 300])
  w.row('main #1').click()
  assert.deepEqual([w.$('#input').value, log.scrollTop], ['half a question for t1', 40])
})

test('the sidebar works from the keyboard: Up and Down move through headings and rows and select what they land on, Home and End go to the ends, and only the selected row is a Tab stop', () => {
  const w = openSpaces({ tabs: [...TABS, entry('t4', ALPHA, 'feature')] })
  // Every Tab stop in the session list, by name: only the selected row is one.
  const stops = () => [...w.$('nav[aria-label="Sessions"]').querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter(el => el.getAttribute('tabindex') !== '-1').map(el => el.getAttribute('aria-label') ?? el.textContent.trim())
  assert.deepEqual(stops(), ['main #1'])
  w.row('main #1').focus()
  w.key(w.document.activeElement, 'ArrowDown')
  assert.equal(w.session(), 'main #2')
  assert.equal(w.document.activeElement.textContent, 'main #2')
  assert.deepEqual(stops(), ['main #2'])
  w.key(w.document.activeElement, 'ArrowDown')
  w.key(w.document.activeElement, 'ArrowDown')
  assert.deepEqual([w.space(), w.session()], ['app (beta)', 'main'], 'a heading selects its space\'s tab')
  assert.equal(w.document.activeElement.textContent, 'app (beta)', 'focus stays on the heading')
  assert.deepEqual(w.shown(), ['asked in t3'])
  w.key(w.document.activeElement, 'ArrowUp')
  assert.deepEqual([w.session(), w.document.activeElement.textContent], ['feature', 'feature'])
  assert.deepEqual(w.shown(), ['asked in t4'])
  w.key(w.document.activeElement, 'End')
  assert.deepEqual([w.session(), w.document.activeElement.textContent], ['main', 'main'])
  w.key(w.document.activeElement, 'ArrowDown')
  assert.deepEqual([w.space(), w.session()], ['app (alpha)', 'feature'], 'wraps around to the first heading, which selects its space\'s last tab')
  assert.equal(w.document.activeElement.textContent, 'app (alpha)')
  w.key(w.document.activeElement, 'ArrowUp')
  assert.equal(w.session(), 'main', 'and back')
  w.key(w.document.activeElement, 'Home')
  assert.deepEqual([w.session(), w.document.activeElement.textContent], ['feature', 'app (alpha)'])
})

// The sidebar's edge: a separator named for what it resizes, its width in aria-valuenow.
const sidebarEdge = ui => {
  const edge = ui.$('#sidebar [role="separator"]')
  assert.ok(edge, 'the sidebar has a separator on its edge')
  const press = (key, init = {}) => edge.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  return { edge, press, width: () => Number(edge.getAttribute('aria-valuenow')) }
}

test('the sidebar edge resizes from the keyboard within 180–440px, double-click restores 248px, and a reopened window keeps the width', () => {
  const ui = openUi()
  const { edge, press, width } = sidebarEdge(ui)
  assert.equal(edge.getAttribute('aria-label'), 'Resize sidebar')
  assert.equal(edge.getAttribute('aria-orientation'), 'vertical')
  assert.equal(edge.tabIndex, 0, 'the edge is focusable')
  assert.deepEqual([edge.getAttribute('aria-valuemin'), edge.getAttribute('aria-valuemax'), width()], ['180', '440', 248])
  press('ArrowRight')
  assert.equal(width(), 264)
  press('ArrowRight', { shiftKey: true })
  assert.equal(width(), 328)
  press('ArrowLeft')
  assert.equal(width(), 312)
  press('End')
  assert.equal(width(), 440)
  press('ArrowRight', { shiftKey: true })
  assert.equal(width(), 440, 'never wider than 440px')
  press('Home')
  assert.equal(width(), 180)
  press('ArrowLeft')
  assert.equal(width(), 180, 'never narrower than 180px')
  edge.dispatchEvent(new ui.window.MouseEvent('dblclick', { bubbles: true }))
  assert.equal(width(), 248)
  press('ArrowRight')

  const reopened = sidebarEdge(openUi(undefined, { storage: ui.window.localStorage }))
  assert.equal(reopened.width(), 264, 'this browser remembers the width')
})

test('dragging the sidebar edge resizes it within its limits, and the width holds once the pointer lets go', () => {
  const ui = openUi()
  const { edge, width } = sidebarEdge(ui)
  const pointer = (type, clientX) => edge.dispatchEvent(new ui.window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX }))
  pointer('pointerdown', 248)
  pointer('pointermove', 300)
  assert.equal(width(), 300)
  pointer('pointermove', 900)
  assert.equal(width(), 440)
  pointer('pointermove', 0)
  assert.equal(width(), 180)
  pointer('pointermove', 280)
  pointer('pointerup', 280)
  pointer('pointermove', 400)
  assert.equal(width(), 280, 'a move after letting go changes nothing')
})

test('a drag that loses its pointer capture stops, so later moves over the edge change nothing', () => {
  const ui = openUi()
  const { edge, width } = sidebarEdge(ui)
  const pointer = (type, clientX) => edge.dispatchEvent(new ui.window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX }))
  pointer('pointerdown', 248)
  pointer('pointermove', 300)
  pointer('lostpointercapture', 300)
  pointer('pointermove', 400)
  assert.equal(width(), 300)
})

test('a browser that refuses storage still renders the window, and the sidebar edge still resizes at the default width', () => {
  const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError') }
  const ui = openUi(undefined, { tabs: TABS, storage: refuse })
  const broken = { getItem: refuse, setItem: refuse, removeItem: refuse }
  for (const w of [ui, openUi(undefined, { tabs: TABS, storage: broken })]) {
    assert.equal(w.document.title, 'sidechat · app (alpha) · main #1')
    assert.equal(w.document.querySelectorAll('nav[aria-label="Sessions"] button[data-space], nav[aria-label="Sessions"] button[data-tab]').length, 5)
    const { press, width } = sidebarEdge(w)
    assert.equal(width(), 248)
    press('ArrowRight')
    assert.equal(width(), 264)
  }
})

test('in a narrow window the sidebar opens as a drawer from the top bar, and closes on Escape, a click outside, or choosing a session', () => {
  const w = openSpaces()
  const menu = w.$('header button[aria-label="Show sessions"]')
  assert.ok(menu, 'the top bar has a named menu button')
  const drawer = w.document.getElementById(menu.getAttribute('aria-controls'))
  const isOpen = () => drawer.open && !!drawer.querySelector('nav[aria-label="Sessions"]')
  assert.equal(drawer?.open, false)

  menu.click()
  assert.ok(isOpen(), 'the drawer holds the session list')
  w.more('main #2').click()
  w.key(w.document.activeElement, 'Escape')
  assert.ok(isOpen(), 'Escape first closes the ⋯ menu')
  w.key(w.row('main #1'), 'Escape')
  assert.equal(drawer.open, false)
  assert.equal(w.document.querySelectorAll('#sidebar nav[aria-label="Sessions"]').length, 1, 'the list is back in the sidebar')

  menu.click()
  drawer.dispatchEvent(new w.window.MouseEvent('click', { bubbles: true }))
  assert.equal(drawer.open, false, 'a click on the backdrop closes it')

  menu.click()
  drawer.querySelector('nav[aria-label="Sessions"]').dispatchEvent(new w.window.MouseEvent('click', { bubbles: true }))
  assert.ok(isOpen(), 'a click inside, between rows, leaves it open')
  w.row('main #2').click()
  assert.equal(drawer.open, false)
  assert.deepEqual([w.session(), w.shown()], ['main #2', ['asked in t2']])
})

test('moving the session list into or out of the drawer closes an open ⋯ menu, so the next ⋯ click opens it again', () => {
  const w = openSpaces()
  const menu = w.$('header button[aria-label="Show sessions"]')
  const drawer = w.document.getElementById(menu.getAttribute('aria-controls'))
  w.more('main #2').click()
  menu.click()
  assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'false', 'opening the drawer')
  w.more('main #2').click()
  drawer.dispatchEvent(new w.window.MouseEvent('click', { bubbles: true }))
  assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'false', 'closing the drawer')
  w.more('main #2').click()
  assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'true')
})

test('when the selected tab leaves, its nearest sibling is selected; an emptied space disappears and the nearest space takes over, with no new stream', () => {
  const three = [entry('t1', ALPHA, 'main #1'), entry('t2', ALPHA, 'main #2'), entry('t5', ALPHA, 'feature'), entry('t3', BETA, 'main')]
  const w = openSpaces({ tab: 't2', tabs: three })
  assert.equal(w.session(), 'main #2', 'the launch named t2')
  w.emit('tabs', three.filter(e => e.tab !== 't2'))
  assert.equal(w.session(), 'feature', 'the next sibling')
  w.emit('tabs', [three[0], three[3]])
  assert.equal(w.session(), 'main #1', 'else the previous one')
  w.emit('tabs', [three[3]])
  assert.deepEqual([w.spaces(), w.space(), w.session()], [['app (beta)'], 'app (beta)', 'main'])
  assert.deepEqual(w.shown(), ['asked in t3'])
  w.emit('tabs', [])
  assert.deepEqual([w.spaces(), w.sessions()], [[], []])
  assert.equal(w.sources.length, 1)
})

test('a window reopened from B shows every tab and selects B', () => {
  const w = openSpaces({ tab: 't3' })
  assert.deepEqual([w.spaces(), w.space(), w.session()], [['app (alpha)', 'app (beta)'], 'app (beta)', 'main'])
  assert.deepEqual(w.shown(), ['asked in t3'])
})

test('writes name the selected tab, and an Ask or Investigate started in one tab finishes there after a switch, leaving the other tab\'s draft alone', async () => {
  const w = openSpaces({ tab: 't1' })
  w.$('#input').value = 'question in t1'
  w.$('#ask-action').click()
  w.row('main #2').click()
  w.$('#input').value = 'draft in t2'
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual([w.posts.at(-1)[0], w.tabs.at(-1)], ['/ask', 't1'])
  assert.equal(w.$('#input').value, 'draft in t2')
  w.change('#style', 'explain-simply')
  assert.deepEqual([w.posts.at(-1), w.tabs.at(-1)], [['/settings', { style: 'explain-simply' }], 't2'])
  w.row('main #1').click()
  assert.equal(w.$('#input').value, '', 'the sent question left t1\'s draft')

  w.$('#input').value = 'which files?'
  w.$('#investigate').click()
  await new Promise(r => setTimeout(r, 0))
  w.emit('select', { tab: 't3' })
  w.$('#confirm-investigate').click()
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual([w.posts.at(-1), w.tabs.at(-1)], [['/investigate', { question: 'which files?', confirmation: 'current' }], 't1'])
})

test('the budget warning follows the selected tab\'s usage', () => {
  const w = openSpaces()
  w.emit('usage', { estimatedBudgetTokens: 1_700_000 }, 't2')
  assert.equal(w.$('#budget').textContent, '', "t2's usage is not t1's")
  w.row('main #2').click()
  assert.match(w.$('#budget').textContent, /80%/)
  w.row('main #1').click()
  assert.equal(w.$('#budget').textContent, '')
})

// ---- unread activity and pending questions (#59)
const live = (kind, fields) => block(kind, { isNew: true, ...fields })

test('a new reply in another tab marks that tab and its space unread in their names, and selecting the tab clears it', () => {
  const w = openSpaces()
  w.emit('block', live('reply', { text: 'done in t3' }), 't3')
  assert.deepEqual(w.read('spaces'), ['app (alpha)', 'app (beta) new'])
  w.heading('app (beta)').click()
  assert.deepEqual(w.read('tabs'), ['main'], 'the newest activity is in view')
  assert.deepEqual(w.read('spaces'), ['app (alpha)', 'app (beta)'])
})

test('a reader scrolled back in the selected tab keeps their place, and the tab stays unread until they scroll to the newest', () => {
  const w = openSpaces()
  const log = w.$('#log')
  let height = 1000
  Object.defineProperty(log, 'scrollHeight', { get: () => height })
  Object.defineProperty(log, 'clientHeight', { value: 100 })
  log.scrollTop = 200
  height = 1400
  w.emit('block', live('reply', { text: 'more in t1' }))
  assert.equal(log.scrollTop, 200, 'the reader stays where they were')
  assert.deepEqual(w.read('tabs'), ['main #1 new', 'main #2'])
  assert.deepEqual(w.read('spaces'), ['app (alpha) new', 'app (beta)'])
  log.scrollTop = 1300
  log.dispatchEvent(new w.window.Event('scroll'))
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2'])
  assert.deepEqual(w.read('spaces'), ['app (alpha)', 'app (beta)'])
})

test('activity in the selected tab while the window is hidden stays unread until the window is visible again; losing focus alone changes nothing', () => {
  const w = openSpaces()
  let state = 'hidden'
  Object.defineProperty(w.document, 'visibilityState', { get: () => state, configurable: true })
  w.document.dispatchEvent(new w.window.Event('visibilitychange'))
  w.emit('block', live('prompt', { text: 'next step' }))
  assert.deepEqual(w.read('tabs'), ['main #1 new', 'main #2'])
  state = 'visible'
  w.document.dispatchEvent(new w.window.Event('visibilitychange'))
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2'])

  w.window.dispatchEvent(new w.window.Event('blur'))
  w.emit('block', live('reply', { text: 'answered while unfocused' }))
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2'], 'visible but unfocused still counts as read')
})

test('an Ask answer arriving in a tab the reader left marks it unread; the question itself and its queued placeholder do not', () => {
  const w = openSpaces()
  w.emit('msg', { id: 'q', kind: 'user', text: 'why?', done: true, seq: 1 }, 't2')
  w.emit('msg', { id: 'a', kind: 'answer', text: '', done: false, queued: true, seq: 2 }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2'])
  w.emit('msg', { id: 'a', kind: 'answer', text: 'Because', done: false, seq: 2 }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new'])
  w.row('main #2').click()
  w.row('main #1').click()
  w.emit('msg', { id: 'a', kind: 'answer', text: 'Because', done: false, seq: 2, activity: 'server/app.mjs' }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2'], 'a re-sent answer with nothing new to read is quiet')
  w.emit('msg', { id: 'a', kind: 'answer', text: 'Because', done: true, seq: 2, meta: { engine: 'X', latencyMs: 1 } }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new'], 'the finished answer is')
})

test('each waiting question card counts on its tab and space apart from unread; reading leaves it, and only its terminal answer clears it', () => {
  const w = openSpaces()
  w.emit('block', live('ask', { toolUseId: 'u1', questions: QUESTIONS }), 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'])
  w.row('main #2').click()
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 1 question'], 'reading the card leaves the decision outstanding')
  w.row('main #1').click()
  w.emit('block', live('ask', { toolUseId: 'u2', questions: QUESTIONS }), 't2')
  w.emit('block', live('ask', { toolUseId: 'u3', questions: QUESTIONS }), 't3')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 2 questions'])
  assert.deepEqual(w.read('spaces'), ['app (alpha) new 2 questions', 'app (beta) new 1 question'])
  w.emit('block', live('tool-result', { toolUseId: 'u1', text: 'Per-port cookie' }), 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'], 'the answer to one card clears that card only')
  w.emit('block', live('tool-result', { toolUseId: 'u3', text: 'localStorage' }), 't3')
  assert.deepEqual(w.read('spaces'), ['app (alpha) new 1 question', 'app (beta) new'], 'unread stays when the question clears')
})

test('a clear or resume clears the tab\'s unread and question markers, and a tab that ends takes its markers off its space', () => {
  const w = openSpaces()
  w.emit('block', live('ask', { toolUseId: 'u1', questions: QUESTIONS }), 't2')
  w.emit('block', live('reply', { text: 'busy' }), 't1')
  w.emit('block', live('ask', { toolUseId: 'u2', questions: QUESTIONS }), 't1')
  w.$('#log').scrollTop = 0
  assert.deepEqual(w.read('tabs'), ['main #1 1 question', 'main #2 new 1 question'])
  // t2's /clear: the daemon resets its Mirror and sends its boundary snapshot.
  w.emit('snapshot', { ...snapshotOf('t2'), chat: [...snapshotOf('t2').chat, { id: 'd', kind: 'divider', text: 'new session', done: true }], boundary: true }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1 1 question', 'main #2'])
  assert.deepEqual(w.read('spaces'), ['app (alpha) 1 question', 'app (beta)'])

  w.emit('block', live('ask', { toolUseId: 'u3', questions: QUESTIONS }), 't3')
  w.emit('tabs', TABS.filter(e => e.tab !== 't3'))
  assert.deepEqual(w.read('spaces'), ['app (alpha) 1 question'])
  w.emit('block', live('reply', { text: 'more' }), 't2')
  w.emit('tabs', TABS.filter(e => e.tab === 't1'))
  assert.deepEqual(w.read('spaces'), ['app (alpha) 1 question'], 't2 ended: only t1\'s own question remains')
})

test("a reconnected stream's snapshots keep each tab's unread and question markers, and mark a tab whose newest activity came while the stream was down", () => {
  const w = openSpaces()
  const r = live('reply', { text: 'busy' })
  const u1 = live('ask', { toolUseId: 'u1', questions: QUESTIONS })
  w.emit('block', r, 't2')
  w.emit('block', u1, 't2')
  w.emit('msg', { id: 'a3', kind: 'answer', text: 'Partly', done: false, seq: 50 }, 't3')
  w.heading('app (beta)').click()
  w.heading('app (alpha)').click()
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'])
  assert.deepEqual(w.read('spaces'), ['app (alpha) new 1 question', 'app (beta)'])

  // The browser reconnects: the daemon sends every tab's snapshot again. t2's is
  // what the window already had; t3's answer finished while the stream was down.
  w.emit('hello', { stream: 's2' })
  w.emit('tabs', TABS)
  w.emit('snapshot', snapshotOf('t1'), 't1')
  w.emit('snapshot', { ...snapshotOf('t2'), mirror: { blocks: [r, u1] } }, 't2')
  w.emit('snapshot', { ...snapshotOf('t3'), chat: [...snapshotOf('t3').chat, { id: 'a3', kind: 'answer', text: 'Partly, then all', done: true, seq: 50 }] }, 't3')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'], "t2's unread survives a snapshot that brings nothing new")
  assert.deepEqual(w.read('spaces'), ['app (alpha) new 1 question', 'app (beta) new'], "t3's answer came while the stream was down")

  // A reply that arrived during the gap in a tab with nothing unread marks it too.
  w.row('main #2').click()
  w.row('main #1').click()
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 1 question'])
  w.emit('snapshot', { ...snapshotOf('t2'), mirror: { blocks: [r, u1, live('reply', { text: 'while away' })] } }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'])
})

test('the opening load, replayed blocks, tool steps and re-sent translations stay quiet, while a replayed card still counts as waiting', () => {
  const w = openSpaces()
  const r = live('reply', { text: 'Looking.' })
  w.emit('snapshot', { ...snapshotOf('t2'), mirror: { blocks: [prompt('go'), r] } }, 't2')
  // The reply is new to the window: the reader reads it, and nothing below adds to it.
  w.row('main #2').click()
  w.row('main #1').click()
  w.emit('block', prompt('opening load'), 't2')
  w.emit('block', reply('replayed after a gap'), 't2')
  w.emit('block', card('u1', QUESTIONS), 't2')
  w.emit('block', live('tool', { toolUseId: 'u2', tool: 'Bash', input: 'ls' }), 't2')
  w.emit('block', live('tool-result', { toolUseId: 'u2' }), 't2')
  w.emit('block', { ...r, isTranslating: true }, 't2')
  w.emit('block', { ...r, translation: 'מחפש', via: 'smart' }, 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 1 question'])
  assert.deepEqual(w.read('spaces'), ['app (alpha) 1 question', 'app (beta)'])
})

test('markers change in place: activity elsewhere never moves focus or the selection, whether the reader is typing or on a tab', () => {
  const w = openSpaces()
  w.$('#input').focus()
  w.emit('block', live('reply', { text: 'done' }), 't2')
  w.emit('block', live('ask', { toolUseId: 'u1', questions: QUESTIONS }), 't3')
  assert.ok(w.document.activeElement === w.$('#input'), 'typing keeps focus')
  const focused = w.row('main #1')
  focused.focus()
  w.emit('block', live('ask', { toolUseId: 'u2', questions: QUESTIONS }), 't2')
  w.emit('msg', { id: 'a', kind: 'answer', text: 'yes', done: true }, 't1')
  assert.ok(w.document.activeElement === focused, 'the same item keeps focus')
  assert.deepEqual([w.space(), w.session()], ['app (alpha)', 'main #1'])
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'])
})

test('the window reports the selected tab and page visibility over its stream, never focus, and nothing before the stream names itself', () => {
  const w = openSpaces()
  let visibility = 'visible'
  Object.defineProperty(w.document, 'visibilityState', { configurable: true, get: () => visibility })
  const views = () => w.posts.filter(([path]) => path === '/view').map(([, body]) => body)
  assert.deepEqual(views(), [], 'no report before the stream names itself: the daemon treats the window as showing nothing')

  w.emit('hello', { stream: 's1' })
  assert.deepEqual(views().at(-1), { stream: 's1', tab: 't1', visible: true, n: 1 })
  w.row('main #2').click()
  assert.deepEqual(views().at(-1), { stream: 's1', tab: 't2', visible: true, n: 2 })
  w.emit('select', { tab: 't3' })
  assert.deepEqual(views().at(-1), { stream: 's1', tab: 't3', visible: true, n: 3 })

  // Focus moving to the terminal keeps the window visible: nothing is reported.
  const count = views().length
  for (const target of [w.window, w.document]) target.dispatchEvent(new w.window.Event('blur'))
  w.document.dispatchEvent(new w.window.Event('focusout'))
  assert.equal(views().length, count, 'focus loss alone reports nothing')

  visibility = 'hidden'
  w.document.dispatchEvent(new w.window.Event('visibilitychange'))
  assert.deepEqual(views().at(-1), { stream: 's1', tab: 't3', visible: false, n: 4 })
  visibility = 'visible'
  w.document.dispatchEvent(new w.window.Event('visibilitychange'))
  assert.deepEqual(views().at(-1), { stream: 's1', tab: 't3', visible: true, n: 5 })

  // A reconnected stream has a new name: the window reports again on it.
  w.emit('hello', { stream: 's2' })
  assert.deepEqual(views().at(-1), { stream: 's2', tab: 't3', visible: true, n: 6 })
  assert.ok(w.posts.every(([path], i) => path !== '/view' || w.tabs[i] === null), 'a report names no tab in its address')
})

// ---- ended tabs and dismissal (#58)
const stated = (tab, label, state) => ({ ...entry(tab, ALPHA, label), state })

test('Reconnecting and Ended read differently in the tab row and in the selected tab\'s status', () => {
  const w = openSpaces({ tabs: [stated('t1', 'main #1', 'live'), stated('t2', 'main #2', 'reconnecting'), stated('t3', 'feature', 'ended')] })
  const item = id => w.$(`[data-tab="${id}"]`)
  assert.doesNotMatch(item('t1').textContent, /Reconnecting|Ended/)
  assert.match(item('t2').textContent, /Reconnecting/)
  assert.doesNotMatch(item('t2').textContent, /Ended/)
  assert.match(item('t3').textContent, /Ended/)
  assert.deepEqual(['t1', 't2', 't3'].map(id => item(id).dataset.state), ['live', 'reconnecting', 'ended'])
  assert.equal(w.$('#tab-state').textContent, '')
  item('t2').click()
  assert.match(w.$('#tab-state').textContent, /Reconnecting/)
  item('t3').click()
  assert.match(w.$('#tab-state').textContent, /ended/i)
  assert.doesNotMatch(w.$('#tab-state').textContent, /Reconnecting/)
})

test('an ended tab stays readable but takes no actions, and Dismiss removes it at once; the nearest sibling is then selected and an emptied space disappears', () => {
  const tabs = [stated('t1', 'main #1', 'live'), stated('t2', 'main #2', 'ended'), entry('t3', BETA, 'main')]
  const w = openSpaces({ tab: 't2', tabs })
  w.emit('block', { key: 'k', kind: 'reply', text: 'the last reply', seq: 1 }, 't2')
  assert.match(w.$('#log').textContent, /the last reply/, 'its timeline is readable')
  w.more('main #2').click()
  for (const id of ['#input', '#ask-action', '#investigate', '#new-chat', '#style', '#language', '#ask-engine']) assert.equal(w.$(id).disabled, true, id)
  assert.ok(w.$('#m-k [data-copy]'), 'Copy still works')
  assert.equal(w.$('#dismiss').disabled, false)
  const before = w.posts.length
  w.$('#dismiss').click()
  assert.equal(w.$('#dismiss-dialog').open, false, 'no confirmation for an ended tab')
  assert.deepEqual([w.posts.slice(before), w.tabs.at(-1)], [[['/dismiss', {}]], 't2'])
  w.emit('tabs', [tabs[0], tabs[2]])
  assert.equal(w.session(), 'main #1', 'the nearest sibling')
  assert.equal(w.$('#input').disabled, false, 'a live tab takes actions again')

  w.emit('tabs', [tabs[0], { ...tabs[2], state: 'ended' }])
  w.heading('app (beta)').click()
  w.more('main').click()
  w.$('#dismiss').click()
  w.emit('tabs', [tabs[0]])
  assert.deepEqual([w.spaces(), w.space(), w.session()], [['app (alpha)'], 'app (alpha)', 'main #1'], 'the emptied space is gone')
})

test('dismissing a live tab first asks, naming the session, the history it loses and its pending work; only confirming posts, for that tab', () => {
  const w = openSpaces({ tab: 't1' })
  w.emit('msg', { id: 'run', kind: 'answer', text: '', done: false, seq: 2 }, 't1')
  w.emit('msg', { id: 'wait', kind: 'answer', text: '', done: false, queued: true, seq: 3 }, 't1')
  w.emit('block', { key: 'tr', kind: 'reply', text: 'Fixed.', isTranslating: true, seq: 4 }, 't1')
  const before = w.posts.length
  w.more('main #1').click()
  w.$('#dismiss').click()
  const dialog = w.$('#dismiss-dialog')
  assert.equal(dialog.open, true)
  assert.match(w.$('#dismiss-title').textContent, /app \(alpha\) · main #1/)
  assert.match(w.$('#dismiss-loss').textContent, /history/i)
  assert.match(w.$('#dismiss-loss').textContent, /terminal keeps running/i)
  assert.match(w.$('#dismiss-pending').textContent, /2 Asks/)
  assert.match(w.$('#dismiss-pending').textContent, /1 translation\b/)
  assert.equal(w.posts.length, before, 'nothing posted while asking')
  dialog.querySelector('form button').click() // Keep tab
  dialog.close()
  assert.equal(w.posts.length, before, 'keeping it posts nothing')

  w.row('main #2').click()
  w.more('main #2').click()
  w.$('#dismiss').click()
  assert.match(w.$('#dismiss-title').textContent, /main #2/)
  assert.match(w.$('#dismiss-pending').textContent, /no pending work/i)
  w.emit('select', { tab: 't3' }) // a terminal selects another tab meanwhile
  w.$('#confirm-dismiss').click()
  assert.equal(dialog.open, false)
  assert.deepEqual([w.posts.at(-1), w.tabs.at(-1)], [['/dismiss', {}], 't2'], 'the tab it named')
})

test('a Dismiss confirmation cannot post after the daemon shuts down', () => {
  const w = openSpaces()
  w.more('main #1').click()
  w.$('#dismiss').click()
  assert.equal(w.$('#dismiss-dialog').open, true)
  const before = w.posts.length
  w.emit('shutdown', {})
  w.$('#confirm-dismiss').click()
  assert.deepEqual(w.posts.slice(before), [])
})

// ---- the row menu (#77): one ⋯ menu, opened from any row, acts on that row's tab
test('the ⋯ menu acts on its row\'s tab: New thread on a row that is not selected posts for that row, and Dismiss opens the dialog for that row\'s tab', () => {
  const w = openSpaces()
  const names = [...w.document.querySelectorAll('button[aria-haspopup="menu"]')].map(el => el.getAttribute('aria-label'))
  assert.deepEqual(names, ['More actions: app (alpha) · main #1', 'More actions: app (alpha) · main #2', 'More actions: app (beta) · main'], 'every ⋯ button is named for its row')
  w.more('main').click()
  assert.equal(w.more('main').getAttribute('aria-expanded'), 'true')
  w.$('#new-chat').click()
  assert.deepEqual([w.posts.at(-1), w.tabs.at(-1)], [['/new-chat', {}], 't3'])
  assert.equal(w.more('main').getAttribute('aria-expanded'), 'false', 'choosing an item closes the menu')
  assert.deepEqual([w.session(), w.shown()], ['main #1', ['asked in t1']], 'the selection stays')

  w.more('main #2').click()
  w.$('#dismiss').click()
  assert.equal(w.$('#dismiss-dialog').open, true)
  assert.match(w.$('#dismiss-title').textContent, /app \(alpha\) · main #2/)
  w.$('#confirm-dismiss').click()
  assert.deepEqual([w.posts.at(-1), w.tabs.at(-1)], [['/dismiss', {}], 't2'])
})

test('the ⋯ menu takes its row\'s rules: New thread is disabled on an Ended row, Dismiss only once the daemon has shut down', () => {
  const w = openSpaces({ tabs: [stated('t1', 'main #1', 'live'), stated('t2', 'main #2', 'ended')] })
  w.more('main #2').click()
  assert.deepEqual([w.$('#new-chat').disabled, w.$('#dismiss').disabled], [true, false], 'an Ended row, while a live tab is selected')
  const before = w.posts.length
  w.$('#dismiss').click()
  assert.equal(w.$('#dismiss-dialog').open, false, 'an Ended tab goes without asking')
  assert.deepEqual([w.posts.slice(before), w.tabs.at(-1)], [[['/dismiss', {}]], 't2'])
  w.$('#input').focus()
  w.more('main #1').click()
  assert.deepEqual([w.$('#new-chat').disabled, w.$('#dismiss').disabled], [false, false])
  w.emit('shutdown', {})
  assert.deepEqual([w.$('#new-chat').disabled, w.$('#dismiss').disabled], [true, true])
})

test('the ⋯ menu opens on its first item, Up and Down move between items, and Escape closes it back onto its row', () => {
  const w = openSpaces()
  const more = w.more('main #2')
  more.focus()
  more.click()
  assert.equal(w.document.activeElement, w.$('#new-chat'))
  w.key(w.document.activeElement, 'ArrowDown')
  assert.equal(w.document.activeElement, w.$('#dismiss'))
  w.key(w.document.activeElement, 'ArrowDown')
  assert.equal(w.document.activeElement, w.$('#new-chat'), 'wraps around')
  w.key(w.document.activeElement, 'ArrowUp')
  assert.equal(w.document.activeElement, w.$('#dismiss'))
  w.key(w.document.activeElement, 'Escape')
  assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'false')
  assert.equal(w.document.activeElement, w.row('main #2'))
  w.more('main #2').click()
  w.more('main #2').click()
  assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'false', 'its ⋯ button toggles it')
  assert.equal(w.session(), 'main #1', 'nothing selected a row')
})

test('the ⋯ menu opens from the focused row with Shift+F10 or the context menu key, for that row, and Escape returns to the row', () => {
  const w = openSpaces()
  assert.equal(w.row('main #2').getAttribute('aria-keyshortcuts'), 'Shift+F10 ContextMenu', 'the row announces its menu keys')
  for (const press of [el => w.key(el, 'ContextMenu'), el => el.dispatchEvent(new w.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))]) {
    const row = w.row('main #2')
    row.focus()
    press(row)
    assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'true')
    assert.equal(w.document.activeElement, w.$('#new-chat'))
    w.key(w.document.activeElement, 'Escape')
    assert.equal(w.more('main #2').getAttribute('aria-expanded'), 'false')
    assert.equal(w.document.activeElement, w.row('main #2'))
  }
  w.row('main').focus()
  w.key(w.row('main'), 'ContextMenu')
  w.$('#new-chat').click()
  assert.deepEqual([w.posts.at(-1), w.tabs.at(-1)], [['/new-chat', {}], 't3'])
})

test('the final shutdown event keeps the displayed timeline readable but read-only, and the window stops listening; a stream error alone declares nothing ended', () => {
  const w = openSpaces({ tab: 't1' })
  w.emit('block', { key: 'k', kind: 'reply', text: 'the last reply', seq: 1 }, 't1')
  const source = w.sources.at(-1)
  source.readyState = 0 // the browser is retrying
  source.onerror()
  assert.match(w.$('#log').textContent, /the last reply/)
  for (const id of ['t1', 't2']) assert.equal(w.$(`[data-tab="${id}"]`).dataset.state, 'live', 'an error is not an end')
  assert.doesNotMatch(w.$('nav[aria-label="Sessions"]').textContent + w.$('#tab-state').textContent, /Ended|ended/)
  assert.equal(w.$('#input').disabled, false)

  assert.equal(typeof source.on.shutdown, 'function', 'the window listens for the final event')
  source.on.shutdown({ data: '{}' })
  assert.equal(source.closed, true, 'no reconnecting to a stopped daemon')
  assert.match(w.$('#log').textContent, /the last reply/, 'the timeline stays')
  assert.match(w.$('#banner').textContent, /stopped/i)
  for (const id of ['#input', '#ask-action', '#investigate', '#dismiss', '#style']) assert.equal(w.$(id).disabled, true, id)
  w.row('main #2').click()
  assert.deepEqual(w.shown(), ['asked in t2'], 'other tabs stay readable')
  assert.equal(w.$('#input').disabled, true)
  assert.match(w.$('#banner').textContent, /stopped/i, 'a switch keeps saying so')
  assert.equal(w.sources.length, 1)
})

test('a tab that ends drops its question marker, on the tab and its space, while it stays readable with its unread marker', () => {
  const tabs = [stated('t1', 'main #1', 'live'), stated('t2', 'main #2', 'live')]
  const w = openSpaces({ tabs })
  w.emit('block', live('ask', { toolUseId: 'u1', questions: QUESTIONS }), 't2')
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 new 1 question'])
  w.emit('tabs', [tabs[0], { ...tabs[1], state: 'ended' }])
  assert.deepEqual(w.read('tabs'), ['main #1', 'main #2 (Ended) new'], 'nobody is left to answer it')
  assert.deepEqual(w.read('spaces'), ['app (alpha) new'])
  w.row('main #2').click()
  assert.match(w.$('#log').textContent, /AskUserQuestion/, 'the card itself stays readable')
})

// ---- one string lookup with named placeholders (#99)

test('a settings event whose pack changes a key relabels the window, load-time labels included', () => {
  const w = openSpaces({ tabs: [stated('t1', 'main #1', 'live'), stated('t2', 'main #2', 'reconnecting')] })
  assert.equal(w.$('#ask-action').textContent, 'Ask')
  assert.equal(w.$('#language option[value=""]').textContent, 'Other…')
  assert.match(w.$('[data-tab="t2"]').textContent, /Reconnecting/)
  w.emit('block', { key: 'p', kind: 'prompt', text: 'hi', seq: 5 }, 't1')
  assert.match(w.$('#m-p .who').textContent, /^MIRROR · You → Claude$/)
  relabel(w, { askAction: 'Frage', otherLanguage: 'Andere', reconnecting: 'Verbindung', youToClaude: 'Du → Claude', language: 'Sprache' })
  assert.equal(w.$('#ask-action').textContent, 'Frage')
  assert.equal(w.$('#language').getAttribute('aria-label'), 'Sprache')
  assert.equal(w.$('#language option[value=""]').textContent, 'Andere')
  assert.match(w.$('[data-tab="t2"]').textContent, /Verbindung/)
  assert.equal(w.$('#m-p .who').textContent, 'MIRROR · Du → Claude')
})

test('a string with values is one string with named placeholders, so a pack can reorder its words', () => {
  const w = openSpaces({ tab: 't1' })
  w.emit('msg', { id: 'run', kind: 'answer', text: '', done: false, seq: 2 }, 't1')
  w.emit('msg', { id: 'wait', kind: 'answer', text: '', done: false, queued: true, seq: 3 }, 't1')
  w.emit('block', { key: 'tr', kind: 'reply', text: 'Fixed.', isTranslating: true, seq: 4 }, 't1')
  relabel(w, { pendingWork: 'cancelled <{items}> pending', asks: '{n}x Fragen' })
  w.more('main #1').click()
  w.$('#dismiss').click()
  assert.equal(w.$('#dismiss-pending').textContent, 'cancelled <2x Fragen, 1 translation> pending')
})

const hebrewPack = { lang: 'he', dir: 'rtl', strings: JSON.parse(readFileSync(new URL('../server/packs/he.json', import.meta.url))) }
const hePreferences = { settings: { language: 'he', style: 'as-written' }, target: { code: 'he', dir: 'rtl' }, pack: hebrewPack }

test('picking Arabic and then Japanese relabels the open window and updates its direction', () => {
  const ui = openUi({ languages: LANGUAGES })
  for (const [language, dir, send, settingsLabel] of [
    ['ar', 'rtl', 'اسأل', 'الإعدادات'],
    ['ja', 'ltr', '質問する', '設定'],
  ]) {
    ui.change('#language', language)
    assert.deepEqual(ui.posts.at(-1), ['/settings', { language }])
    ui.emit('settings', { settings: { language }, target: targetOf(language), pack: windowPack(language) })
    assert.equal(ui.$('#ask-action').textContent, send, language)
    assert.equal(ui.$('#settings-button').getAttribute('aria-label'), settingsLabel, language)
    assert.equal(ui.document.documentElement.lang, language)
    assert.equal(ui.document.documentElement.dir, dir)
  }
})

test('the visible window follows its settings pack live, falling back to English per key and per language', () => {
  const ui = openUi()
  const send = ui.$('#ask-action')
  ui.$('#input').value = 'draft'
  ui.emit('block', { key: 'b', kind: 'reply', text: 'Hello' })
  const { copy, ...partial } = hebrewPack.strings
  for (const language of ['th', 'Klingon']) {
    ui.emit('settings', { ...hePreferences, pack: { ...hebrewPack, strings: partial } })
    assert.equal(ui.document.documentElement.lang, 'he')
    assert.equal(ui.document.documentElement.dir, 'rtl')
    assert.equal(send.textContent, 'לשאול')
    assert.equal(ui.$('#settings-button').getAttribute('aria-label'), 'הגדרות')
    assert.equal(ui.$('#profile-title').textContent, 'פרופילי מנועים')
    assert.equal(ui.$('#language option[value=""]').textContent, 'שפה אחרת…')
    assert.equal(ui.$('#m-b [data-copy]').textContent, 'Copy')
    assert.match(ui.$('#m-b .who').textContent, /שיקוף/)
    ui.emit('settings', { settings: { language }, target: { name: language }, pack: null })
    assert.equal(ui.document.documentElement.lang, 'en')
    assert.equal(ui.document.documentElement.dir, 'ltr')
    assert.equal(send.textContent, 'Ask')
    assert.equal(ui.$('#banner').textContent, '')
    assert.equal(ui.$('#input').value, 'draft')
  }
})

test('a quick Ask uses the snapshot pack for its label, question and language', () => {
  const ui = openUi(hePreferences)
  const chip = ui.$('[data-chip="risksChip"]')
  assert.equal(chip.textContent, 'מה הסיכונים?')
  chip.click()
  const [path, body] = ui.posts.at(-1)
  assert.equal(path, '/ask')
  assert.equal(body.question, 'מה הסיכונים בשינוי הזה?')
  assert.ok(!body.isEnglish)
  ui.emit('settings', { settings: { language: 'th' }, target: { code: 'th' }, pack: null })
  chip.click()
  assert.equal(ui.posts.at(-1)[1].question, 'What are the risks of this change?')
  assert.equal(ui.posts.at(-1)[1].isEnglish, true)
})

test('the Auto-mirror consent notice uses the current pack', () => {
  const ui = openUi({ ...hePreferences, mirrorNotice: { key: 'autoConsent' } })
  assert.match(ui.$('#banner').textContent, /השיקוף האוטומטי כבוי/)
  assert.match(ui.$('#banner').textContent, /Claude.*API/)
})

test('a CLI notice already in the Ask thread follows a change of window language', () => {
  const ui = openUi()
  ui.emit('msg', { id: 'n', kind: 'notice', notice: { key: 'cliNotice' }, text: '', done: true })
  assert.match(ui.$('#m-n').textContent, /own permissions/)
  ui.emit('settings', hePreferences)
  assert.match(ui.$('#m-n').textContent, /ההרשאות/)
  assert.equal(ui.$('#m-n .body').closest('[dir]').dir, 'rtl')
})

test('Hebrew controls and footer labels read RTL while technical values stay isolated LTR', () => {
  const ui = openUi({ ...hePreferences, engines: [{ id: 'x', label: 'API / 2.0', revision: 'r' }] })
  ui.emit('block', { key: 'b', kind: 'reply', text: 'Fixed.',
    translation: 'תוקן `run()`', lang: 'he', dir: 'rtl', meta: { engine: 'API / 2.0', latencyMs: 1200, claudeQuota: 2 } })
  for (const sel of ['#m-b .actions', '#m-b .who', '#m-b .foot', '#m-b .badge']) {
    assert.equal(ui.$(sel).closest('[dir]').dir, 'rtl', sel)
  }
  assert.match(ui.$('#m-b .foot [dir="ltr"]').textContent, /API \/ 2\.0 · 1\.2s/)
  for (const sel of ['#m-b code', '#profile-model', '#profile-url', '#ask-engine option[value="x"]']) {
    assert.equal(ui.$(sel).closest('[dir]').dir, 'ltr', sel)
  }
})

test('paths and bare URLs inside Hebrew Markdown stay LTR and links keep their targets', () => {
  const ui = openUi(hePreferences)
  ui.emit('msg', { id: 'a', kind: 'answer', done: true, lang: 'he', dir: 'rtl',
    text: 'ראו **src/app.mjs** וגם ../config או https://example.org/x?a=1&b=2 וכן [פרטים](https://example.org/help).' })
  const body = ui.$('#m-a .body')
  const isolated = [...body.querySelectorAll('[dir="ltr"]')].map(node => node.textContent)
  for (const value of ['src/app.mjs', '../config', 'https://example.org/x?a=1&b=2']) {
    assert.ok(isolated.includes(value), value)
  }
  assert.equal(body.querySelector('a').getAttribute('href'), 'https://example.org/help')
  assert.equal(body.querySelector('a').textContent, 'פרטים')
})

test('window errors use the pack and interpolate diagnostics as text, while engine errors stay as received', () => {
  const ui = openUi(hePreferences)
  const report = (error) => ui.emit('block', { key: 'b', kind: 'reply', text: 'Hello', error })
  report('settings')
  assert.equal(ui.$('#m-b .error').textContent, 'שגיאה: settings')
  report({ key: 'appleTranslationFailed', values: { message: '<unknown>' } })
  assert.equal(ui.$('#m-b .error').textContent, 'שגיאה: התרגום של Apple נכשל: <unknown>')
  assert.equal(ui.$('#m-b unknown'), null)
})

test('a replacement pack for the same language starts from English and relabels an in-flight Ask', () => {
  const ui = openUi(hePreferences)
  ui.emit('msg', { id: 'a', kind: 'answer', text: '...', done: false })
  assert.equal(ui.$('#m-a .cancel').textContent, 'ביטול')
  ui.emit('settings', { ...hePreferences, pack: { lang: 'he', dir: 'rtl', strings: { askAction: 'שאלו' } } })
  assert.equal(ui.$('#ask-action').textContent, 'שאלו')
  assert.equal(ui.$('#m-a .cancel').textContent, 'Cancel')
  assert.equal(ui.$('#profile-title').textContent, 'Engine profiles')
})

test('a Hebrew footer translates token counts and keeps the engine and latency together', () => {
  const ui = openUi(hePreferences)
  ui.emit('msg', { id: 'a', kind: 'answer', text: 'כן', done: true, meta: {
    engine: 'API v2', latencyMs: 1700, tokens: { in: 8, out: 1, cached: 3 }, claudeQuota: 0,
  } })
  const foot = ui.$('#m-a .foot')
  assert.equal(foot.querySelector('[dir="ltr"]').textContent, 'API v2 · 1.7s')
  assert.match(foot.textContent, /קלט 8 · פלט 1 · מהמטמון 3/)
})

test('the open engine dialog relabels its status and keeps the draft when the window language changes', async () => {
  const ui = openUi({ presets: { gemini: 'https://example.org' } })
  ui.$('#profile-editor').showModal()
  ui.change('#profile-preset', 'gemini')
  ui.$('#profile-model').value = 'example/v2'
  await ui.$('#list-models').onclick()
  assert.equal(ui.$('#profile-status').textContent, 'Type a model ID manually.')
  ui.emit('settings', hePreferences)
  assert.equal(ui.$('#profile-status').textContent, 'יש להקליד את מזהה המודל ידנית.')
  assert.equal(ui.$('#profile-model').value, 'example/v2')
  assert.equal(ui.$('#profile-preset').value, 'gemini')
})

test('an open confirmation keeps its subject and relabels its explanation on a language switch', async () => {
  const ui = openUi()
  ui.$('#input').value = 'check'
  await ui.$('#investigate').onclick()
  ui.emit('settings', hePreferences)
  assert.match(ui.$('#investigate-estimate').textContent, /טוקני הקלט.*42/)
  ui.$('#investigate-dialog').close()
  ui.$('#dismiss').click()
  ui.emit('settings', { settings: { language: 'th' }, target: { code: 'th' }, pack: null })
  assert.match(ui.$('#dismiss-title').textContent, /Dismiss sidechat · a/)
  assert.equal(ui.$('#dismiss-pending').textContent, 'It has no pending work.')
})

test('a budget action isolates the alternative engine name inside its Hebrew label', () => {
  const ui = openUi({ ...hePreferences, settings: { ...hePreferences.settings, askEngine: 'paid' }, engines: [
    { id: 'paid', label: 'Claude', usesClaudeQuota: true },
    { id: 'local', label: 'API / 2.0', isConfigured: true },
  ] })
  ui.emit('msg', { kind: 'answer', id: 'a', text: '', done: true, error: { key: 'claudeBudgetDenied' } })
  const action = ui.$('[data-switch-ask]')
  assert.equal(action.textContent, 'מעבר אל API / 2.0')
  assert.equal(action.querySelector('[dir="ltr"]')?.textContent, 'API / 2.0')
})

test('the generic session label changes language while a branch named session keeps its name', () => {
  const tabs = [
    { ...stated('t1', 'session #2', 'live'), keyedLabel: { key: 'numberedSession', values: { n: 2 } } },
    stated('t2', 'session', 'live'),
  ]
  const ui = openUi(hePreferences, { tabs })
  assert.equal(ui.$('[data-tab="t1"] .name').textContent, 'סשן מס׳ 2')
  assert.match(ui.document.title, /סשן מס׳ 2/)
  assert.equal(ui.$('[data-tab="t2"] .name').textContent, 'session')
})

test('a fenced code block in Hebrew stays LTR through a shorter or differently marked fence', () => {
  const ui = openUi(hePreferences)
  for (const delimiter of ['~~~~', '````']) {
    const source = ['const x = 1;', delimiter.slice(1), delimiter[0] === '~' ? '```' : '~~~', 'x++'].join('\n')
    ui.emit('msg', { id: 'a', kind: 'answer', text: ['קוד', delimiter + 'js', source, delimiter, 'סוף'].join('\n'), done: true, lang: 'he', dir: 'rtl' })
    const code = ui.$('#m-a pre code')
    assert.equal(code?.textContent, source)
    assert.equal(code.closest('[dir]').dir, 'ltr')
  }
})

test('direction isolation preserves a protected URL ending in an escaped character', () => {
  const ui = openUi(hePreferences)
  const url = 'https://example.org/query?x=1&'
  ui.emit('msg', { id: 'a', kind: 'answer', done: true, text: url, dir: 'rtl', lang: 'he' })
  assert.equal(ui.$('#m-a .body').textContent, url)
})

test('Send reviews and edits English in its own composer and restores Ask on approval', async () => {
  const original = 'בדוק את הקוד'
  const draft = { id: 'id1', original, lang: 'he', dir: 'rtl', english: 'Check the code.', receipt: 'review' }
  const ui = openUi({ target: { code: 'he', dir: 'rtl' } }, { draftResponse: () => draft })
  const input = (id, value) => { ui.$(id).value = value; ui.$(id).dispatchEvent(new ui.window.Event('input')) }
  assert.equal(ui.$('#mode-ask')?.getAttribute('aria-pressed'), 'true')
  input('#input', 'my side question')
  ui.$('#mode-send').click()
  assert.equal(ui.$('#mode-send').textContent, 'Send to session')
  for (const sel of ['[data-chip]', '#investigate', '#ask-action']) assert.ok(ui.$(sel).closest('[hidden]'))
  input('#send-original', original)
  assert.equal(ui.$('#send-original').dir, 'rtl')
  assert.equal(ui.posts.filter(([p]) => p.startsWith('/send-')).length, 0)
  assert.equal(ui.$('#translate-send').textContent, 'Translate to English')
  await ui.$('#translate-send').onclick()
  assert.equal(ui.$('#send-english').value, draft.english)
  assert.equal(ui.$('#send-english').dir, 'ltr')
  input('#send-english', ' ')
  assert.ok(ui.$('#approve-send').disabled)
  input('#send-english', 'Review the code.')
  assert.equal(ui.$('#send-edited').hidden, false)
  input('#send-english', draft.english)
  assert.equal(ui.$('#send-edited').hidden, true)
  input('#send-english', 'Review the code.')
  ui.$('#mode-ask').click()
  ui.$('[data-tab="t2"]').click()
  ui.$('#mode-send').click()
  assert.equal(ui.$('#send-original').value, '')
  ui.$('[data-tab="t1"]').click()
  ui.$('#mode-send').click()
  assert.equal(ui.$('#send-original').value, original)
  assert.equal(ui.$('#send-english').value, 'Review the code.')
  await ui.$('#approve-send').onclick()
  assert.deepEqual(ui.posts.at(-1), ['/send-approve', { draft, english: 'Review the code.' }])
  assert.equal(ui.tabs.at(-1), 't1')
  assert.equal(ui.$('#mode-ask').getAttribute('aria-pressed'), 'true')
  assert.equal(ui.$('#input').value, 'my side question')
})

test('a failed Send translation keeps the original for Retry and cannot be approved', async () => {
  const original = 'corrige src/app.js'
  const replies = [{ error: 'Service unavailable' }, { error: { key: 'changedProtectedText' } },
    { id: 'ok', original, english: 'Fix src/app.js', dir: 'ltr', lang: 'es' }]
  const ui = openUi(undefined, { draftResponse: () => replies.shift() })
  ui.$('#mode-send').click()
  const field = ui.$('#send-original')
  field.value = original
  field.dispatchEvent(new ui.window.Event('input'))
  for (const error of ['Service unavailable', 'The translation changed code or a path.']) {
    await ui.$('#translate-send').onclick()
    assert.equal(ui.$('#send-status').textContent, error)
    assert.equal(ui.$('#translate-send').textContent, 'Retry')
    assert.ok(ui.$('#approve-send').disabled)
    assert.equal(field.value, original)
  }
  await ui.$('#translate-send').onclick()
  for (const state of ['reconnecting', 'ended', 'live']) {
    ui.emit('tabs', [{ tab: 't1', state, title: 'app' }])
    assert.equal(ui.$('#mode-send').disabled, state !== 'live')
    assert.equal(ui.$('#approve-send').disabled, state !== 'live')
  }
  ui.$('#discard-send').click()
  assert.equal(ui.$('#send-review').hidden, true)
  assert.ok(!ui.posts.some(([path]) => path === '/send-approve'))
})

test('a Send card in the Mirror timeline takes its badge from snapshots and events for that tab', () => {
  const send = { id: 's1', seq: 3, original: 'בדוק', english: 'Check only the diff.', edited: true, lang: 'he', dir: 'rtl', state: 'sending' }
  const ui = openUi({ sends: [send] })
  const card = () => ui.$('#log .send-card')
  assert.equal(card()?.querySelector('.badge')?.textContent, 'Sending')
  assert.equal(card().querySelector('[dir="rtl"]').textContent, send.original)
  assert.equal(card().querySelector('[lang="en"]')?.textContent, send.english)
  assert.match(card().textContent, /Edited/)
  ui.emit('send', { ...send, state: 'failed', reason: 'error' }, 't2')
  assert.equal(card().querySelector('.badge').textContent, 'Sending')
  ui.emit('send', { ...send, state: 'accepted', uuid: 'row' })
  const turn = ui.$('#log .mirror-row.prompt')
  assert.equal(turn?.querySelector('.body')?.textContent, send.original)
  assert.equal(turn.querySelector('.body').dir, 'rtl')
  assert.equal(turn.querySelector('.body').lang, 'he')
  assert.equal(turn.querySelector('.badge'), null)
  assert.match(turn.textContent, /Edited before sending/)
  const disclosure = turn.querySelector('details')
  assert.equal(disclosure?.querySelector('summary')?.textContent, 'English sent')
  assert.equal(disclosure.open, false)
  disclosure.querySelector('summary').click()
  assert.equal(disclosure.open, true)
  assert.equal(disclosure.querySelector('[lang="en"][dir="ltr"]').textContent, send.english)
  ui.$('[data-tab="t2"]').click()
  assert.equal(card().querySelector('.badge').textContent, 'Failed')
  assert.match(card().textContent, /Error/)
})

test('Queued Sends stay at the end of the timeline and offer Cancel until dispatched', () => {
  const send = { id: 's1', seq: 1, original: 'First', english: 'First', state: 'queued' }
  const ui = openUi({ sends: [send] })
  ui.emit('block', block('reply', { text: 'Still working', seq: 2 }))
  const card = () => ui.$('#log .send-card')
  assert.equal(card().querySelector('.badge').textContent, 'Queued')
  assert.equal(ui.$('#log').lastElementChild.id, card().id)
  const cancel = card().querySelector('button')
  assert.equal(cancel?.textContent, 'Cancel')
  cancel.click()
  assert.deepEqual([ui.posts.at(-1), ui.tabs.at(-1)], [['/send-cancel', { id: 's1' }], 't1'])
  ui.emit('send', { id: 's1', state: 'cancelled' })
  assert.equal(card(), null)
  ui.emit('send', { ...send, id: 's2', state: 'sending' })
  assert.equal(card().querySelector('button'), null)
})

test('a Failed card stays at the end with both texts and its reason until Resend or Discard is clicked', () => {
  const failed = { id: 'failed-id', state: 'failed', reason: 'session-ended', seq: 1,
    original: 'בדוק', lang: 'he', dir: 'rtl', english: 'Review only the diff.', edited: true }
  const ui = openUi({ sends: [failed], sessionEpoch: 2 })
  const card = () => ui.$('#log .send-card')
  const button = label => [...card().querySelectorAll('button')].find(b => b.textContent === label)
  const requests = () => ui.posts.filter(([path]) => path.startsWith('/send-'))
  ui.emit('block', block('reply', { text: 'New session', seq: 2 }))
  assert.equal(card().id, ui.$('#log').lastElementChild.id)
  assert.equal(card().querySelector('.badge').textContent, 'Failed')
  assert.equal(card().querySelector('[dir="rtl"]').textContent, failed.original)
  assert.equal(card().querySelector('[lang="en"]').textContent, failed.english)
  assert.match(card().textContent, /Session ended/)
  for (const state of ['reconnecting', 'ended', 'live']) {
    ui.emit('tabs', [{ tab: 't1', title: 'app', state }])
    assert.equal(button('Resend')?.disabled, state !== 'live')
    assert.equal(button('Discard')?.disabled, false)
  }
  assert.deepEqual(requests(), [])
  button('Resend').click()
  assert.deepEqual([requests(), ui.tabs.at(-1)], [[['/send-resend', { id: failed.id, sessionEpoch: 2 }]], 't1'])
  ui.emit('send', { id: failed.id, state: 'discarded' })
  assert.equal(card(), null)
  ui.emit('send', { ...failed, id: 'second' })
  button('Discard').click()
  assert.deepEqual(requests().at(-1), ['/send-discard', { id: 'second' }])
  ui.emit('send', { id: 'second', state: 'discarded' })
  assert.equal(card(), null)
})

test('Dismiss counts the Queued Sends that its tab will lose, including changes while the dialog is open', () => {
  const ui = openUi()
  const item = { original: 'Check', english: 'Check', state: 'queued' }
  ui.emit('send', { ...item, id: 'other' }, 't2')
  ui.emit('send', { ...item, id: 'one' })
  ui.emit('send', { ...item, id: 'two' })
  ui.$('#dismiss').click()
  assert.match(ui.$('#dismiss-pending').textContent, /2 queued Sends/i)
  ui.emit('send', { ...item, id: 'one', state: 'sending' })
  assert.match(ui.$('#dismiss-pending').textContent, /1 queued Send\b/i)
  ui.emit('send', { id: 'two', state: 'cancelled' })
  assert.match(ui.$('#dismiss-pending').textContent, /no pending work/i)
})

for (const first of ['block', 'result']) {
  test(`the Send card becomes one Mirror prompt in turn order with the ${first} first`, () => {
    const send = { id: 's1', seq: 1, original: 'בדוק', english: 'Check.', edited: false, lang: 'he', dir: 'rtl', state: 'sending' }
    const ui = openUi({ sends: [send] })
    ui.emit('block', { key: 'typed', uuid: 'terminal', kind: 'prompt', text: send.english, seq: 2 })
    const block = () => ui.emit('block', { key: 'sent', uuid: 'row', kind: 'prompt', text: send.english, sendId: send.id, seq: 3 })
    const accept = () => ui.emit('send', { ...send, uuid: 'row', state: 'accepted' })
    const arrivals = first === 'block' ? [block, accept] : [accept, block]
    for (const arrive of arrivals) {
      arrive()
      assert.equal(ui.$('#log').children.length, 2, 'one terminal prompt and one Send')
      assert.equal(ui.$('#log details summary')?.textContent, 'English sent')
    }
    const [typed, sent] = ui.$('#log').children
    assert.equal(typed.querySelector('.body').textContent, send.english)
    assert.equal(typed.querySelector('details'), null)
    assert.ok(typed.querySelector('[data-translate]'))
    assert.equal(sent.querySelector('.body').textContent, send.original)
    assert.doesNotMatch(sent.textContent, /Edited before sending|Accepted/)
    assert.equal(sent.querySelector('[data-translate]'), null)
    assert.ok(sent.querySelector('[data-copy]'))
    sent.querySelector('summary').click()
    ui.emit('block', { key: 'reply', uuid: 'reply-row', kind: 'reply', text: 'Done.', seq: 4 })
    assert.equal(sent.querySelector('details').open, true, 'the reply leaves the English disclosure open')
    sent.querySelector('[data-translate]')?.click()
    assert.deepEqual(ui.posts.at(-1)?.[1]?.keys, ['reply'], 'turn Translate still covers the reply')
  })
}
