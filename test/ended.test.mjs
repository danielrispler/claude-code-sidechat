// Ended tabs, dismissal and the final shutdown (SPEC #19: Window, spaces and
// sessions; Failure boundaries), through the production bridge, daemon and
// HTTP/SSE with independently killable terminals and a recorded browser launcher.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { browserPost, cookieOf, isAlive, killRunning, modPost, openWindow, terminals, waitFor } from './clients.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))

const folder = () => mkdtempSync(join(tmpdir(), 'sc-cwd-'))
// Terminals A and B in one folder, asking Claude Haiku by default.
async function joinTwo(t) {
  const cwd = folder()
  mkdirSync(join(t.tmp, 'config'), { recursive: true })
  writeFileSync(join(t.tmp, 'config', 'settings.json'), JSON.stringify({ askEngine: 'claude-haiku' }))
  const a = await t.start({}, ['--session', 'session-a', '--cwd', cwd])
  const b = await t.start({}, ['--session', 'session-b', '--cwd', cwd])
  assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
  assert.equal(b.result?.type, 'attached', JSON.stringify(b.lines))
  return [a, b]
}
const prompt = (uuid, text) => ({ kind: 'prompt', uuid, index: 0, text })
const stateOf = (list, tab) => list?.find(e => e.tab === tab)?.state

test('ending a tab fails its dispatched and Queued Sends in the window and its next snapshot', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    const cookie = await cookieOf(a)
    const tab = a.result.tab
    const w = await openWindow(a.result.url, cookie)
    try {
      const approve = async original => {
        const draft = await (await browserPost(a, cookie, '/send-draft', tab, { original })).json()
        assert.equal((await browserPost(a, cookie, '/send-approve', tab, { draft, english: original })).status, 204)
        return draft.id
      }
      const ids = [await approve('In flight'), await approve('Waiting')]
      assert.equal((await modPost(a, '/end')).status, 204)
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), tab) === 'ended'))
      const failed = sends => sends.filter(s => s.state === 'failed' && s.reason === 'session-ended').map(s => s.id)
      assert.deepEqual(failed(w.tab(tab).filter(f => f.event === 'send').map(f => f.data)), ids)
      const reopened = await openWindow(b.result.url, cookie)
      try {
        assert.ok(await waitFor(() => reopened.snapshot(tab)))
        assert.deepEqual(failed(reopened.snapshot(tab).sends), ids)
        assert.equal((await browserPost(b, cookie, '/send-resend', tab, { id: ids[0] })).status, 410)
        assert.equal((await browserPost(b, cookie, '/send-discard', tab, { id: ids[0] })).status, 204)
        assert.ok(await waitFor(() => reopened.tab(tab).some(f => f.event === 'send'
          && f.data.id === ids[0] && f.data.state === 'discarded')))
      } finally { await reopened.close() }
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('a terminal that ends leaves its tab Ended at once, readable in a reopened window while another terminal lives, and taking no writes', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [prompt('pa', 'GOAL-A')], isOpening: true })).status, 204)
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(b.result.tab)))
      assert.equal((await modPost(a, '/end')).status, 204)
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), a.result.tab) === 'ended'), w.raw())
      assert.ok(!w.tabs().some(l => stateOf(l, a.result.tab) === 'reconnecting'), 'a confirmed end skips Reconnecting')
    } finally { await w.close() }
    const again = await openWindow(b.result.url, cookie)
    try {
      assert.ok(await waitFor(() => again.snapshot(a.result.tab)), again.raw())
      assert.equal(stateOf(again.tabs().at(-1), a.result.tab), 'ended')
      assert.deepEqual(again.snapshot(a.result.tab).mirror.blocks.map(x => x.text), ['GOAL-A'], 'its timeline is kept')
    } finally { await again.close() }
    for (const path of ['/ask', '/settings', '/translate', '/new-chat']) {
      assert.equal((await browserPost(a, cookie, path, a.result.tab, { question: 'more' })).status, 410, `${path} on an ended tab`)
    }
    assert.equal((await modPost(a, '/transcript', { messages: [] })).status, 403, "the ended terminal's credential is revoked")
    assert.ok(isAlive(a.result.pid), 'the daemon stays for the other terminal')
  } finally { t.cleanup() }
})

const answers = (w, tab) => w.tab(tab).filter(f => f.event === 'msg' && f.data.kind === 'answer' && f.data.done).map(f => f.data)

