import { expect, test } from 'claude-code/testing'

declare const setTimeout: (run: () => void, ms: number) => unknown

test('/sidechat [new] is the one command, only a bare one joins, and its answers never reach the main session', async ($, on) => {
  const registered: { name: string; argumentHint?: string }[] = []
  const spawned: string[][] = []
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('command.register', (_, e) => {
    registered.push({ name: e.name, argumentHint: e.argumentHint })
    return { value: { command: e.name } }
  })
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('clock.sleep', () => ({ value: undefined }))
  on('process.spawn', async function* (_, e) {
    spawned.push([...e.argv])
    return { value: { code: 0, signal: null } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(registered).toEqual([{ name: 'sidechat', argumentHint: '[new]' }])

  const run = (args: string) =>
    $.command.run({ command: 'sidechat', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  const fresh = await run('new')
  expect(fresh.isTextDisplayOnly).toBe(true)
  expect(spawned.length).toBe(0)

  const other = await run('open please')
  expect(other.isTextDisplayOnly).toBe(true)
  expect(other.text).toContain('/sidechat new')
  expect(spawned.length).toBe(0)

  const opened = await run('')
  expect(opened.isTextDisplayOnly).toBe(true)
  expect(spawned.length).toBe(1)
  const [argv] = spawned
  expect(argv?.[1]?.endsWith('/server/bridge.mjs')).toBe(true)
  expect(argv?.slice(2)).toEqual(['--session', 'test-session', '--cwd', '/repo'])
})

test('a command sent again runs one model call, and ending the session ends the attachment', async ($, on) => {
  let forks = 0
  const posted: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => undefined))
  on('http.fetch', (_, e) => {
    posted.push(new URL(e.url).pathname)
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('model.fork', () => {
    forks++
    return { value: { isAnswered: true, text: 'answer', usage: {} } as never }
  })
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: '{"type":"attached","role":"started","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t1","token":"t"}\n' }
    yield { stream: 'stdout', text: '{"type":"fork","id":"call-1","prompt":"why?"}\n{"type":"fork","id":"call-1","prompt":"why?"}\n' }
    await new Promise(() => undefined)
    return { value: { code: 0, signal: null } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  await new Promise(r => setTimeout(() => r(undefined), 200))
  expect(forks).toBe(1)
  expect(posted.filter(p => p === '/model-result').length).toBe(1)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'test-session' } as never)
  expect(posted).toContain('/end')
})

// Claude Code's /exit stops the bridge before the session end runs (#49's macOS
// probe); on Windows that stop is a kill no handler sees, so the mod's end is
// the terminal's only confirmed end there.
test('ending the session ends the attachment even when its bridge already stopped', async ($, on) => {
  const posted: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => undefined))
  on('http.fetch', (_, e) => {
    posted.push(new URL(e.url).pathname)
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  let stop = () => {}
  const stopped = new Promise<void>(r => { stop = r })
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: '{"type":"attached","role":"started","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t1","token":"t"}\n' }
    await stopped
    return { value: { code: null, signal: 'SIGTERM' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  stop()
  await new Promise(r => setTimeout(() => r(undefined), 50))
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'test-session' } as never)
  expect(posted).toContain('/end')
})

const usage = { input_tokens: 1599999, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
for (const failure of [{ reason: 'nothing-to-fork' }, { reason: 'empty-reply', usage }] as const) {
  test(`a failed fork forwards ${failure.reason} and any reported usage`, async ($, on) => {
    let report!: (body: unknown) => void
    const result = new Promise<unknown>(resolve => { report = resolve })
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('env.get', () => ({ value: undefined })) // no daemon probe
    on('session.id', () => ({ value: 'test-session' }))
    on('session.cwd', () => ({ value: '/repo' }))
    on('session.messages', () => ({ value: [] }))
    on('clock.sleep', () => new Promise(() => undefined))
    on('http.fetch', (_, e) => {
      if (e.url.endsWith('/model-result')) report(JSON.parse(String(e.init?.body)))
      return { value: { status: 204, ok: true, headers: {}, text: '' } }
    })
    on('model.fork', () => ({ value: { isAnswered: false, ...failure } }))
    on('process.spawn', async function* () {
      yield { stream: 'stdout', text: '{"type":"attached","role":"started","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t1","token":"t"}\n' }
      yield { stream: 'stdout', text: '{"type":"fork","id":"call-1","prompt":"why?"}\n' }
      await new Promise(() => undefined)
      return { value: { code: 0, signal: null } }
    })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    expect(await result).toEqual({ id: 'call-1', ok: false, ...failure })
  })
}

test('/sidechat selects this session in the open window and says which space and tab it selected, launching nothing', async ($, on) => {
  let state = 'already-open'
  let codes = 0
  const runs: string[][] = []
  const posted: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise<never>(() => {}))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"type":"attached","role":"started","pid":1,"generation":"g1","url":"http://127.0.0.1:5555","tab":"t1","token":"t"}\n' }
    await new Promise<never>(() => {})
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('http.fetch', (_, e) => {
    posted.push(e.url)
    let text = ''
    if (e.url.endsWith('/open')) text = JSON.stringify({ state, url: 'http://127.0.0.1:5555', selected: { space: 'app (beta)', label: 'main #2' } })
    if (e.url.endsWith('/launch-code')) text = `http://127.0.0.1:5555/?code=${++codes}`
    return { value: { status: text ? 200 : 204, ok: true, headers: {}, text } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const shown = await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(shown.isTextDisplayOnly).toBe(true)
  expect(shown.text).toBe('sidechat: selected app (beta) · main #2 in the open window: http://127.0.0.1:5555')
  expect(posted).toContain('http://127.0.0.1:5555/open')
  expect(codes).toBe(0)
  state = 'app'
  const launched = await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(launched.text).toBe('sidechat: opened the window on app (beta) · main #2.')
  state = 'failed'
  for (const code of [1, 2]) {
    const manual = await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    expect(manual.text).toBe(`sidechat: could not open a browser; open http://127.0.0.1:5555/?code=${code} yourself.`)
  }
  expect(runs).toEqual([])
})

test('a /clear or resume tells the daemon which session ended, then what the mod reads next, and never runs a call issued for the ended session', async ($, on) => {
  let session = 's1'
  let cwd = '/repo'
  let forks = 0
  const posts: { path: string; body: any }[] = []
  const lines: string[] = []
  let wake = () => {}
  const push = (line: string) => { lines.push(line); wake() }
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: undefined })) // no daemon probe
  on('session.id', () => ({ value: session }))
  on('session.cwd', () => ({ value: cwd }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => undefined))
  on('http.fetch', (_, e) => {
    posts.push({ path: new URL(e.url).pathname, body: JSON.parse(String(e.init?.body ?? '{}')) })
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('model.fork', () => {
    forks++
    return { value: { isAnswered: true, text: 'answer', usage: {} } as never }
  })
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: '{"type":"attached","role":"started","pid":1,"generation":"g1","url":"http://127.0.0.1:1","tab":"t1","token":"t"}\n' }
    for (;;) {
      while (lines.length) yield { stream: 'stdout', text: lines.shift()! }
      await new Promise<void>(r => { wake = r })
    }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  const opened = posts.length

  session = 's2'
  cwd = '/elsewhere'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  push('{"type":"fork","id":"old","prompt":"why?","session":"s1"}\n{"type":"fork","id":"new","prompt":"why?","session":"s2"}\n')
  await new Promise(r => setTimeout(() => r(undefined), 200))

  const after = posts.slice(opened)
  expect(after.filter(p => p.path !== '/model-result')).toEqual([
    { path: '/boundary', body: { session: 's1', reason: 'clear' } },
    { path: '/session', body: { session: 's2', cwd: '/elsewhere' } },
  ])
  expect(forks).toBe(1)
  expect(after.filter(p => p.path === '/model-result').map(p => p.body)).toEqual([
    { id: 'old', ok: false, reason: 'stale-session' },
    { id: 'new', ok: true, text: 'answer', usage: {} },
  ])
})
