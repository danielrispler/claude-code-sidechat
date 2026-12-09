import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

type Pushed = { uuid: string; n: number }

declare const setTimeout: (run: () => void, ms: number) => unknown

// Stands in for the engine and the sidechat bridge: its attached line
// comes over the spawned child's stdout, and every POST the mod makes is kept.
// `fails(body)` makes that /mirror post fail; `later` is a bridge line printed after attaching.
function fakeServer(on: On, opts: { session?: () => string; rows?: () => unknown[]; fails?: (body: any) => boolean; later?: Promise<string> } = {}) {
  const posts: { path: string; body: any }[] = []
  let release = () => {}
  const held = new Promise<void>(r => { release = r })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: opts.session?.() ?? 's1' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: (opts.rows?.() ?? []) as never }))
  on('clock.sleep', () => new Promise(() => {}))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } as never }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"type":"attached","role":"started","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t1","token":"t"}\n' }
    if (opts.later) yield { stream: 'stdout' as const, text: await opts.later }
    await held
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', (_, e) => {
    const path = new URL(e.url).pathname
    const body = JSON.parse(String(e.init?.body ?? '{}'))
    posts.push({ path, body })
    if (path === '/mirror' && opts.fails?.(body)) return { value: { status: 503, ok: false, headers: {}, text: '' } }
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  return { posts, release, mirror: () => posts.filter(p => p.path === '/mirror') }
}

type Door = 'prompt' | 'queue' | 'response' | 'tool-result' | 'attachment' | 'hook-context' | 'compaction' | 'notice'
const append = ($: any, uuid: string, door: Door, type: 'user' | 'assistant' | 'attachment' | 'system', content: unknown[], agentId?: string) =>
  $.session.append({ uuid, door, agentId, origin: { kind: 'model', model: 'm' }, message: { type, content } })

const open = ($: any, args = '') =>
  $.command.run({ command: 'sidechat', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

test('the mirror keeps prompts, replies, tool steps and AskUserQuestion, and drops subagent, thinking, attachment and hook rows', async ($, on) => {
  const fake = fakeServer(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'q1', 'queue', 'user', [{ type: 'text', text: 'fix the bug' }])
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'fix the bug' }])
  await append($, 'a1', 'attachment', 'attachment', [{ type: 'text', text: '<system-reminder>env</system-reminder>' }])
  await append($, 'r1', 'response', 'assistant', [{ type: 'thinking', thinking: 'hmm' }])
  await append($, 'r2', 'response', 'assistant', [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }])
  await append($, 's1', 'response', 'assistant', [{ type: 'text', text: 'subagent words' }], 'agent-1')
  await append($, 'r3', 'tool-result', 'user', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a.txt', is_error: false }])
  await append($, 'h1', 'hook-context', 'attachment', [{ type: 'text', text: 'hook said' }])
  await append($, 'r4', 'response', 'assistant', [{ type: 'text', text: 'Fixed.' }])
  await append($, 'r5', 'response', 'assistant', [{ type: 'tool_use', id: 'tu2', name: 'AskUserQuestion', input: { questions: [{ question: 'Ship it?' }] } }])
  await append($, 'c1', 'compaction', 'system', [{ type: 'text', text: 'summary' }])

  await open($)
  const [load] = fake.mirror()
  expect(load?.body.session).toBe('s1')
  expect(load?.body.isOpening).toBe(true)
  expect(load?.body.blocks).toEqual([
    { kind: 'prompt', uuid: 'p1', index: 0, text: 'fix the bug', n: 1 },
    { kind: 'tool', uuid: 'r2', index: 0, toolUseId: 'tu1', tool: 'Bash', input: '{"command":"ls"}', n: 2 },
    { kind: 'tool-result', uuid: 'r3', index: 0, toolUseId: 'tu1', text: 'a.txt', isError: false, n: 3 },
    { kind: 'reply', uuid: 'r4', index: 0, text: 'Fixed.', n: 4 },
    { kind: 'ask', uuid: 'r5', index: 0, toolUseId: 'tu2', input: { questions: [{ question: 'Ship it?' }] }, n: 5 },
  ])
  fake.release()
})

