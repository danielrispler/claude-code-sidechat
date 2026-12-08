import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { labelSpaces, lookupSpace, sessionLabels } from '../server/space.mjs'

const root = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'sidechat-space-')))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()
const repoAt = (dir, branch = 'main') => {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', branch)
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'one')
  return dir
}

test('a linked worktree shares its main checkout space and labels it by the main checkout', async () => {
  const base = root()
  const main = repoAt(join(base, 'my-repo'))
  const wt = join(base, 'my-repo-feature')
  git(main, 'worktree', 'add', '-q', '-b', 'feature', wt)
  const a = await lookupSpace(main)
  const b = await lookupSpace(join(wt))
  assert.equal(a.id, b.id)
  assert.equal(b.label, 'my-repo')
  assert.equal(a.branch, 'main')
  assert.equal(b.branch, 'feature')
  assert.equal((await lookupSpace(wt)).id, (await lookupSpace(join(main))).id)
})

test('a subfolder of a repository is the same space as its root', async () => {
  const main = repoAt(join(root(), 'proj'))
  mkdirSync(join(main, 'src'))
  assert.equal((await lookupSpace(join(main, 'src'))).id, (await lookupSpace(main)).id)
})

test('independent clones with the same basename are different spaces, told apart by the shortest parent path', async () => {
  const base = root()
  const one = repoAt(join(base, 'alpha', 'app'))
  const two = repoAt(join(base, 'beta', 'app'))
  const [a, b] = [await lookupSpace(one), await lookupSpace(two)]
  assert.notEqual(a.id, b.id)
  assert.equal(a.label, 'app')
  const labels = labelSpaces([a, b])
  assert.deepEqual(labels, ['app (alpha)', 'app (beta)'])
})

test('labels use as many parent segments as needed and leave unique names alone', () => {
  const spaces = [
    { id: '1', label: 'app', path: '/w/x/one/app' },
    { id: '2', label: 'app', path: '/w/y/one/app' },
    { id: '3', label: 'other', path: '/w/x/other' },
  ]
  assert.deepEqual(labelSpaces(spaces), ['app (x/one)', 'app (y/one)', 'other'])
})

test('a non-Git folder is a space by its canonical folder, labelled by its basename, with no branch', async () => {
  const base = root()
  const plain = join(base, 'notes')
  mkdirSync(plain)
  const s = await lookupSpace(plain, { env: { GIT_CEILING_DIRECTORIES: base } })
  assert.equal(s.label, 'notes')
  assert.equal(s.branch, undefined)
  assert.equal(s.id, plain)
  assert.equal(s.path, plain)
})

test('a detached HEAD reports the short commit', async () => {
  const main = repoAt(join(root(), 'r'))
  git(main, 'checkout', '-q', '--detach')
  assert.equal((await lookupSpace(main)).branch, git(main, 'rev-parse', '--short', 'HEAD'))
})

test('sessions on the same branch in one space get stable numbers that survivors keep', () => {
  const labels = sessionLabels()
  labels.set('a', 'space1', 'feature')
  assert.equal(labels.label('a'), 'feature')
  labels.set('b', 'space1', 'feature')
  labels.set('c', 'space1', 'feature')
  labels.set('x', 'space2', 'feature')
  assert.deepEqual(['a', 'b', 'c', 'x'].map(k => labels.label(k)), ['feature #1', 'feature #2', 'feature #3', 'feature'])
  labels.remove('a')
  assert.equal(labels.label('b'), 'feature #2', 'survivors are not renumbered')
  labels.set('d', 'space1', 'feature')
  assert.equal(labels.label('d'), 'feature #1', 'a new session takes the lowest free number')
  labels.set('b', 'space1', 'other')
  assert.equal(labels.label('b'), 'other')
})

test('a session outside Git is labelled "session"', () => {
  const labels = sessionLabels()
  labels.set('a', 's', undefined)
  labels.set('b', 's', undefined)
  assert.deepEqual([labels.label('a'), labels.label('b')], ['session #1', 'session #2'])
})
