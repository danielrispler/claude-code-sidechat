import { expect, test } from 'claude-code/testing'

test('every command answer is display-only, so the main session never sees it', async ($, on) => {
  on('command.register', () => ({ value: { command: 'x' } }))
  on('session.id', () => ({ value: 'test-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('clock.sleep', () => ({ value: undefined }))
  on('process.spawn', async function* () { return { value: { code: 0, signal: null } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const command of ['he-ui', 'he-new']) {
    const r = await $.command.run({ command, args: '' })
    expect(r.isTextDisplayOnly).toBe(true)
  }
})
