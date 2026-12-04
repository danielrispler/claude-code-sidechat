// The CLI engine: a command-line tool the developer already uses (agy,
// gemini-cli, codex…), run for Ask only (SPEC: CLI engine). Profiles come only
// from the config file's `cliProfiles` section. The prompt goes on stdin, in a
// `{promptFile}` or as a `{prompt}` argument; the command runs with direct
// arguments, never a shell, so transcript text never meets one.

import { win32 } from 'node:path'

const HEADROOM = 4096 // bytes kept free for what the OS adds to the command line

// A config-file profile, or undefined when it isn't one.
export function readCliProfile(id, p) {
  if (!p || typeof p.command !== 'string' || !p.command) return undefined
  const args = Array.isArray(p.args) ? p.args.filter(a => typeof a === 'string') : []
  // Without stdin or a placeholder the prompt would never reach the CLI.
  if (p.promptVia !== 'stdin' && !args.some(a => /\{prompt(File)?\}/.test(a))) return undefined
  return {
    type: 'cli',
    label: typeof p.label === 'string' && p.label ? p.label : id,
    command: p.command,
    args,
    promptVia: p.promptVia === 'stdin' ? 'stdin' : args.some(a => a.includes('{promptFile}')) ? 'file' : 'argument',
    contextCap: p.contextCap,
  }
}

// Why this profile can't run here, or undefined. Node refuses to spawn a .cmd
// or .bat file without a shell (CVE-2024-27980), and a shell must never see
// transcript text.
export function refusal({ command }, platform = process.platform) {
  if (platform !== 'win32') return undefined
  const ext = win32.extname(command).toLowerCase()
  if (ext !== '.cmd' && ext !== '.bat') return undefined
  return `The CLI engine's command is a ${ext} shim, which can only run through a shell, and a shell must never see transcript text. ` +
    'Point "command" in the config file at the real .exe, or at node.exe with the CLI\'s script as the first argument.'
}

// How many bytes a {prompt} argument may carry: the OS limit, minus the rest
// of the command line and headroom. Windows caps the whole command line at
// 32,767 characters (each byte counted, so never under), Linux one argument
// at 128 KiB (MAX_ARG_STRLEN), macOS arguments plus environment at ARG_MAX.
function fitsArguments(argv, { platform = process.platform, env = process.env } = {}) {
  const bytes = s => Buffer.byteLength(s) + 1
  if (platform === 'linux') return argv.every(a => bytes(a) <= 128 * 1024 - HEADROOM)
  const total = argv.reduce((n, a) => n + bytes(a) + 2, 0) // a space and quoting per argument
  if (platform === 'win32') return total <= 32_767 - HEADROOM
  const environment = Object.entries(env).reduce((n, [k, v]) => n + bytes(`${k}=${v}`), 0)
  return total + environment <= 1024 * 1024 - HEADROOM
}

export const TOO_LONG = 'The prompt is too long to pass to this CLI as a command-line argument. ' +
  'Switch the scope to the latest turn, or change the profile in the config file to "promptVia": "stdin" or a {promptFile} argument.'

// The command to run for `prompt`: { argv, stdin, promptFile? }. Throws the
// actionable message when an argument prompt is over the OS cap.
export function cliCommand(profile, prompt, promptFile, opts) {
  const text = prompt.replaceAll('\0', '')
  const argv = [profile.command, ...profile.args.map(a => a.replace(/\{prompt(File)?\}/g, m => (m === '{prompt}' ? text : promptFile)))]
  if (profile.promptVia === 'argument' && !fitsArguments(argv, opts)) throw new Error(TOO_LONG)
  return { argv, stdin: profile.promptVia === 'stdin' ? text : '', file: profile.promptVia === 'file' ? text : undefined }
}