test('after opening, each kept row goes to the server as it lands; a /clear keeps the server and starts the buffer over', async ($, on) => {
  let session = 's1'
  const fake = fakeServer(on, { session: () => session })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'first' }])
  await open($)
  await append($, 'r1', 'response', 'assistant', [{ type: 'text', text: 'live reply' }])

  session = 's2'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await append($, 'p2', 'prompt', 'user', [{ type: 'text', text: 'second' }])
  await open($)

  expect(fake.posts.some(p => p.path === '/end')).toBe(false)
  expect(fake.mirror().map(p => [p.body.session, p.body.isOpening ?? false, p.body.blocks.map((b: { uuid: string }) => b.uuid)])).toEqual([
    ['s1', true, ['p1']],
    ['s1', false, ['r1']],
    ['s2', false, ['p2']],
    ['s2', true, ['p2']],
  ])
  fake.release()
})

test('turns from before the mod loaded come from the session message list as plain history', async ($, on) => {
  const rows = [
    { uuid: 'o1', role: 'user', text: 'old prompt', toolUses: [] },
    { uuid: 'o2', role: 'assistant', text: '', toolUses: [{ tool: 'Read', input: { file_path: 'a.ts' } }] },
    { uuid: 'o3', role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'x', text: 'file', isError: false }] },
    { uuid: 'o4', role: 'assistant', text: 'old reply', toolUses: [] },
    { uuid: 'p1', role: 'user', text: 'new prompt', toolUses: [] },
  ]
  const fake = fakeServer(on, { rows: () => rows })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'new prompt' }])
  await open($)

  const [load] = fake.mirror()
  expect(load?.body.history).toEqual([
    { kind: 'prompt', text: 'old prompt' },
    { kind: 'tool', text: 'Read {"file_path":"a.ts"}' },
    { kind: 'reply', text: 'old reply' },
  ])
  expect(load?.body.blocks).toEqual([{ kind: 'prompt', uuid: 'p1', index: 0, text: 'new prompt', n: 1 }])
  fake.release()
})

test('a mod loaded at session start sends no history', async ($, on) => {
  const fake = fakeServer(on, { rows: () => [{ uuid: 'p1', role: 'user', text: 'hi', toolUses: [] }] })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'hi' }])
  await open($)
  expect(fake.mirror()[0]?.body.history).toEqual([])
  fake.release()
})

test('rows the message list never shows (attachments, hooks) do not hide earlier turns', async ($, on) => {
  const fake = fakeServer(on, { rows: () => [{ uuid: 'o1', role: 'user', text: 'resumed prompt', toolUses: [] }] })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'a1', 'attachment', 'attachment', [{ type: 'text', text: 'env' }])
  await open($)
  expect(fake.mirror()[0]?.body.history).toEqual([{ kind: 'prompt', text: 'resumed prompt' }])
  fake.release()
})

const pushes = (fake: ReturnType<typeof fakeServer>) =>
  fake.mirror().map(p => [p.body.blocks.map((b: Pushed) => [b.uuid, b.n]), p.body.replayThrough])

test('rows whose push failed are replayed, numbered and in order, ahead of the next live rows; once taken they are not sent again', async ($, on) => {
  let lost = 0 // the first push of r1 is lost
  const fake = fakeServer(on, { fails: body => body.blocks.some((b: Pushed) => b.uuid === 'r1') && lost++ === 0 })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'first' }])
  await open($)
  await append($, 'r1', 'response', 'assistant', [{ type: 'text', text: 'lost reply' }])
  await append($, 'p2', 'prompt', 'user', [{ type: 'text', text: 'next' }])
  await append($, 'r2', 'response', 'assistant', [{ type: 'text', text: 'live reply' }])
  for (let i = 0; i < 100 && fake.mirror().length < 4; i++) await new Promise<void>(r => setTimeout(r, 10))
  expect(pushes(fake)).toEqual([
    [[['p1', 1]], undefined],
    [[['r1', 2]], undefined],
    [[['r1', 2], ['p2', 3]], 2],
    [[['r2', 4]], undefined],
  ])
  fake.release()
})

test('when the bridge reconnects, rows whose push failed are replayed at once', async ($, on) => {
  let lost = 0 // the first push of r1 is lost
  let reconnect = () => {}
  const later = new Promise<string>(resolve => { reconnect = () => resolve('{"type":"reconnected"}\n') })
  const fake = fakeServer(on, { fails: body => body.blocks.some((b: Pushed) => b.uuid === 'r1') && lost++ === 0, later })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await open($)
  await append($, 'r1', 'response', 'assistant', [{ type: 'text', text: 'lost reply' }])
  for (let i = 0; i < 100 && fake.mirror().length < 2; i++) await new Promise<void>(r => setTimeout(r, 10))
  reconnect()
  for (let i = 0; i < 100 && fake.mirror().length < 3; i++) await new Promise<void>(r => setTimeout(r, 10))
  expect(pushes(fake).at(-1)).toEqual([[['r1', 1]], 1])
  fake.release()
})

