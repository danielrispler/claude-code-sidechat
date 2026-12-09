import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { killTree } from './platform.mjs'
import { windowError } from './window-error.mjs'

// Resolve before spawn, on the PATH it runs with: on Windows a bare executable
// can be taken from the child's cwd.
function installedClaude(cwd, path) {
  const repo = realpathSync(cwd)
  for (const dir of (path ?? '').split(delimiter).filter(isAbsolute)) {
    try {
      const exe = realpathSync(join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude'))
      const path = relative(repo, exe)
      if (!(path.startsWith('..' + sep) || isAbsolute(path))) continue
      accessSync(exe, constants.X_OK)
      if (statSync(exe).isFile()) return exe
    } catch { /* Try the next PATH entry. */ }
  }
  throw windowError('investigateExecutable')
}

// `env` is the environment it runs with: its terminal's PATH finds `claude`.
export function investigate({ session, cwd, prompt, signal, startHelper, env = process.env, onChunk, onActivity, onFiles, timeoutMs }) {
  signal.throwIfAborted()
  const args = ['-p', '--resume', session, '--fork-session', '--no-session-persistence',
    '--restricted', '--tools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--output-format', 'stream-json', '--verbose']
  const stub = process.env.SIDECHAT_STUB_CLAUDE
  const child = startHelper(stub ? process.execPath : installedClaude(cwd, env.PATH), stub ? [stub, ...args] : args,
    { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  return new Promise((resolve, reject) => {
    let steps = 0
    const requested = new Map()
    let result
    let stopped = false
    let diagnostic = ''
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    function stop(error) {
      if (stopped) return
      stopped = true
      cleanup()
      void killTree(child)
      reject(error)
    }
    const cancel = () => stop(signal.reason)
    const timer = setTimeout(() => stop(windowError('investigateTimeout')), timeoutMs)
    signal.addEventListener('abort', cancel, { once: true })
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1000) })
    lines.on('line', line => {
      if (stopped || !line.trim()) return
      let event
      try { event = JSON.parse(line) } catch { stop(windowError('investigateStream')); return }
      if (!event || typeof event.type !== 'string') { stop(windowError('investigateStream')); return }
      if (event.type === 'user' && Array.isArray(event.message?.content)) {
        const files = []
        for (const block of event.message.content) {
          if (block?.type !== 'tool_result') continue
          const tool = requested.get(block.tool_use_id)
          requested.delete(block.tool_use_id)
          if (!tool || block.is_error) continue
          const output = event.tool_use_result
          if (tool.name === 'Read') files.push(tool.input?.file_path)
          else if (Array.isArray(output?.filenames)) {
            for (const name of output.filenames) files.push(name)
          }
        }
        onFiles(files.filter(path => typeof path === 'string'))
      }
      if (event.type === 'result') result = event
      if (event.type !== 'assistant') return
      if (!Array.isArray(event.message?.content)) { stop(windowError('investigateStream')); return }
      for (const block of event.message.content) {
        if (!block || typeof block.type !== 'string') { stop(windowError('investigateStream')); return }
        if (block.type === 'text' && typeof block.text === 'string') onChunk(block.text)
        if (block.type !== 'tool_use') continue
        requested.set(block.id, block)
        const path = block.input?.file_path ?? block.input?.path ?? block.input?.pattern
        if (typeof path === 'string') onActivity(path)
        if (++steps >= 20) { stop(windowError('investigateStepLimit')); break }
      }
    })
    child.on('error', stop)
    child.stdin.on('error', err => { if (err.code !== 'EPIPE') stop(err) })
    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    child.on('close', code => {
      cleanup()
      if (stopped) return
      if (code || result?.is_error || typeof result?.result !== 'string') {
        const message = result?.result || diagnostic.trim()
        reject(message ? Error(message) : windowError('investigateNoAnswer'))
      } else resolve(result)
    })
    child.stdin.end(prompt)
  })
}
