// Space identity and labels (v1.1). A space groups one local repository copy
// including its linked worktrees, or one non-Git starting folder. The same
// lookup supplies the window title and the navigation labels.

import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, resolve } from 'node:path'

const git = (cwd, args, env) => new Promise(done =>
  execFile('git', args, { cwd, env: { ...process.env, ...env }, timeout: 5000, windowsHide: true },
    (err, out) => done(err ? undefined : out.trim())))

// `native` expands Windows 8.3 short names (RUNNER~1), which the JS realpath leaves alone.
const canonical = path => { try { return realpathSync.native(path) } catch { return resolve(path) } }

// { id, label, path, branch } for a starting folder. `id` is the canonical Git common
// directory (so linked worktrees share it) or the canonical folder outside Git; `label`
// is the main checkout's name or the folder's basename; `path` is the main checkout
// or the folder; `branch` is the branch, the short commit on a detached HEAD, or
// undefined outside Git.
export async function lookupSpace(cwd, { env } = {}) {
  const folder = canonical(cwd)
  const common = await git(folder, ['rev-parse', '--git-common-dir'], env)
  if (!common) return { id: folder, label: basename(folder), path: folder, branch: undefined }
  const id = canonical(isAbsolute(common) ? common : resolve(folder, common))
  const bare = basename(id) !== '.git'
  const path = bare ? id : dirname(id)
  let branch = await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD'], env)
  if (branch === 'HEAD') branch = await git(folder, ['rev-parse', '--short', 'HEAD'], env)
  return { id, label: basename(path).replace(/\.git$/, ''), path, branch }
}

// Display labels, in order. Identical labels gain the fewest parent folders that tell them apart.
export function labelSpaces(spaces) {
  const parents = spaces.map(s => dirname(s.path).split(/[\\/]/).filter(Boolean))
  return spaces.map((space, i) => {
    const peers = spaces.map((_, j) => j).filter(j => j !== i && spaces[j].label === space.label && spaces[j].id !== space.id)
    if (!peers.length) return space.label
    let depth = 1
    const tail = j => parents[j].slice(-depth).join('/')
    while (depth < parents[i].length && peers.some(j => tail(j) === tail(i))) depth++
    return `${space.label} (${tail(i)})`
  })
}

// Per-space session labels: the branch (or "session" outside Git). Sessions that share
// one get numbers, taken lowest-free when they join and kept until they leave or move.
export function sessionLabels() {
  const live = new Map() // key -> { space, base, n }
  const same = (space, base) => [...live.values()].filter(e => e.space === space && e.base === base)
  const number = e => same(e.space, e.base).length > 1 || e.n > 1 ? e.n : undefined
  return {
    set(key, space, branch) {
      const base = branch || 'session'
      const old = live.get(key)
      if (old?.space === space && old.base === base) return
      live.delete(key)
      const taken = new Set(same(space, base).map(e => e.n))
      let n = 1
      while (taken.has(n)) n++
      live.set(key, { space, base, n })
    },
    remove: key => { live.delete(key) },
    // Outside Git, the label as a window string key ("session", "session #2"), so a pack translates it.
    keyedLabel(key) {
      const n = number(live.get(key))
      return n ? { key: 'numberedSession', values: { n } } : { key: 'session' }
    },
    label(key) {
      const e = live.get(key)
      if (!e) return undefined
      return number(e) ? `${e.base} #${e.n}` : e.base
    },
  }
}
