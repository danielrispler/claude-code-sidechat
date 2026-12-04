// Stand-in for a developer's CLI engine (agy, gemini-cli, codex…) in tests.
// Reports what it received: its working directory and what was in it, its
// arguments, its stdin, and the content of a `--file <path>` argument.
import { readdirSync, readFileSync } from 'node:fs'
let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', c => { stdin += c })
process.stdin.on('end', () => {
  const args = process.argv.slice(2)
  const i = args.indexOf('--file')
  process.stdout.write(JSON.stringify({
    cwd: process.cwd(),
    files: readdirSync(process.cwd()),
    args,
    stdin,
    file: i >= 0 ? readFileSync(args[i + 1], 'utf8') : undefined,
  }))
})
