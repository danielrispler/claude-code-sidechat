import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n') // Windows checkouts get CRLF
const readme = read('README.md')

test('the manifest descriptions stay English', () => {
  for (const file of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']) assert.match(read(file), /A side window for a live Claude Code session/)
})

test('the README states what shipped, how to start, and what is sent and stored', () => {
  assert.doesNotMatch(readme, /early prototype|in development/i)
  assert.match(readme, /v1 and v1\.1/)
  for (const feature of ['Mirror', 'Fast', 'Smart', 'Ask', 'Investigate', 'session tabs', 'Auto-mirror', 'engine profiles', 'CLI profiles']) assert.ok(readme.toLowerCase().includes(feature.toLowerCase()), feature)
  assert.match(readme, /Other…/)
  for (const heading of ['## Quick start', '## What Sidechat runs, sends and stores']) assert.ok(readme.includes(heading), heading)
  assert.match(readme, /keys\.json/)
})

test('the README screenshot and the research note are committed', () => {
  const shot = readme.match(/!\[[^\]]*\]\(([^)]+)\)/)
  assert.ok(shot && existsSync(new URL(`../${shot[1]}`, import.meta.url)), 'a screenshot that exists')
  assert.ok(existsSync(new URL('../docs/sidechat/research/global-reach-research.md', import.meta.url)))
})

const LANGUAGES = [
  ['English', 'en', 'README.md'],
  ['简体中文', 'zh-CN', 'README.zh-CN.md'],
  ['Español', 'es', 'README.es.md'],
  ['Português', 'pt-BR', 'README.pt-BR.md'],
  ['日本語', 'ja', 'README.ja.md'],
  ['한국어', 'ko', 'README.ko.md'],
  ['Русский', 'ru', 'README.ru.md'],
  ['Deutsch', 'de', 'README.de.md'],
  ['Français', 'fr', 'README.fr.md'],
  ['العربية', 'ar', 'README.ar.md'],
  ['繁體中文', 'zh-TW', 'README.zh-TW.md'],
  ['עברית', 'he', 'README.he.md']
]
const NOTICES = {
  'zh-CN': '译自英文；欢迎指正', es: 'Traducido del inglés; se agradecen las correcciones', 'pt-BR': 'Traduzido do inglês; correções são bem-vindas',
  ja: '英語からの翻訳です。訂正を歓迎します', ko: '영어에서 번역했습니다. 수정 제안을 환영합니다', ru: 'Переведено с английского; исправления приветствуются',
  de: 'Aus dem Englischen übersetzt; Korrekturen willkommen', fr: "Traduit de l'anglais ; corrections bienvenues", ar: 'مترجم من الإنجليزية؛ التصحيحات مرحب بها',
  'zh-TW': '譯自英文；歡迎指正', he: 'תורגם מאנגלית; תיקונים יתקבלו בברכה'
}
const RTL = ['ar', 'he']
const SEND_LABELS = {
  en: 'Send', 'zh-CN': '发送到主会话', es: 'Enviar a la sesión', 'pt-BR': 'Enviar para a sessão',
  ja: 'セッションに送信', ko: '세션으로 보내기', ru: 'Отправить в сессию', de: 'An die Sitzung senden',
  fr: 'Envoyer à la session', ar: 'إرسال إلى الجلسة', 'zh-TW': '傳送到主工作階段', he: 'שליחה לסשן'
}

// The first line is the switcher: native names joined by " · ", every one linked except the file's own.
const switcher = text => text.split('\n')[0].split(' · ').map(item => {
  const link = item.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
  return link ? { name: link[1], target: link[2] } : { name: item, target: null }
})
const installCommand = text => text.match(/## Quick start\s+```[^\n]*\n([^\n]*\/plugin install[^\n]*)\n```/)?.[1]
const translations = LANGUAGES.filter(([, code]) => code !== 'en')

test('the English README starts with the language switcher, its own language unlinked', () => {
  assert.deepEqual(switcher(readme), LANGUAGES.map(([name, , file]) => ({ name, target: name === 'English' ? null : file })))
})

test('the translation files match the switcher', () => {
  const files = readdirSync(new URL('../', import.meta.url)).filter(name => /^README\.[A-Za-z-]+\.md$/.test(name)).sort()
  assert.deepEqual(files, translations.map(([, , file]) => file).sort())
})

test('every README introduces Send in its own language', () => {
  const missing = LANGUAGES.filter(([, code, file]) => {
    const description = read(file).split('\n## ')[0]
    return !description.includes(SEND_LABELS[code])
  }).map(([, , file]) => file)
  assert.deepEqual(missing, [], 'READMEs missing Send from their introduction')
})

for (const [name, code, file] of translations) {
  test(`README.${code}.md keeps the short set in sync with the English README`, () => {
    const text = read(file)
    const install = installCommand(readme)
    assert.ok(install, 'the English install command')
    assert.ok(text.includes(install), 'the install command, verbatim')
    assert.ok(text.includes('/sidechat'), '/sidechat')
    assert.ok(text.includes('Other…'), 'the picker entry Other…')
    assert.match(text, /!\[[^\]]*\]\(docs\/assets\/sidechat-window\.png\)/)
    assert.ok(text.split('\n').slice(1).join('\n').includes('](README.md)'), 'a link to the English README below the switcher')
    assert.ok(text.includes(NOTICES[code]), 'the translation notice')
    assert.deepEqual(switcher(text), LANGUAGES.map(([n, , f]) => ({ name: n, target: n === name ? null : f })))
    assert.equal(/<div dir="rtl">/.test(text), RTL.includes(code), 'RTL wrapper only for Arabic and Hebrew')
    if (RTL.includes(code)) assert.ok(text.indexOf('```') > text.indexOf('<div dir="rtl">'))
  })
}
