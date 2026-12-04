// The CLI engine: a command-line tool the developer already uses (agy,
// gemini-cli, codex…), run for Ask only (SPEC: CLI engine). Profiles come only
// from the config file's `cliProfiles` section. The prompt goes on stdin, in a
// `{promptFile}` or as a `{prompt}` argument; the command runs with direct
// arguments, never a shell, so transcript text never meets one.

import { argumentsFit } from './platform.mjs'

const PLACEHOLDER = /\{prompt(File)?\}/g

// A config-file profile, or undefined when it isn't one.
export function readCliProfile(p) {
  if (!p || typeof p.command !== 'string' || !p.command) return undefined
  const args = Array.isArray(p.args) ? p.args.filter(a => typeof a === 'string') : []
  const promptVia = p.promptVia === 'stdin' ? 'stdin'
    : args.some(a => a.includes('{promptFile}')) ? 'file'
    : args.some(a => a.includes('{prompt}')) ? 'argument'
    : undefined
  // Without stdin or a placeholder the prompt would never reach the CLI.
  if (!promptVia) return undefined
  return { type: 'cli', label: p.label, command: p.command, args, promptVia, contextCap: p.contextCap }
}

export const TOO_LONG = 'The prompt is too long to pass to this CLI as a command-line argument. ' +
  'Switch the scope to the latest turn, or change the profile in the config file to "promptVia": "stdin" or a {promptFile} argument.'

// The command to run for `prompt`: { argv, stdin, fileText? }, NUL bytes
// stripped. Throws the actionable message when a {prompt} argument is over
// the OS cap, so the CLI is never spawned.
export function cliCommand(profile, prompt, promptFile) {
  const text = prompt.replaceAll('\0', '')
  // One pass, so a placeholder inside the prompt is never substituted again.
  const argv = [profile.command, ...profile.args.map(a => a.replace(PLACEHOLDER, m => (m === '{prompt}' ? text : promptFile)))]
  if (profile.args.some(a => a.includes('{prompt}')) && !argumentsFit(argv)) throw new Error(TOO_LONG)
  // A {promptFile} argument always gets its file, whatever else the profile does.
  const fileText = profile.args.some(a => a.includes('{promptFile}')) ? text : undefined
  return { argv, stdin: profile.promptVia === 'stdin' ? text : '', fileText }
}
