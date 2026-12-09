English · [简体中文](README.zh-CN.md) · [Español](README.es.md) · [Português](README.pt-BR.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Русский](README.ru.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [العربية](README.ar.md) · [繁體中文](README.zh-TW.md) · [עברית](README.he.md)

# claude-code-sidechat

Live translator, sidecar browser window, and zero-pollution Q&A assistant for Claude Code: any language, with RTL support.

![The Sidechat window with session tabs in the sidebar, a translated Mirror, and an Ask question and answer above the composer](docs/assets/sidechat-window.png)

The `sidechat` plugin opens a side window for a live Claude Code session. It mirrors each turn in your own language (or in plain English) and answers follow-up questions about the session. **Send** is the only way Sidechat adds to the main session. Write a prompt in your language, then review and optionally edit the English draft. The main session receives the English only after you approve it. RTL languages render right-to-left automatically.

**Status: v1 and v1.1 are shipped.** What you get:

- **Mirror**: each turn, translated as it happens. **Fast** translates on your Mac (macOS 26 or later with the Xcode Command Line Tools); **Smart** uses the engine you pick.
- **Ask**: questions about the session, answered off the main context by Claude Fork, Claude Haiku, an OpenAI-compatible API or a CLI you already use.
- **Investigate**: a question answered by a read-only Claude session that can look through the repo.
- **Session tabs**: one window, one tab per Claude Code session, shared by every terminal that runs `/sidechat`.
- **Auto-mirror**, with consent: translating new turns on its own stays off until you turn it on, and asks again when the engine or key it spends changes.
- **Engine profiles** (OpenAI-compatible APIs, managed in the window) and **CLI profiles** (Ask only, set in the config file).

Any language works. Pick one from the picker by its native name, or choose **Other…** and type a language name or code.

## Quick start

```
/plugin install sidechat --marketplace danielrispler/claude-code-sidechat
```

Then, in Claude Code, run `/sidechat`. The window opens: pick your language in the **Language** menu. `/sidechat new` starts a fresh side chat.

## What Sidechat runs, sends and stores

**What runs.**

- The mod, inside Claude Code in each terminal. It reads the session's turns and runs the Claude calls the window asks for.
- A bridge process per terminal that runs `/sidechat`. It joins that terminal to the daemon, keeps the connection alive, and hands the mod each Claude call.
- One daemon per user, started in the background by the first `/sidechat`. It serves the browser window on `127.0.0.1` only, holds every session's Mirror and Ask thread in memory, and keeps running after a terminal closes until every session has ended.
- On macOS, a small Apple translation helper, started only when Fast is used.

**What is sent, and to whom.**

| Feature | What is sent | Recipient |
| --- | --- | --- |
| Mirror, Fast | the turn being translated | Apple on-device translation, on your Mac; nothing leaves it |
| Mirror, Smart | the turn being translated | your Smart engine: Claude Haiku, or an OpenAI-compatible profile |
| Ask | your question, recent Ask history and the session context (the latest turn and the first request, or the whole session) | your Ask engine: Claude Fork or Haiku (through your Claude Code login, using Claude quota), an OpenAI-compatible profile (sent to its base URL with its key), or a CLI profile (its command, with the prompt on stdin, in a file or as an argument) |
| Send | your original prompt for translation (skipped when the target language is English), then the English prompt you approve | your Smart engine receives the original for translation, and the main session receives the approved English |
| Investigate | the session, forked | a restricted `claude` run in the session's folder with read-only tools (Read, Grep, Glob); the repo files it reads go to Claude |

An engine you have not selected receives nothing. The window itself loads no remote content.

**What is saved.** Under your config folder (`~/.config/sidechat` on macOS, `$XDG_CONFIG_HOME/sidechat` on Linux, `%APPDATA%\sidechat` on Windows):

- `settings.json`: your window choices (language, style, engines, scope, Mirror mode) and your engine profiles. Written with mode 0600 on POSIX.
- `keys.json`: your API keys, each bound to its profile's URL. Written with mode 0600 on POSIX. On Windows, your user profile's ACL protects both files.

**What else is written.**

- A runtime folder only you can use (mode 700 on POSIX): the daemon's socket (`daemon.sock`, or a named pipe on Windows), its startup lock, a random `bootstrap` secret (mode 0600) that proves a terminal is yours, and `daemon.log` (mode 0600). On macOS it is `sidechat-<uid>` in the temp folder; on Linux, `$XDG_RUNTIME_DIR/sidechat` when set.
- `server.log` in a `sidechat-*` folder in your temp folder, one per daemon, removed when the daemon exits. Logs record events, errors and settings.
- A scratch folder for each CLI Ask call, inside that same temp folder, removed when the call ends.
- On macOS, the compiled Apple helper, in `~/Library/Caches/sidechat`.

## Engines

Ask uses Claude Fork by default and the mirror uses Claude Haiku; both spend Claude quota. Choose **Add engine…** in the Smart engine or Ask engine menu to create or edit an OpenAI-compatible profile. Pick a preset or enter the base URL, then choose or type a model ID. Select profiles separately in the Ask and Smart menus. A blank key keeps the existing key for the same URL. Changing the URL clears the old key. Keys are stored separately with mode 0600 on POSIX. On Windows, protection depends on your user profile ACL.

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
