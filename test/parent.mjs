// Plays Claude Code in tests: starts the server and relays its stdout, then idles.
// Detached: on Windows, libuv puts a child spawned without it in a job object that kills it with
// its parent, which would end the server before its own shutdown runs.
import { spawn } from 'node:child_process'
const child = spawn(process.execPath, process.argv.slice(2), { stdio: ['ignore', 'pipe', 'inherit'], detached: true, windowsHide: true })
child.stdout.on('data', d => process.stdout.write(d))
process.stdout.write(JSON.stringify({ type: 'pid', pid: child.pid }) + '\n')
setInterval(() => {}, 1000)
