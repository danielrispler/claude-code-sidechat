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
