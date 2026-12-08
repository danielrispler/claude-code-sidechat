// What every attachment of this OS user shares: the engine profiles and their
// protected keys, the saved defaults and the once-only CLI notice, all kept in
// the user's config folder. Session data never lives here.

import { createHash, randomBytes } from 'node:crypto'
import { readCliProfile } from './cli.mjs'
import { isLanguage, normalizeLanguage } from './language.mjs'
import { validEndpoint } from './profile-store.mjs'
import { validApiKey } from './openai.mjs'

export const DEFAULT_CAP = 600_000 // characters of session context; the newest part is kept
const BUILT_IN = new Set(['claude-haiku', 'claude-fork'])
const cap = n => (Number.isFinite(n) && n > 0 ? n : DEFAULT_CAP)
const labelOf = (id, p) => (typeof p.label === 'string' && p.label ? p.label : id)

// `stored` is the settings file as read at startup.
export function createUserScope({ store, stored, log }) {
  // CLI profiles come only from their own section of the config file, which HTTP never writes.
  const cliProfiles = Object.fromEntries(
    Object.entries(stored.cliProfiles ?? {})
      .filter(([id]) => !BUILT_IN.has(id))
      .map(([id, p]) => [id, readCliProfile(p)])
      .filter(([, p]) => p)
      .map(([id, p]) => [id, { ...p, label: labelOf(id, p), contextCap: cap(p.contextCap) }]),
  )
  // OpenAI-compatible and CLI profiles from the config file; the two Claude engines always exist.
  // An OpenAI-compatible id that a CLI profile already holds is rejected.
  const profiles = {
    ...cliProfiles,
    'claude-haiku': { type: 'claude-haiku', label: 'Claude Haiku', contextCap: DEFAULT_CAP },
    // The fork already holds the whole session, so it takes no context and has no cap.
    'claude-fork': { type: 'claude-fork', label: 'Claude Fork (exact session)' },
  }
  function loadProfiles() {
    const current = store.profiles()
    for (const [id, p] of Object.entries(profiles)) {
      if (p.type === 'openai-compatible' && !Object.hasOwn(current, id)) delete profiles[id]
    }
    for (const [id, p] of Object.entries(current)) {
      if (!BUILT_IN.has(id) && !Object.hasOwn(cliProfiles, id) && !(id in Object.prototype)) {
        profiles[id] = { ...p, label: labelOf(id, p), contextCap: cap(p.contextCap) }
      }
    }
  }
  loadProfiles()
  const engines = () => Object.entries(profiles).map(([id, p]) => ({
    id,
    label: p.label,
    usesClaudeQuota: p.type === 'claude-haiku' || p.type === 'claude-fork',
    hasScope: p.type !== 'claude-fork',
    ...(p.type === 'openai-compatible' && { baseUrl: p.baseUrl, model: p.model, hasKey: !!p.key, revision: p.revision }),
    isConfigured: p.type !== 'openai-compatible' || (validEndpoint(p.baseUrl) && typeof p.model === 'string' && !!p.model.trim() && validApiKey(p.key)),
    isAskOnly: p.type === 'cli', // a CLI engine never mirrors
  }))
  // Which key each engine holds, as a hash salted with a secret only this daemon
  // knows: replacing or removing a key changes it, even with the catalog unchanged.
  const salt = randomBytes(32)
  const credentialOf = id => createHash('sha256').update(salt).update(JSON.stringify(profiles[id]?.key ?? null)).digest('hex')
  const fingerprint = () => JSON.stringify([engines(), Object.keys(profiles).map(credentialOf)])
  let catalog = fingerprint()
  const watchers = new Set()
  // Set once the CLI engine's responsibility notice has been shown; the window can't set it.
  let cliNoticeShown = stored.cliNoticeShown === true
  // Whether a target language was ever set through the window, by the picker or the browser
  // guess: every save writes a language, so the saved one alone can't tell a choice from the default.
  // A non-English one saved before this was recorded was a choice.
  let languageChosen = stored.languageChosen === true
    || (isLanguage(stored.language) && normalizeLanguage(stored.language) !== 'en')
  // A failed save leaves the language unchosen.
  const save = (prefs, chosen) => {
    try { store.saveSettings({ ...prefs, ...(cliNoticeShown && { cliNoticeShown }), ...(chosen && { languageChosen: chosen }) }) }
    catch (err) { log(`prefs not saved: ${err.code ?? 'configuration error'}`); return false }
    languageChosen = chosen
    return true
  }

  return {
    store,
    profiles,
    reserved: () => new Set([...BUILT_IN, ...Object.keys(cliProfiles)]),
    engines,
    credentialOf,
    // Rereads the profiles and tells each watcher when the engines the window
    // lists, or their keys, changed. Throws when the config cannot be read.
    refresh() {
      loadProfiles()
      const next = fingerprint()
      if (next === catalog) return
      catalog = next
      for (const fn of [...watchers]) fn()
    },
    // `fn` runs after each change; the returned function stops it.
    watch(fn) {
      watchers.add(fn)
      return () => watchers.delete(fn)
    },
    // True the first time only, across sessions.
    takeCliNotice() {
      if (cliNoticeShown) return false
      cliNoticeShown = true
      return true
    },
    languageChosen: () => languageChosen,
    // Keeps the rest of the file (the developer's profiles) as it is now, edits since startup included.
    saveDefaults(prefs) {
      return save(prefs, languageChosen)
    },
    // Like saveDefaults, for defaults that carry a language the window set:
    // the language counts as chosen once they are saved, across sessions.
    saveLanguageChoice(prefs) {
      return save(prefs, true)
    },
  }
}
