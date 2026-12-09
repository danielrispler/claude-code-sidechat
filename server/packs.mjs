import { readFileSync, readdirSync } from 'node:fs'
import { packLanguage, targetOf } from './language.mjs'

const directory = new URL('./packs/', import.meta.url)
const packs = new Map()
for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) {
  const lang = file.slice(0, -5)
  const strings = JSON.parse(readFileSync(new URL(file, directory), 'utf8'))
  packs.set(lang, { lang, dir: targetOf(lang).dir ?? 'ltr', strings })
}
export const windowPack = language => packs.get(packLanguage(language)) ?? null
