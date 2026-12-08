import { existsSync, writeFileSync } from 'node:fs'
let prompt = ''
for await (const chunk of process.stdin) prompt += chunk
const emit = event => console.log(JSON.stringify(event))
const assistant = content => emit({ type: 'assistant', message: { content } })
// What ran (`program`: this stub, or a `claude` found on PATH that imported it) and the environment its terminal gave it.
writeFileSync('invocation.json', JSON.stringify({ args: process.argv.slice(2), prompt, program: process.argv[1], env: { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } }))
if (process.env.SIDECHAT_TREE_PIDS) await import('./tree.mjs')
assistant([{ type: 'text', text: 'Partial answer' }])
assistant([{ type: 'tool_use', id: 'one', name: 'Glob', input: { pattern: '*.md' } }])
emit({ type: 'user', tool_use_result: { filenames: ['notes.md'] }, message: { content: [{ type: 'tool_result', tool_use_id: 'one' }] } })
const steps = process.env.SIDECHAT_CAP ? 19 : 1
for (let i = 0; i < steps; i++) assistant([{ type: 'tool_use', name: 'Read', input: { file_path: 'pending.txt' } }])
// SIDECHAT_INVESTIGATE_GATE: holds the answer, its pid in `investigating.pid`, until a `release` file appears in its directory.
if (process.env.SIDECHAT_INVESTIGATE_GATE) {
  writeFileSync('investigating.pid', String(process.pid))
  while (!existsSync('release')) await new Promise(r => setTimeout(r, 50))
}
if (!process.env.SIDECHAT_TREE_PIDS) emit({ type: 'result', result: 'Final answer', usage: { input_tokens: 4, output_tokens: 2 } })
