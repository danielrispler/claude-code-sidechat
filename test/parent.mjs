// Plays Claude Code in tests: starts the bridge (or another child), relays its
// stdout, and answers its Claude calls the way the mod does, through the
// window address and credential of its `attached` line. SIDECHAT_FAKE_FORK=<reason>
// makes every fork fail with that reason (nothing-to-fork: nothing to fork yet). A prompt ending in SLOW (its
// question) is answered after a delay, as a mod call that can't be aborted would be.
// Detached: on Windows, libuv puts a child spawned without it in a job object that kills it with
// its parent, which would end the server before its own shutdown runs.
import { spawn } from 'node:child_process'
const child = spawn(process.execPath, process.argv.slice(2), { stdio: ['ignore', 'pipe', 'inherit'], detached: true, windowsHide: true })
let server
let buffer = ''
child.stdout.on('data', d => {
  process.stdout.write(d)
  buffer += d
  let nl
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl)
    buffer = buffer.slice(nl + 1)
    let m
    try { m = JSON.parse(line) } catch { continue }
    if (m.type === 'attached') server = m
    if ((m.type === 'fork' || m.type === 'haiku') && server) void answer(m)
  }
})
const answer = async m => {
  if (m.prompt?.endsWith('SLOW')) await new Promise(r => setTimeout(r, 3000))
  const result = m.type === 'fork' && process.env.SIDECHAT_FAKE_FORK
    ? { id: m.id, ok: false, reason: process.env.SIDECHAT_FAKE_FORK }
    : { id: m.id, ok: true, text: `claude ${m.type} answer`, usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } }
  return fetch(`${server.url}/model-result`, { method: 'POST', headers: { 'x-sidechat-token': server.token }, body: JSON.stringify(result) })
}
process.stdout.write(JSON.stringify({ type: 'pid', pid: child.pid }) + '\n')
// Tells the tests its pid is free again, so they never kill it by pid.
child.on('exit', () => process.stdout.write(JSON.stringify({ type: 'bridge-exit' }) + '\n'))
setInterval(() => {}, 1000)