test('dismissing an ended tab removes it and its timeline at once', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    const cookie = await cookieOf(b)
    assert.equal((await modPost(a, '/end')).status, 204)
    const w = await openWindow(b.result.url, cookie)
    try {
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), a.result.tab) === 'ended'), w.raw())
      assert.equal((await browserPost(b, cookie, '/dismiss', a.result.tab, {})).status, 204)
      assert.ok(await waitFor(() => w.tabs().at(-1).length === 1), w.raw())
      assert.deepEqual(w.tabs().at(-1).map(e => e.tab), [b.result.tab])
    } finally { await w.close() }
    const again = await openWindow(b.result.url, cookie)
    try {
      assert.ok(await waitFor(() => again.snapshot(b.result.tab)))
      assert.equal(again.snapshot(a.result.tab), undefined, 'its history is gone')
    } finally { await again.close() }
    assert.equal((await browserPost(b, cookie, '/dismiss', a.result.tab, {})).status, 404, 'once')
  } finally { t.cleanup() }
})

test('dismissing a live tab revokes its attachment, cancels its running Ask and discards its history, while its terminal and the other tab go on', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    assert.equal((await modPost(a, '/mirror', { session: 'session-a', blocks: [prompt('pa', 'GOAL-A')], isOpening: true })).status, 204)
    const cookie = await cookieOf(b)
    const w = await openWindow(b.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab)))
      // The fake terminal answers a question ending in SLOW after 3 s: still running at dismissal.
      assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'why SLOW', engine: { id: 'claude-haiku' } })).status, 204)
      assert.ok(await waitFor(() => a.lines.some(m => m.type === 'haiku')), 'the call reached A')
      assert.equal((await browserPost(b, cookie, '/dismiss', a.result.tab, {})).status, 204)
      assert.ok(await waitFor(() => w.tabs().at(-1).length === 1), w.raw())
      assert.deepEqual(w.tabs().at(-1).map(e => e.tab), [b.result.tab], 'removed, not Ended')
      assert.ok(!w.tabs().some(l => stateOf(l, a.result.tab) === 'ended'))
      assert.ok(await waitFor(() => a.lines.some(m => m.type === 'ended')), "A's bridge is told")
      assert.ok(await waitFor(() => !isAlive(a.bridgePid)), "A's bridge exits")
      assert.equal(a.parent.exitCode, null, "A's terminal keeps running")
      assert.equal((await modPost(a, '/transcript', { messages: [] })).status, 403, "A's credential is revoked")
      await new Promise(r => setTimeout(r, 3500))
      assert.ok(!answers(w, a.result.tab).some(m => m.text === 'claude haiku answer'), 'the late answer lands nowhere')
      assert.equal((await modPost(b, '/transcript', { messages: [] })).status, 204, 'B keeps working')
    } finally { await w.close() }
    const again = await openWindow(b.result.url, cookie)
    try {
      assert.ok(await waitFor(() => again.snapshot(b.result.tab)))
      assert.equal(again.snapshot(a.result.tab), undefined, 'its history is discarded')
    } finally { await again.close() }
  } finally { t.cleanup() }
})

// Starts an Investigate in `c`'s tab whose stand-in Claude (test/stub-investigate.mjs)
// starts a grandchild and idles; resolves with both pids once they are known.
async function investigateTree(c, cookie, pidsFile) {
  rmSync(pidsFile, { force: true })
  const question = 'which files?'
  const quote = await browserPost(c, cookie, '/investigate', c.result.tab, { question })
  assert.equal(quote.status, 200)
  const { confirmation } = await quote.json()
  assert.equal((await browserPost(c, cookie, '/investigate', c.result.tab, { question, confirmation })).status, 204)
  assert.ok(await waitFor(() => existsSync(pidsFile) && readFileSync(pidsFile, 'utf8')), 'the Investigate started its tree')
  return JSON.parse(readFileSync(pidsFile, 'utf8'))
}

