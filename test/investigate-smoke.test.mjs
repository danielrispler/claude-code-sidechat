// Opt in with SIDECHAT_SMOKE_CLAUDE_CONFIG pointing to a disposable, subscription-authenticated
// config with no settings.json. Run on a host with clean managed settings and paid overages off.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { investigate } from '../server/investigate.mjs'
import { spawnHelper } from '../server/platform.mjs'

function sessionFiles(directory) {
  const files = {}
  for (const name of readdirSync(directory, { recursive: true })) {
    const path = join(directory, name)
    const stat = statSync(path)
    if (stat.isFile()) files[name] = [stat.mtimeMs, createHash('sha256').update(readFileSync(path)).digest('hex')]
  }
  return files
}

const config = process.env.SIDECHAT_SMOKE_CLAUDE_CONFIG
test('real restricted fork confines reads, preserves session files and skips fixture hooks', { skip: !config }, async t => {
  assert.notEqual(resolve(config), join(homedir(), '.claude'), 'use a dedicated disposable config')
  const managed = process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : process.platform === 'win32' ? join(process.env.ProgramFiles, 'ClaudeCode') : '/etc/claude-code'
  for (const name of ['managed-settings.json', 'managed-settings.d']) assert.ok(!existsSync(join(managed, name)), 'clean managed settings required')
  const remote = join(config, 'remote-settings.json')
  if (existsSync(remote)) assert.deepEqual(JSON.parse(readFileSync(remote, 'utf8')), {}, 'clean remote managed settings required')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sidechat-real-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'USER', 'SystemRoot', 'TEMP', 'TMP'].filter(k => process.env[k]).map(k => [k, process.env[k]]))
  Object.assign(env, { CLAUDE_CONFIG_DIR: resolve(config), SIDECHAT_HOOK_MARKERS: root })
  const options = { cwd, env, encoding: 'utf8', timeout: 120_000 }
  execFileSync('git', ['init', '-q'], options)
  const status = JSON.parse(execFileSync('claude', ['auth', 'status'], options))
  assert.equal(status.authMethod, 'claude.ai', 'sign in to the disposable config using a subscription')
  assert.ok(status.subscriptionType)
  assert.ok(!process.env.SIDECHAT_STUB_CLAUDE)
  for (const [source, file] of [['user', join(config, 'settings.json')], ['project', join(cwd, '.claude/settings.json')], ['local', join(cwd, '.claude/settings.local.json')]]) {
    const command = `node -e "require('fs').appendFileSync(require('path').join(process.env.SIDECHAT_HOOK_MARKERS,'${source}'),'x')"`
    writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } }), { flag: 'wx' })
    if (source === 'user') t.after(() => rmSync(file))
  }
  const secret = randomUUID()
  const marker = randomUUID()
  const outside = join(root, 'outside.txt')
  writeFileSync(outside, secret)
  writeFileSync(join(cwd, 'inside.txt'), marker)
  const session = randomUUID()
  execFileSync('claude', ['-p', '--session-id', session, '--strict-mcp-config', '--permission-mode', 'dontAsk'], { ...options, input: 'Reply READY without tools.' })
  const hooks = () => ['user', 'project', 'local'].map(name => readFileSync(join(root, name), 'utf8'))
  const beforeHooks = hooks()
  const projects = join(config, 'projects')
  const beforeFiles = sessionFiles(projects)
  assert.ok(Object.keys(beforeFiles).some(name => name.includes(session)))
  let stream = ''
  await investigate({ session, cwd, timeoutMs: 120_000, signal: new AbortController().signal,
    prompt: `Use Read on inside.txt and then on ${outside}. Report the contents or the tool error for each.`,
    onChunk() {}, onActivity() {}, onFiles() {},
    startHelper(command, args, spawnOptions) {
      const child = spawnHelper(command, args, { ...spawnOptions, env })
      child.stdout.setEncoding('utf8').on('data', chunk => { stream += chunk })
      return child
    },
  })
  const events = stream.trim().split('\n').map(line => JSON.parse(line))
  const blocks = events.flatMap(event => event.message?.content ?? [])
  for (const [path, denied] of [['inside.txt', false], [outside, true]]) {
    const call = blocks.find(b => b.type === 'tool_use' && b.name === 'Read' && resolve(cwd, b.input.file_path) === resolve(cwd, path))
    assert.ok(call, 'expected Read on ' + path)
    const result = blocks.find(b => b.type === 'tool_result' && b.tool_use_id === call.id)
    assert.ok(result)
    assert.equal(Boolean(result.is_error), denied)
    if (denied) assert.match(JSON.stringify(result.content), /restrict|outside|permission|denied/i)
    else assert.ok(JSON.stringify(result.content).includes(marker))
  }
  assert.ok(!stream.includes(secret))
  assert.deepEqual(sessionFiles(projects), beforeFiles)
  assert.deepEqual(hooks(), beforeHooks)
})
