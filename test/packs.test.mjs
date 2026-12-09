import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { packLanguage } from '../server/language.mjs'

const directory = new URL('../server/packs/', import.meta.url)
const ui = readFileSync(new URL('../server/ui.html', import.meta.url), 'utf8')
const english = runInNewContext('(' + ui.match(/const STR = (\{[\s\S]*?\n\})/)[1] + ')')
const placeholders = value => [...new Set(Array.from(value.matchAll(/\{(\w+)\}/g), match => match[1]))].sort()

test('every shipped window pack has the English keys and named placeholders, with no empty strings', () => {
  const files = existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.json')) : []
  assert.ok(files.includes('he.json'), 'the Hebrew pack ships')
  for (const file of files) {
    const strings = JSON.parse(readFileSync(new URL(file, directory), 'utf8'))
    assert.deepEqual(Object.keys(strings).sort(), Object.keys(english).sort(), file)
    for (const [key, value] of Object.entries(strings)) {
      assert.ok(typeof value === 'string' && value.trim(), file + ': ' + key)
      assert.deepEqual(placeholders(value), placeholders(english[key]), file + ': ' + key)
    }
  }
})

test('the saved language selects the intended regional pack entry', () => {
  for (const [typed, lang] of Object.entries({
    he: 'he', ar: 'ar', de: 'de', es: 'es', fr: 'fr', ja: 'ja', ko: 'ko', ru: 'ru',
    zh: 'zh-CN', 'zh-CN': 'zh-CN', 'zh-TW': 'zh-TW', pt: 'pt-BR', 'pt-BR': 'pt-BR',
    th: undefined, Klingon: undefined,
  })) assert.equal(packLanguage(typed), lang, typed)
})
