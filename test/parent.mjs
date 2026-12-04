// Plays Claude Code in tests: starts the server and relays its stdout, then idles.
import { spawn } from 'node:child_process'
const child = spawn(process.execPath, process.argv.slice(2), { stdio: ['ignore', 'pipe', 'inherit'] })
child.stdout.on('data', d => process.stdout.write(d))
process.stdout.write(JSON.stringify({ type: 'pid', pid: child.pid }) + '\n')
setInterval(() => {}, 1000)
