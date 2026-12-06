# claude-code-sidechat

Live translator, sidecar browser window, and zero-pollution Q&A assistant for Claude Code: any language, with RTL support.


The `sidechat` plugin opens a side window for a live Claude Code session. It mirrors each turn in your own language (or in plain English) and answers follow-up questions about the session, without adding anything to the main session's context. RTL languages render right-to-left automatically.

**Status: v1 in development.** The code here is an early prototype, which v1 grows from: `/sidechat` opens the window and `/sidechat new` starts a fresh side chat. The [v1 spec](https://github.com/danielrispler/claude-code-sidechat/issues/36) links to the remaining work in GitHub.

## Install

```
/plugin install sidechat --marketplace danielrispler/claude-code-sidechat
```

## Engines

Ask uses Claude Fork by default and the mirror uses Claude Haiku; both spend Claude quota. Open **Engine profiles** in the window to create or edit an OpenAI-compatible profile. Pick a preset or enter the base URL, then choose or type a model ID. Select profiles separately in the Ask and Smart menus. A blank key keeps the existing key for the same URL. Changing the URL clears the old key. Keys are stored separately with mode 0600 on POSIX. On Windows, protection depends on your user profile ACL.

If a server is killed while saving settings, close all Sidechat sessions and remove the empty `.settings-lock` directory beside `settings.json` to resume saving.

You can also add a profile to `~/.config/sidechat/settings.json`, and its key, if it needs one, to `keys.json` beside it:

```json
{ "profiles": { "gemini": { "type": "openai-compatible", "preset": "gemini", "model": "gemini-3.5-flash" } } }
```

```json
{ "gemini": "<your key>" }
```

On first load, Sidechat binds a legacy string key to the URL currently configured for its profile. A later URL edit clears that key.

Presets: `openai`, `gemini`, `openrouter`, `ollama` (localhost, no key). Instead of a preset, give `baseUrl`. Optional: `label`, and `contextCap` (characters of session context, default 600000). The profile then shows in the window's engine lists.

A CLI you already use can answer Ask questions (never the mirror). Add it under `cliProfiles` in the same file; the window can't add or change one:

```json
{ "cliProfiles": { "gemini-cli": { "command": "/usr/local/bin/gemini", "promptVia": "stdin", "label": "Gemini CLI" } } }
```

The prompt goes on stdin (`"promptVia": "stdin"`), in a file (an argument containing `{promptFile}`) or as an argument (`{prompt}`, e.g. `"args": ["-p", "{prompt}"]`, limited by the OS command-line cap). It runs with no shell from an empty scratch dir, with that CLI's own permissions. On Windows, point `command` at the real `.exe` or at `node.exe` with the CLI's script as the first argument: `.cmd` and `.bat` shims are refused.

## Docs

- [V1 spec and implementation tickets](https://github.com/danielrispler/claude-code-sidechat/issues/36)
- [GLOSSARY.md](docs/sidechat/GLOSSARY.md): terms
- [research/](docs/sidechat/research/): architecture, translation and landscape research behind the spec

## Tests

```bash
npm install
npm test                            # server (HTTP + SSE) and window (headless DOM) seams
claude plugin test .               # mod
claude plugin validate .
```

The opt-in Investigate smoke test uses real Claude subscription quota. Set `SIDECHAT_SMOKE_CLAUDE_CONFIG` to a disposable, subscription-authenticated Claude config directory with no `settings.json`, then run `node --test test/investigate-smoke.test.mjs`. Use a host with clean managed settings and paid overages disabled. Managed hooks can still run in restricted mode. The test leaves its seed session in the disposable config.

## License

MIT. See [LICENSE](LICENSE). The Apple helper and its Markdown masking are ported from claude-code-fanyi (MIT); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