test('with no window open, a dying terminal kills only the helper tree its tab owned and the other stays usable; the last one dying stops the daemon and its trees', async () => {
  const pidsFile = join(mkdtempSync(join(tmpdir(), 'sc-tree-')), 'tree.json')
  const t = terminals({ SIDECHAT_STUB_CLAUDE: join(here, 'stub-investigate.mjs'), SIDECHAT_TREE_PIDS: pidsFile })
  const trees = []
  try {
    const [a, b] = await joinTwo(t)
    const cookie = await cookieOf(a)
    const ofA = await investigateTree(a, cookie, pidsFile)
    trees.push(ofA)
    const ofB = await investigateTree(b, cookie, pidsFile)
    trees.push(ofB)
    a.kill()
    assert.ok(await waitFor(() => !isAlive(ofA.child) && !isAlive(ofA.grandchild)), "A's tree died with its attachment")
    assert.ok(isAlive(ofB.child) && isAlive(ofB.grandchild), "B's tree is untouched")
    assert.equal((await modPost(b, '/transcript', { messages: [] })).status, 204, 'B stays usable')
    b.kill()
    assert.ok(await waitFor(() => !isAlive(a.result.pid)), 'the daemon exits after the last terminal, with no window')
    assert.ok(await waitFor(() => !isAlive(ofB.child) && !isAlive(ofB.grandchild)), "B's tree is gone too")
  } finally {
    t.cleanup()
    for (const tree of trees) for (const pid of Object.values(tree)) killRunning(pid)
  }
})

test('the last terminal ending tells the open window the daemon is stopping before its stream closes', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    const w = await openWindow(a.result.url, await cookieOf(a))
    try {
      assert.ok(await waitFor(() => w.snapshot(b.result.tab)))
      assert.equal((await modPost(a, '/end')).status, 204)
      assert.ok(await waitFor(() => stateOf(w.tabs().at(-1), a.result.tab) === 'ended'))
      assert.ok(!w.frames().some(f => f.event === 'shutdown'), 'not while B lives')
      assert.equal((await modPost(b, '/end')).status, 204)
      assert.ok(await waitFor(() => w.frames().some(f => f.event === 'shutdown')), w.raw())
      assert.ok(await waitFor(() => !isAlive(a.result.pid)), 'and exits')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('dismissing the last live tab stops the daemon, while its terminal keeps running', async () => {
  const t = terminals()
  try {
    const cwd = folder()
    const a = await t.start({}, ['--session', 'session-a', '--cwd', cwd])
    assert.equal(a.result?.type, 'attached', JSON.stringify(a.lines))
    const cookie = await cookieOf(a)
    const w = await openWindow(a.result.url, cookie)
    try {
      assert.ok(await waitFor(() => w.snapshot(a.result.tab)))
      assert.equal((await browserPost(a, cookie, '/dismiss', a.result.tab, {})).status, 204)
      assert.ok(await waitFor(() => w.frames().some(f => f.event === 'shutdown')), w.raw())
      assert.ok(await waitFor(() => !isAlive(a.result.pid)), 'the daemon exits')
      assert.ok(await waitFor(() => !isAlive(a.bridgePid)), 'the bridge exits')
      assert.equal(a.parent.exitCode, null, 'the terminal keeps running')
    } finally { await w.close() }
  } finally { t.cleanup() }
})

test('a terminal joining again after its tab was dismissed gets a new tab with a fresh Ask thread and the normal opening Mirror', async () => {
  const t = terminals()
  try {
    const [a, b] = await joinTwo(t)
    const cookie = await cookieOf(b)
    const w = await openWindow(b.result.url, cookie)
    try {
      assert.equal((await browserPost(a, cookie, '/ask', a.result.tab, { question: 'first question', engine: { id: 'claude-haiku' } })).status, 204)
      assert.ok(await waitFor(() => answers(w, a.result.tab).length === 1))
      assert.equal((await browserPost(b, cookie, '/dismiss', a.result.tab, {})).status, 204)
      assert.ok(await waitFor(() => w.tabs().at(-1).length === 1))
      // The same terminal's next /sidechat: a new bridge, and the mod's opening load.
      const again = await t.start({}, ['--session', 'session-a', '--cwd', folder()])
      assert.equal(again.result?.type, 'attached', JSON.stringify(again.lines))
      assert.notEqual(again.result.tab, a.result.tab, 'a new tab')
      assert.equal((await modPost(again, '/mirror', { session: 'session-a', blocks: [prompt('pa', 'GOAL-A')], isOpening: true })).status, 204)
      assert.ok(await waitFor(() => w.snapshot(again.result.tab)), w.raw())
      assert.deepEqual(w.snapshot(again.result.tab).chat, [], 'a fresh Ask thread')
      assert.ok(await waitFor(() => w.tab(again.result.tab).some(f => f.event === 'block' && f.data.text === 'GOAL-A')), w.raw())
      const block = w.tab(again.result.tab).find(f => f.event === 'block' && f.data.text === 'GOAL-A').data
      assert.equal(block.isEarlier, true, 'opening history, translatable by hand')
    } finally { await w.close() }
  } finally { t.cleanup() }
})
