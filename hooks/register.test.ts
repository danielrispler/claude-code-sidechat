import { expect, test } from 'claude-code/testing'

test('/sidechat [new] is the one command, and its answers never reach the main session', async ($, on) => {
  const registered: { name: string; argumentHint?: string }[] = []
  let spawns = 0
  on('command.register', (_, e) => {
    registered.push({ name: e.name, argumentHint: e.argumentHint })
    return { value: { command: e.name } }
  })
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('clock.sleep', () => ({ value: undefined }))
  on('process.spawn', async function* () {
    spawns++
    return { value: { code: 0, signal: null } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(registered).toEqual([{ name: 'sidechat', argumentHint: '[new]' }])

  const run = (args: string) =>
    $.command.run({ command: 'sidechat', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  const fresh = await run('new')
  expect(fresh.isTextDisplayOnly).toBe(true)
  expect(spawns).toBe(0)

  const opened = await run('')
  expect(opened.isTextDisplayOnly).toBe(true)
  expect(spawns).toBe(1)
})

test('a fork with nothing to fork reports that reason to the server, so Ask can fall back', async ($, on) => {
  const posted: { url: string; body: unknown }[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => undefined))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('http.fetch', (_, e) => {
    posted.push({ url: e.url, body: JSON.parse(String(e.init?.body ?? '{}')) })
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('model.fork', () => ({ value: { isAnswered: false, reason: 'nothing-to-fork' } }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: '{"type":"ready","url":"http://127.0.0.1:1","token":"t"}\n' }
    yield { stream: 'stdout', text: '{"type":"fork","id":"call-1","prompt":"why?"}\n' }
    await new Promise(() => undefined)
    return { value: { code: 0, signal: null } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  for (let i = 0; i < 50 && !posted.some(p => p.url.endsWith('/model-result')); i++) await new Promise(r => setTimeout(r, 10))
  const result = posted.find(p => p.url.endsWith('/model-result'))
  expect(result?.body).toEqual({ id: 'call-1', ok: false, reason: 'nothing-to-fork' })
})

test('a failed fork forwards its reported usage for the budget estimate', async ($, on) => {
  const posted: { url: string; body: unknown }[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise(() => undefined))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('http.fetch', (_, e) => {
    posted.push({ url: e.url, body: JSON.parse(String(e.init?.body ?? '{}')) })
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('model.fork', () => ({ value: { isAnswered: false, reason: 'empty-reply', usage: { input_tokens: 1599999, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: '{"type":"ready","url":"http://127.0.0.1:1","token":"t"}\n' }
    yield { stream: 'stdout', text: '{"type":"fork","id":"call-1","prompt":"why?"}\n' }
    await new Promise(() => undefined)
    return { value: { code: 0, signal: null } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  for (let i = 0; i < 50 && !posted.some(p => p.url.endsWith('/model-result')); i++) await new Promise(r => setTimeout(r, 10))
  const result = posted.find(p => p.url.endsWith('/model-result'))
  expect(result?.body).toEqual({ id: 'call-1', ok: false, reason: 'empty-reply', usage: { input_tokens: 1599999, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } })
})

test('/sidechat with a window already connected prints where it is and launches nothing', async ($, on) => {
  let state = 'already-open'
  let codes = 0
  const runs: string[][] = []
  const posted: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.messages', () => ({ value: [] }))
  on('clock.sleep', () => new Promise<never>(() => {}))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"type":"ready","url":"http://127.0.0.1:5555","token":"t"}\n' }
    await new Promise<never>(() => {})
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('http.fetch', (_, e) => {
    posted.push(e.url)
    let text = ''
    if (e.url.endsWith('/open')) text = JSON.stringify({ state, url: 'http://127.0.0.1:5555' })
    if (e.url.endsWith('/launch-code')) text = `http://127.0.0.1:5555/?code=${++codes}`
    return { value: { status: text ? 200 : 204, ok: true, headers: {}, text } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const shown = await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(shown.isTextDisplayOnly).toBe(true)
  expect(shown.text).toBe('sidechat window is already open: http://127.0.0.1:5555')
  expect(posted).toContain('http://127.0.0.1:5555/open')
  expect(codes).toBe(0)
  state = 'failed'
  for (const code of [1, 2]) {
    const manual = await $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    expect(manual.text).toBe(`sidechat: could not open a browser; open http://127.0.0.1:5555/?code=${code} yourself.`)
  }
  expect(runs).toEqual([])
})
