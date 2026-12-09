// Navigating spaces and selecting the calling terminal (SPEC #19: Window,
// spaces and sessions), through the production bridge, daemon and HTTP/SSE
// with independently killable parents and a recorded browser launcher.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { modPost, openWindow, terminals, waitFor } from './clients.mjs'

const folder = () => mkdtempSync(join(tmpdir(), 'sc-cwd-'))
const open = c => modPost(c, '/open').then(r => r.json())
const selects = w => w.frames().filter(f => f.event === 'select').map(f => f.data.tab)
// What the launched browser does: load the page its launch code names, then open the stream.
async function browse(url) {
  const page = await fetch(url)
  assert.equal(page.status, 200)
  const shown = (await page.text()).match(/let tab = '([0-9a-f]*)'/)[1]
  const w = await openWindow(new URL(url).origin, page.headers.get('set-cookie').split(';')[0])
  return { w, shown }
}

test('with a window open, a terminal\'s /open selects its tab there, says which one, and launches nothing', async () => {
  const t = terminals()
  try {
    const cwd = folder()
    const a = await t.start({}, ['--session', 'session-a', '--cwd', cwd])
    const b = await t.start({}, ['--session', 'session-b', '--cwd', cwd])
    const first = await open(a)
    assert.equal(first.state, 'app')
    const { w, shown } = await browse(t.launches()[0])
    try {
      assert.equal(shown, a.result.tab, 'the launched window opens on the tab that launched it')
      assert.ok(await waitFor(() => w.snapshot(b.result.tab)))
      const second = await open(b)
      assert.equal(second.state, 'already-open')
      assert.deepEqual(second.selected, { space: basename(realpathSync.native(cwd)), label: 'session #2' }, 'the non-Git folder, second session in it')
      assert.ok(await waitFor(() => selects(w).length === 1), w.raw())
      assert.deepEqual(selects(w), [b.result.tab])
      assert.deepEqual(w.tabs().at(-1).find(e => e.tab === b.result.tab).labelMessage, { key: 'numberedSession', values: { n: 2 } })
      assert.equal(t.launches().length, 1, 'no second window')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('simultaneous joins launch one window, which selects the later caller once it connects; closing it and reopening from B restores both tabs on B', async () => {
  const t = terminals()
  try {
    const cwd = folder()
    const [a, b] = await Promise.all([
      t.start({}, ['--session', 'session-a', '--cwd', cwd]),
      t.start({}, ['--session', 'session-b', '--cwd', cwd]),
    ])
    assert.equal(a.result.url, b.result.url, 'one daemon')
    const opens = [open(a), open(b)]
    const answered = []
    opens.forEach((p, i) => p.then(r => answered.push([i, r])))
    assert.ok(await waitFor(() => answered.length === 1), 'the first launch answers')
    const [[launcher, launched]] = answered
    assert.equal(launched.state, 'app')
    await new Promise(r => setTimeout(r, 1000))
    assert.equal(answered.length, 1, 'the other caller waits for the launched window')
    assert.equal(t.launches().length, 1, 'and launches nothing meanwhile')

    const { w, shown } = await browse(t.launches()[0])
    const waiter = [a, b][1 - launcher]
    try {
      assert.equal(shown, [a, b][launcher].result.tab)
      const [, other] = (await Promise.all(opens)).map((r, i) => [i, r]).find(([i]) => i !== launcher)
      assert.equal(other.state, 'already-open')
      assert.ok(await waitFor(() => selects(w).length === 1))
      assert.deepEqual(selects(w), [waiter.result.tab], 'the window selects the caller that waited')
      assert.equal(t.launches().length, 1, 'one launch for both joins')
    } finally { await w.close() }

    // The window closed: B's next /open launches again, on B, with both tabs.
    assert.ok(await waitFor(async () => (await open(b)).state === 'app'), 'a closed window is launched again')
    const again = await browse(t.launches().at(-1))
    try {
      assert.equal(again.shown, b.result.tab, 'the reopened window selects B')
      assert.ok(await waitFor(() => again.w.snapshot(a.result.tab) && again.w.snapshot(b.result.tab)), 'and restores both tabs')
      assert.deepEqual(again.w.tabs().at(-1).map(e => e.tab).sort(), [a.result.tab, b.result.tab].sort())
    } finally { await again.w.close() }
  } finally { t.cleanup() }
})

test('a launched window that never connects holds later launches only until the launch wait runs out', async () => {
  const t = terminals({ SIDECHAT_LAUNCH_WAIT_MS: '1500' })
  try {
    const cwd = folder()
    const a = await t.start({}, ['--session', 'session-a', '--cwd', cwd])
    const b = await t.start({}, ['--session', 'session-b', '--cwd', cwd])
    assert.equal((await open(a)).state, 'app')
    const started = Date.now()
    assert.equal((await open(b)).state, 'app', 'nothing connected: B launches its own')
    assert.ok(Date.now() - started >= 1000, 'but only after the wait')
    assert.equal(t.launches().length, 2)
  } finally { t.cleanup() }
})

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim()

test('real repositories: worktrees share their main checkout\'s space, same-named clones and a non-Git folder are told apart, and each /open names its space and label', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sc-repos-')))
  const main = join(base, 'alpha', 'app')
  mkdirSync(main, { recursive: true })
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'commit', '-q', '--allow-empty', '-m', 'one')
  const worktree = join(base, 'alpha', 'app-feature')
  git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree)
  const clone = join(base, 'beta', 'app')
  git(base, 'clone', '-q', main, clone)
  const detached = join(base, 'alpha', 'app-detached')
  git(main, 'worktree', 'add', '-q', '--detach', detached)
  const notes = join(base, 'notes')
  mkdirSync(notes)
  // The daemon inherits the first bridge's environment: no Git above the fixtures.
  const t = terminals({ GIT_CEILING_DIRECTORIES: base })
  try {
    const enter = (session, cwd) => t.start({}, ['--session', session, '--cwd', cwd])
    const one = await enter('s-one', main)
    const two = await enter('s-two', main)
    const feature = await enter('s-feature', worktree)
    const head = await enter('s-detached', detached)
    const cloned = await enter('s-clone', clone)
    const plain = await enter('s-notes', notes)
    const all = [one, two, feature, head, cloned, plain]
    assert.equal((await open(one)).state, 'app')
    const { w } = await browse(t.launches()[0])
    try {
      const said = await Promise.all(all.map(open))
      assert.deepEqual(said.map(r => r.state), Array(6).fill('already-open'))
      assert.deepEqual(said.map(r => r.selected), [
        { space: 'app (alpha)', label: 'main #1' },
        { space: 'app (alpha)', label: 'main #2' },
        { space: 'app (alpha)', label: 'feature' },
        { space: 'app (alpha)', label: git(main, 'rev-parse', '--short', 'HEAD') },
        { space: 'app (beta)', label: 'main' },
        { space: 'notes', label: 'session' },
      ])
      assert.ok(await waitFor(() => w.tabs().at(-1)?.length === 6 && w.tabs().at(-1).every(e => e.space)))
      const ids = w.tabs().at(-1).map(e => e.space.id)
      assert.equal(new Set(ids.slice(0, 4)).size, 1, 'the checkout and its worktrees are one space')
      assert.equal(new Set(ids).size, 3, 'the clone and the plain folder are spaces of their own')
    } finally { await w.close() }
  } finally { t.cleanup() }
})
