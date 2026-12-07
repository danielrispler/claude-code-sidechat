import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

declare const setTimeout: (run: () => void, ms: number) => unknown

// The gated probe of the shared daemon (#48), for real terminals (#49): with
// SIDECHAT_DAEMON_PROBE=1, a bare /sidechat attaches through the production
// bridge and reports what a person checks by hand, with no provider call.
function probe(on: On, bridgeLine: string) {
  const state = { id: 's1', cwd: '/repo', spawned: [] as string[][], posts: 0, models: 0 }
  on('env.get', (_, e) => ({ value: e.name === 'SIDECHAT_DAEMON_PROBE' ? '1' : undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.id', () => ({ value: state.id }))
  on('session.cwd', () => ({ value: state.cwd }))
  on('session.messages', () => ({ value: [] }))
  // A ready wait ends after a real second, so a path that never attaches answers instead of hanging.
  on('clock.sleep', () => new Promise(r => setTimeout(() => r({ value: undefined }), 1000)))
  on('http.fetch', () => {
    state.posts++
    return { value: { status: 204, ok: true, headers: {}, text: '' } }
  })
  on('model.fork', () => {
    state.models++
    return { value: { isAnswered: false, reason: 'aborted' } as never }
  })
  on('model.complete', () => {
    state.models++
    return { value: { isAnswered: false, reason: 'aborted' } as never }
  })
  on('process.spawn', async function* (_, e) {
    state.spawned.push([...e.argv])
    yield { stream: 'stdout' as const, text: `{"type":"ping"}\n${bridgeLine}\n` }
    await new Promise<never>(() => {})
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  return state
}

const open = ($: any) =>
  $.command.run({ command: 'sidechat', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

test('the probe attaches through the bridge once and reports the daemon, session id and cwd across a /clear, calling no model', async ($, on) => {
  const state = probe(on, '{"type":"attached","role":"started","pid":4242,"generation":"g1","candidate":4242}')
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const first = await open($)
  expect(first.isTextDisplayOnly).toBe(true)
  expect(state.spawned.length).toBe(1)
  const [argv] = state.spawned
  expect(argv?.[0]).toBe('node')
  expect(argv?.[1]?.endsWith('/server/bridge.mjs')).toBe(true)
  expect(first.text).toContain('started daemon 4242 (generation g1)')
  expect(first.text).toContain('now: session s1, cwd /repo')

  state.id = 's2'
  state.cwd = '/repo/sub'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  const second = await open($)
  expect(state.spawned.length).toBe(1)
  expect(second.text).toContain('started daemon 4242 (generation g1)')
  expect(second.text).toContain('now: session s2, cwd /repo/sub')
  expect(second.text).toContain('session.end clear: ending s1; read s2, cwd /repo/sub')
  expect(second.text).toContain('after session.end clear; read s2, cwd /repo/sub')
  expect(state.models).toBe(0)
  expect(state.posts).toBe(0)
})

test('the probe shows why the bridge could not attach', async ($, on) => {
  probe(on, '{"type":"failed","reason":"foreign","message":"sidechat: something that is not your Sidechat holds /x. Nothing was sent to it."}')
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const shown = await open($)
  expect(shown.isTextDisplayOnly).toBe(true)
  expect(shown.text).toContain('sidechat: something that is not your Sidechat holds /x. Nothing was sent to it.')
})
