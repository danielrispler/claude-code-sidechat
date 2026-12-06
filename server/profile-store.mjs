// All session servers share these files. Serialize read/modify/write and publish each file by rename.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { writePrivateFile } from './platform.mjs'
import { PRESETS } from './openai.mjs'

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
      const key = typeof record === 'string' ? record : record && record.baseUrl === baseUrl ? record.key : undefined
      return [id, { type: p.type, label: p.label, baseUrl, model: p.model, contextCap: p.contextCap, revision: revisionOf(p), destinationVersion: p.destinationVersion, key }]
    }))
  }
  return {
    settings: () => read(prefs),
    profiles: () => profiles(read(prefs), read(keys)),
    saveSettings: patch => update(settings => write(prefs, { ...settings, ...patch })),
    saveProfile(body, reserved) {
      const { id, label, baseUrl, model, key, revision } = body
      if (Object.keys(body).some(k => !['id', 'label', 'baseUrl', 'model', 'key', 'revision', 'type'].includes(k))
        || (body.type !== undefined && body.type !== 'openai-compatible')
        || typeof id !== 'string' || !id || id in Object.prototype || reserved.has(id)
        || typeof label !== 'string' || !label.trim() || !validEndpoint(baseUrl)
        || typeof model !== 'string' || !model.trim() || (key !== undefined && (typeof key !== 'string' || /[^\x20-\x7e]/.test(key)))) return 400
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
