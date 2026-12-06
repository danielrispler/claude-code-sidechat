// All session servers share these files. Serialize read/modify/write and publish each file by rename.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { writePrivateFile } from './platform.mjs'
import { PRESETS, validApiKey } from './openai.mjs'

function read(path) {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    if (!data || Array.isArray(data) || typeof data !== 'object') throw Error()
    return data
  } catch (err) {
    if (err.code === 'ENOENT') return {}
    throw Error('Cannot read engine configuration')
  }
}

export function validEndpoint(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  const url = new URL(value)
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
}

const urlOf = p => p.baseUrl ?? PRESETS[p.preset]
const revisionOf = p => p && createHash('sha256').update(JSON.stringify(p)).digest('hex')
const own = (map, id) => map && Object.hasOwn(map, id) ? map[id] : undefined

export function profileStore(dir) {
  const prefs = join(dir, 'settings.json')
  const keys = join(dir, 'keys.json')
  const lock = join(dir, '.settings-lock')
  const write = (path, data) => writePrivateFile(path, JSON.stringify(data, null, 2))
  function update(fn) {
    mkdirSync(dir, { recursive: true })
    mkdirSync(lock)
    try { return fn(read(prefs)) } finally { rmdirSync(lock) }
  }
  function profiles(settings, secrets) {
    return Object.fromEntries(Object.entries(settings.profiles ?? {}).filter(([, p]) => p?.type === 'openai-compatible').map(([id, p]) => {
      const record = own(secrets, id)
      const baseUrl = urlOf(p)
      // null fails key validation, so a legacy profile also cannot accidentally send a keyless request.
      const key = typeof record === 'string' ? null : record && record.baseUrl === baseUrl ? record.key : undefined
      return [id, { type: p.type, label: p.label, baseUrl, model: p.model, contextCap: p.contextCap, revision: revisionOf(p), destinationVersion: p.destinationVersion, key }]
    }))
  }
  // File edits bypass saveProfile. Bind legacy keys before use and retire keys for changed URLs.
  function keyChanges(settings, secrets) {
    const changes = []
    for (const [id, record] of Object.entries(secrets)) {
      const profile = own(settings.profiles, id)
      if (profile?.type !== 'openai-compatible') continue
      const baseUrl = urlOf(profile)
      if (typeof record === 'string' && validEndpoint(baseUrl)) changes.push([id, { baseUrl, key: record }])
      else if (record && typeof record === 'object' && record.baseUrl !== baseUrl) changes.push([id, null])
    }
    return changes
  }
  let migrationWarningShown = false
  function load() {
    const settings = read(prefs)
    const secrets = read(keys)
    if (keyChanges(settings, secrets).length) {
      try {
        return update(current => {
          const records = read(keys)
          const changes = keyChanges(current, records)
          for (const [id, record] of changes) {
            if (record) records[id] = record
            else delete records[id]
          }
          if (changes.length) write(keys, records)
          migrationWarningShown = false
          return profiles(current, records)
        })
      } catch (err) {
        if (!err.code) throw err
        if (err.code !== 'EEXIST' && !migrationWarningShown) {
          migrationWarningShown = true
          process.emitWarning('Cannot update the engine key file. Check configuration directory permissions and available disk space.')
        }
        // Keep unrelated engines available. A legacy key stays unusable until it is bound.
      }
    }
    return profiles(settings, secrets)
  }
  return {
    settings: () => read(prefs),
    profiles: load,
    saveSettings: patch => update(settings => write(prefs, { ...settings, ...patch })),
    saveProfile(body, reserved) {
      const { id, label, baseUrl, model, key, revision } = body
      if (Object.keys(body).some(k => !['id', 'label', 'baseUrl', 'model', 'key', 'revision', 'type'].includes(k))
        || (body.type !== undefined && body.type !== 'openai-compatible')
        || typeof id !== 'string' || !id || id in Object.prototype || reserved.has(id)
        || typeof label !== 'string' || !label.trim() || !validEndpoint(baseUrl)
        || typeof model !== 'string' || !model.trim() || !validApiKey(key)) return 400
      return update(settings => {
        if (Object.hasOwn(settings.cliProfiles ?? {}, id)) return 400
        const current = own(settings.profiles, id)
        if (current && current.type !== 'openai-compatible') return 400
        if (revision !== revisionOf(current)) return 409
        const originalSecrets = read(keys)
        const secrets = { ...originalSecrets }
        const previous = profiles(settings, secrets)[id]
        const nextKey = key ?? (previous?.baseUrl === baseUrl ? previous.key : undefined)
        if (nextKey) secrets[id] = { baseUrl, key: nextKey }
        else delete secrets[id]
        // Remove or bind the credential before publishing its destination, even after a crash.
        write(keys, secrets)
        const profile = { ...current, type: 'openai-compatible', label, baseUrl, model, version: randomUUID() }
        if (previous?.baseUrl !== baseUrl || previous?.model !== model) profile.destinationVersion = profile.version
        try {
          write(prefs, { ...settings, profiles: { ...settings.profiles, [id]: profile } })
        } catch (err) {
          write(keys, originalSecrets)
          throw err
        }
        return 204
      })
    },
  }
}