// A live tab dismissed in the window: the daemon tells the bridge `ended` and
// it exits, while the terminal goes on. Only a bare /sidechat joins again, as
// a fresh attachment with the normal opening load.
test('after a dismissal, nothing is pushed until a bare /sidechat joins again with a fresh bridge and the normal opening load', async ($, on) => {
  const posts: { path: string; token: string; body: any }[] = []
  let spawns = 0
  let dismiss = () => {}
  const dismissed = new Promise<void>(r => { dismiss = r })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => {}))
  on('process.spawn', async function* () {
    const n = ++spawns
    yield { stream: 'stdout' as const, text: `{"type":"attached","role":"joined","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t${n}","token":"token-${n}"}\n` }
    if (n === 1) {
      await dismissed
      yield { stream: 'stdout' as const, text: '{"type":"ended"}\n' }
      return { value: { code: 0, signal: null } }
    }
    await new Promise<never>(() => {})
  })
  on('http.fetch', (_, e) => {
    const headers = (e.init?.headers ?? {}) as Record<string, string>
    posts.push({ path: new URL(e.url).pathname, token: headers['x-sidechat-token'] ?? '', body: JSON.parse(String(e.init?.body ?? '{}')) })
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'first' }])
  await open($)
  dismiss()
  await new Promise<void>(r => setTimeout(r, 50))
  const before = posts.length
  await append($, 'r1', 'response', 'assistant', [{ type: 'text', text: 'while dismissed' }])
  await new Promise<void>(r => setTimeout(r, 50))
  expect(posts.slice(before)).toEqual([])

  await open($)
  expect(spawns).toBe(2)
  const mirrors = posts.filter(p => p.path === '/mirror')
  expect(mirrors.map(p => [p.token, p.body.isOpening ?? false, p.body.blocks.map((b: Pushed) => b.uuid)])).toEqual([
    ['token-1', true, ['p1']],
    ['token-2', true, ['p1', 'r1']],
  ])
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
  expect(posts.filter(p => p.path === '/end').map(p => p.token)).toEqual(['token-2'])
})

// A fresh attachment has taken nothing: when its opening load fails, the next
// push replays the whole buffer, not only what the previous attachment missed.
test('after a rejoin whose opening load failed, the next push replays every block to the new attachment', async ($, on) => {
  const posts: { path: string; token: string; body: any }[] = []
  let spawns = 0
  let dismiss = () => {}
  const dismissed = new Promise<void>(r => { dismiss = r })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => {}))
  on('process.spawn', async function* () {
    const n = ++spawns
    yield { stream: 'stdout' as const, text: `{"type":"attached","role":"joined","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t${n}","token":"token-${n}"}\n` }
    if (n === 1) {
      await dismissed
      yield { stream: 'stdout' as const, text: '{"type":"ended"}\n' }
      return { value: { code: 0, signal: null } }
    }
    await new Promise<never>(() => {})
  })
  on('http.fetch', (_, e) => {
    const headers = (e.init?.headers ?? {}) as Record<string, string>
    const post = { path: new URL(e.url).pathname, token: headers['x-sidechat-token'] ?? '', body: JSON.parse(String(e.init?.body ?? '{}')) }
    posts.push(post)
    if (post.path === '/mirror' && post.token === 'token-2' && post.body.isOpening) return { value: { status: 503, ok: false, headers: {}, text: '' } }
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await append($, 'p1', 'prompt', 'user', [{ type: 'text', text: 'first' }])
  await open($)
  await append($, 'r1', 'response', 'assistant', [{ type: 'text', text: 'taken by the first tab' }])
  for (let i = 0; i < 100 && posts.filter(p => p.path === '/mirror').length < 2; i++) await new Promise<void>(r => setTimeout(r, 10))
  dismiss()
  await new Promise<void>(r => setTimeout(r, 50))

  await open($)
  await append($, 'p2', 'prompt', 'user', [{ type: 'text', text: 'next' }])
  const second = () => posts.filter(p => p.path === '/mirror' && p.token === 'token-2')
  for (let i = 0; i < 100 && second().length < 2; i++) await new Promise<void>(r => setTimeout(r, 10))
  expect(second().map(p => [p.body.isOpening ?? false, p.body.blocks.map((b: Pushed) => [b.uuid, b.n]), p.body.replayThrough])).toEqual([
    [true, [['p1', 1], ['r1', 2]], undefined],
    [false, [['p1', 1], ['r1', 2], ['p2', 3]], 2],
  ])
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
})

