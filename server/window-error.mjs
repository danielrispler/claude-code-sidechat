import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Only Sidechat-authored errors carry a pack key. Engine diagnostics remain literal text.
export const windowError = (key, values) => Object.assign(new Error(key), { notice: { key, values } })
export const errorForWindow = err => err.notice ?? String(err.message ?? err)

// The window's English table stays the one source of its strings; an engine reads a keyed error in English.
const ui = readFileSync(new URL('./ui.html', import.meta.url), 'utf8')
const ENGLISH = runInNewContext(`(${ui.match(/const STR = (\{[\s\S]*?\n\})/)[1]})`)
export const englishOf = error => typeof error === 'string' ? error
  : (Object.hasOwn(ENGLISH, error.key) ? ENGLISH[error.key] : error.key).replace(/\{(\w+)\}/g, (whole, name) => (name in (error.values ?? {}) ? error.values[name] : whole))
