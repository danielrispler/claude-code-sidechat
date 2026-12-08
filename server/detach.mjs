// The middle of startDetached (platform.mjs): starts the command in argv
// detached, prints its pid and exits at once, so the command is no descendant
// of whoever started this one. The command gets this process's stdout as its
// fd 3 and never uses it: the starter sees end-of-file there only once the
// command has exited too.
import { spawn } from 'node:child_process'

const [command, ...args] = process.argv.slice(2)
const child = spawn(command, args, { detached: true, stdio: ['ignore', 'ignore', 'ignore', 1], windowsHide: true })
child.on('error', () => process.exit(1))
child.on('spawn', () => process.stdout.write(`${child.pid}\n`, () => process.exit(0)))
child.unref()