test('a repeated Send submits once as the user and takes its uuid from the matching Sidechat prompt', async ($, on) => {
  const text = 'Review the diff.'
  const line = JSON.stringify({ type: 'send', id: 'send-1', session: 's1', text }) + '\n'
  let deliver!: (lines: string) => void
  const fake = fakeServer(on, { later: new Promise(r => { deliver = r }) })
  const submitted: unknown[] = []
  let resolveSubmit!: () => void
  const held = new Promise<void>(r => { resolveSubmit = r })
  on('prompt.submit', async (_, e) => {
    submitted.push([e.text, e.origin])
    await held
    return { text: e.text }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await open($)
  deliver(line + line)
  for (let i = 0; i < 20 && !submitted.length; i++) await new Promise<void>(r => setTimeout(r, 5))
  const origin = { kind: 'plugin' as const, name: 'sidechat', asUser: true }
  for (const [uuid, name, content, agentId] of [
    ['foreign', 'elsewhere', text], ['sub', 'sidechat', text, 'child'],
    ['different', 'sidechat', 'Other text'], ['row-17', 'sidechat', text],
  ] as const) {
    await $.session.append({ uuid, door: 'prompt', agentId, origin: { ...origin, name },
      message: { type: 'user', content: [{ type: 'text', text: content }] } } as never)
  }
  resolveSubmit()
  await new Promise<void>(r => setTimeout(r, 50))
  expect(submitted).toEqual([[text, origin]])
  expect(fake.posts.filter(p => p.path === '/send-result').map(p => p.body)).toEqual([
    { id: 'send-1', state: 'accepted', uuid: 'row-17' },
  ])
  await $.turn.start({ turnId: 'one', text } as never)
  await $.turn.complete({ turnId: 'one', answer: 'Done' } as never)
  await $.turn.start({ turnId: 'two', text: 'Another turn' } as never)
  await $.turn.complete({ turnId: 'two', answer: 'Done' } as never)
  expect(fake.posts.filter(p => p.path === '/turn' && p.body.state === 'completed').map(p => p.body)).toEqual([
    { session: 's1', cwd: '/repo', turnId: 'one', state: 'completed', sendId: 'send-1' },
    { session: 's1', cwd: '/repo', turnId: 'two', state: 'completed' },
  ])
  fake.release()
})

test('without an append, the submit result reports acceptance or failure', async ($, on) => {
  let deliver!: (lines: string) => void
  const fake = fakeServer(on, { later: new Promise(r => { deliver = r }) })
  on('prompt.submit', (_, e) => {
    if (e.text === 'refused') return { drop: 'engine refused' }
    return { text: e.text }
  })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await open($)
  deliver(['ok', 'refused'].map(text => JSON.stringify({ type: 'send', session: 's1', id: text, text }) + '\n').join(''))
  const results = () => fake.posts.filter(p => p.path === '/send-result').map(p => p.body)
  for (let i = 0; i < 20 && results().length < 2; i++) await new Promise<void>(r => setTimeout(r, 5))
  expect(results().find(x => x.id === 'ok')).toEqual({ id: 'ok', state: 'accepted' })
  expect(results().find(x => x.id === 'refused')).toEqual({ id: 'refused', state: 'failed', reason: 'error' })
  fake.release()
})

test('only main-session turns report their start and completion to the daemon', async ($, on) => {
  const fake = fakeServer(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await open($)
  await $.turn.start({ turnId: 'main', text: 'begin' } as never)
  await $.turn.start({ turnId: 'child', text: 'help', agentId: 'a' } as never)
  await $.turn.complete({ answer: 'done', turnId: 'child', agentId: 'a' } as never)
  await $.turn.complete({ answer: 'done', turnId: 'main' } as never)
  expect(fake.posts.filter(p => p.path === '/turn').map(p => p.body)).toEqual([
    { session: 's1', cwd: '/repo', turnId: 'main', state: 'started' },
    { session: 's1', cwd: '/repo', turnId: 'main', state: 'completed' },
  ])
  fake.release()
})
