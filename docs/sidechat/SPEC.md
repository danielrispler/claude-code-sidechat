# sidechat: a side window for reading and questioning a live Claude Code session in your own language

Status: v1 spec, revision 3 (2026-12-04): the 15 findings of the first independent review and the 12 of the second are applied. The plugin is `sidechat`, in its own repo `claude-code-sidechat`, and grows from the `he-sidecar` prototype (dsh PR #44). Background: [landscape-research.md](research/landscape-research.md), [research.md](research/research.md), [translation-research.md](research/translation-research.md). Terms: [GLOSSARY.md](GLOSSARY.md).

## Remaining v1 work

This handoff is based on `origin/main` at `205bdd8` and the open `sidechat` issues as of 2026-12-05. The [issue tracker](../agents/issue-tracker.md) governs the implementation run. Closed issues [#1–4, #6–7, #9–11, #13 and #15](https://github.com/danielrispler/claude-code-sidechat/issues?q=is%3Aissue+is%3Aclosed+label%3Asidechat) cover the shipped foundation. The completion checks below cover the remaining behavior and gaps found in the current code. The shared daemon and session tabs remain v1.1 ([#19](https://github.com/danielrispler/claude-code-sidechat/issues/19)).

Run CI ticket #20 through its own non-draft PR first, per the breakdown review workflow. Once the maintainer merges it to `main`, use `issue-sidechat` for #5, #8, #12, #14, #16, #17, the Ask thread reset ticket once numbered, and the human check #18. Reuse the existing GitHub issues and their closed prerequisites. The table shows open prerequisites only, including the proposed additional edges. Record those edges and the updated acceptance criteria on the existing issues after this handoff is approved.

| Issue | Open prerequisites | Route | Completion check |
| --- | --- | --- | --- |
| [#20 CI](https://github.com/danielrispler/claude-code-sidechat/issues/20) | None | medium · effort medium (workflow only, verified on a real PR) | Install dependencies and run the existing Node suite on Ubuntu, macOS Intel and Windows. Run `claude plugin validate .` in a separate CI job using Claude Code 2.1.332. Verify both jobs' checks on the PR. |
| [#5 Auth](https://github.com/danielrispler/claude-code-sidechat/issues/5) | None | strong · effort high (trust boundary and mod/browser protocol) | Verify route-level channel separation, launch code expiry and single use, cookie isolation and window reopen, same-origin browser writes, Host validation and CSP. Cover manual launch fallback and keep the existing DOM sanitization checks. |
| [#8 Engine profiles and keys](https://github.com/danielrispler/claude-code-sidechat/issues/8) | #5, #12 | strong · effort high (credential storage and trust boundary) | Create and edit a profile from the authenticated window and select it independently for Ask and Smart. Cover presets, manual model ID entry, model-list failure and the Gemini warning. Confirm valid legacy file-based profiles still load, stored keys stay write-only, a URL change clears the old key, and HTTP rejects CLI edits and ID collisions. Test editing a profile while two sessions are open so cached profile choices and credentials remain matched to the same destination. |
| [#12 Auto-mirror](https://github.com/danielrispler/claude-code-sidechat/issues/12) | None | strong · effort high (queued provider calls and paid consent) | Test defaults, all free-to-paid transitions, delayed eligibility and queued work, latest-turn Smart retranslation and English fallback on code corruption. Verify buffered history, translation reuse on reload for the same block and settings, and automatic prompt translation only on a free path. Honor a saved Off on free paths and re-request consent on paid startup. |
| [#16 Investigate cache spike](https://github.com/danielrispler/claude-code-sidechat/issues/16) | None | strong · effort high (real CLI permission boundary and quota evidence) | Measure cache reads and writes, required flags, session persistence, allowed tools and observable budget accounting on a disposable real session. Record the CLI version, evidence, chosen flags and unknowns here. |
| [#14 Claude budget warning](https://github.com/danielrispler/claude-code-sidechat/issues/14) | #16, #8 | strong · effort high (mod-to-window usage state and quota accounting) | Use #16's measured accounting or the fallback below. Verify the 80% warning, deduplication, late usage after Cancel, and the budget failure with an engine switch or setup action from #8. |
| [#17 Investigate in repo](https://github.com/danielrispler/claude-code-sidechat/issues/17) | #16, Ask thread reset | strong · effort high (restricted child process and streaming lifecycle) | Verify authenticated launch, current session and directory, prompt on stdin, streamed file activity, cap/timeout and Cancel process-tree cleanup, and cache-based confirmation tied to the current session and Ask thread. Keep the exchange in the current Ask thread and run the gated real CLI smoke test. |
| Ask thread reset (proposed ticket) | #5 | strong · effort high (mod/browser reset, queued and running answers) | `/sidechat new` and the window's New chat control keep earlier items visible above a divider, preserve the Mirror and exclude earlier Ask items from the next question. Pending work from the old thread stays attached to that thread. |
| [#18 Apple quality](https://github.com/danielrispler/claude-code-sidechat/issues/18) | None | human (judgment on real development text) | Compare 20 real turns against Haiku on an eligible Mac, then record the verdict about Fast as default. This can run alongside agent work. The final all-v1 review awaits the recorded verdict and issue closure. |

The work uses the existing HTTP/SSE, mod and DOM seams under [Testing Decisions](#testing-decisions). Each implementer starts from the integration tip after its prerequisites have landed there. Use separate worktrees, run each new test red via an assertion failure before the fix, and run `npm test` after `npm install`, `claude plugin test .` and `claude plugin validate .`. Re-run the checks on merged work. The final code review, outside review and implementation PR follow the repo workflow.

Resolve `strong` to `gpt-6.2-astra` and `medium` to `gpt-6.2-sol` on Codex using the listed effort. The tier equivalents on Claude Code are `opus` and `sonnet`. No worker is assigned to #18. See the [repo model mapping](../agents/ticket-routing.md).

### Made without you

- Document the window's session-end behavior as disconnecting and showing its closed state. The server and its helper processes exit. The window itself belongs to the user's browser.
- Reuse the open issue set and add one proposed ticket for the Ask reset gap. #17 consumes the shared Ask-thread behavior and the authenticated browser channel. It also owns re-reading the session directory on a session change before Investigate can run.
- #14 uses the spike's budget evidence and #8's engine setup when there is no alternate engine configured. #12 owns paid auto-mirror consent, which is tied to the effective Smart engine and destination. #8 uses that check when it edits the active profile, so the edit cannot carry consent to a new destination.
- Use a disposable real session with a small dedicated fixture repo for #16 and the gated smoke test. Record aggregate usage, flags and pass/fail evidence. Reuse the existing 120-second answer timeout for Investigate and stop it after 20 tool-use events. The comparison for #18 uses turns the maintainer chooses.

## Problem Statement

Claude Code talks in English inside a terminal. A developer who reads more comfortably in another language (Hebrew, Chinese, Japanese, Spanish, German, Arabic…) has to read long replies in a second language. A native English speaker who wants something explained more simply faces the same problem. Asking a follow-up question means either polluting the main session's context or copying text into another tool. Existing tools solve only part of this:

- Terminal translation mods (claude-code-fanyi, sermo, translate-bridge) double the transcript's height in the terminal and have no side Q&A.
- Side-chat panes (aside, btw-chat, `/btw`) can't see files Claude hasn't read yet and don't translate.
- claudecodeui replaces the terminal entirely, and has neither proper RTL nor translation.

Nothing combines a live mirror, proper RTL, follow-up Q&A that stays out of the main session, and no extra paid key (landscape-research.md §2).

## Solution

`/sidechat` opens a side window in the browser for the current session, on macOS, Linux or Windows. The window has two first-class jobs:

- **Mirror**: every turn, rendered in the developer's target language and style, in the order it happened: the prompt, Claude's reply, tool steps and AskUserQuestion prompts.
- **Ask**: a side chat in the target language about the session, answered with the session's live context, that never enters the main session. When the answer needs files Claude hasn't read, **Investigate in repo** runs a read-only, restricted copy of the session.

It works out of the box with no extra key: Apple on-device translation on supported Macs and the Claude subscription everywhere. Developers can also bring any OpenAI-compatible API, or a local CLI they already use for questions. RTL languages render right-to-left automatically, with code kept left-to-right.

## User Stories

Setup and window
1. As a developer, I want to run `/sidechat` and get a side window for this session, so that I can read and ask without leaving Claude Code.
2. As a developer on macOS, Linux or Windows, I want the window to open as an app-style window when Chrome or Edge is installed and in my default browser otherwise, so that sidechat works on any machine.
3. As a developer running several sessions, I want each window's title to show the repo and current branch, so that I can tell the windows apart.
4. As a developer, I want `/sidechat new` to start a fresh Ask thread while keeping the mirror, so that an old line of questioning doesn't steer new answers and I don't lose what I've read.
5. As a developer, I want sidechat to need no API key on first run, so that I can try it in under a minute.
6. As a developer, I want sidechat to disconnect its window and shut down its local server and every helper process with the session, so that none of sidechat's processes keep running after I quit.
7. As a developer, I want my choices (language, style, engines) remembered across sessions, so that every new window starts the way I like it.

Language and style
8. As a developer, I want to pick my target language from a list of native names (עברית, العربية, 中文, 日本語, Español, English…), so that I find mine at a glance.
9. As a developer whose language isn't listed, I want to type it in (a code or a name), so that any language an LLM handles is usable.
10. As a Hebrew, Arabic, Persian or Urdu reader, I want translated text to render right-to-left automatically, including when I typed the language's name, so that I never fiddle with direction.
11. As an RTL reader, I want a paragraph that starts with an English word to still read right-to-left, so that mixed lines don't flip.
12. As any reader, I want code, paths and identifiers kept in English and left-to-right, so that I can copy them as-is.
13. As a native English speaker, I want an "explain simply" style, so that I get a plain explanation without a translation.
14. As a non-English reader, I want "explain simply" in my language too, so that hard turns become easy to follow.
15. As an English reader using "as written", I want the mirror to show the text unchanged with no model call, so that it costs nothing.

Mirror
16. As a developer, I want each turn to start with a compact divider showing my own prompt, translated when that costs nothing and otherwise in English with a "Translate" action, so that scrolling back has context.
17. As a developer, I want each reply block translated as soon as it lands, in the order it happened between tool steps, so that the mirror reads like the session.
18. As a developer, I want tool steps shown as collapsed one-line summaries, so that the mirror stays readable.
19. As a developer, I want AskUserQuestion prompts shown as a bilingual card (my language, with option labels in English) that marks itself answered once I answer in the terminal, so that I understand the question and still recognize what to pick.
20. As a developer, I want translations kept when I reload the window, so that I never pay twice for the same turn.
21. As a developer, I want a Fast / Smart toggle in the header, and switching to Smart to re-translate the latest turn, so that one click fixes mangled jargon.
22. As a developer whose Mac, OS or language doesn't support on-device translation, I want Fast disabled with the exact reason and how to fix it, so that I'm never shown a toggle that secretly does something else.
23. As a developer, I want a block whose translation broke code or formatting shown in English with a retry button ("Retry with Smart" after Fast, "Retry" after Smart), so that I never get corrupted code and never spend quota unasked.
24. As a developer opening sidechat mid-session, I want earlier turns listed in English with a per-turn "Translate" action, and only new turns translated automatically, so that opening the window doesn't trigger a burst of translation calls.
25. As a developer, I want auto-mirror on by default only when it costs nothing, and an explicit opt-in when it would spend Claude quota or a paid key, so that the mirror never burns quota silently.

Ask
26. As a developer, I want to ask a question in my language and get an answer based on the live session, so that I understand what Claude is doing.
27. As a developer, I want my questions and answers never to enter the main session's context, so that Claude's work is unaffected.
28. As a developer asking before the first turn has finished, I want a working answer anyway, so that sidechat doesn't fail at the start of a session.
29. As a developer, I want each answer's footer to show the engine, latency, tokens (when the provider reports them) and whether Claude quota was used, so that I know what each answer cost.
30. As a developer, I want a Cancel button on a running answer, so that a slow or wrong question doesn't block the next one.
31. As a developer, I want an "Investigate in repo" button that lets the answer read files, so that I can ask about code Claude hasn't opened yet.
32. As a developer, I want Investigate to be read-only, confined to the repo and unable to loop forever, so that I can use it freely.
33. As a developer, I want a cost estimate and a confirmation before Investigate runs if it can't reuse the session's prompt cache, so that I'm not surprised by quota use.
34. As a developer, I want to see which files Investigate is reading while it works, so that a slow answer doesn't look stuck.
35. As a developer, I want what Investigate found to stay in the Ask thread, so that my next normal question can build on it.

Engines and quota
36. As a developer, I want to plug in any OpenAI-compatible endpoint (OpenAI, Gemini, OpenRouter, a local Ollama with no key), so that I can use the model and billing I already have.
37. As a developer, I want to use a local CLI I already use (`agy`, `gemini-cli`, `codex`…) for questions, so that I can ask on a quota other than Claude's.
38. As a developer enabling a CLI engine, I want a clear notice that it runs with that CLI's own permissions and only for questions I type, so that I know what I'm opting into.
39. As a developer, I want a warning when sidechat's Claude usage approaches the mod token budget, and a clear message with a one-click engine switch if it's hit, so that I can keep going.
40. As a developer, I want to choose the Ask engine and the Smart mirror engine separately, so that I can use a cheap engine for translation and a strong one for answers.
41. As a developer adding a Gemini key, I want a warning that free-tier keys may let Google use the content, so that I don't send private code for training by accident.

## Implementation Decisions

### Shape and lifecycle

- **Two processes**, as in the prototype:
  - The **mod** registers the `/sidechat` command, feeds the server session events, and runs Claude calls.
  - The **local node server** serves the window, streams over SSE, and runs non-Claude engines and helper processes.

  One server and one window per session in v1. Command output is display-only, so it never enters a request.
- **One command**: `/sidechat` with an argument hint of `[new]`. `new` resets the Ask thread.
  - When no window is connected, the bare command asks the server for a fresh launch code and opens a window.
  - When a window is already connected, it opens nothing and prints a display-only note: "sidechat window is already open: <url>". It never opens a duplicate window, and it never runs silently.
- **The server receives the session id and working directory at startup.** The mod pushes updated values if the session id changes (for example after `/clear`). On a change, the server:
  - resets its transcript buffer and mirror turns
  - inserts a "new session" divider in the Ask thread
  - uses the new values for every engine, Investigate included
- **Lifetime**: the server exits, killing every child it spawned (the Apple helper, CLI engines, Investigate runs), when:
  - the session ends
  - its pipe to the mod closes (the cross-platform signal that the parent is gone; see *Further Notes*)
  - it receives a termination signal where the OS has them
  - `/shutdown` is called

  The mod's spawn gives the server no stdin pipe, so the server watches its stdout pipe instead (*Further Notes*).

### Platform adapter

One small module owns every OS-specific choice, and nothing else in the code branches on the OS:

| Concern | macOS | Linux | Windows |
|---|---|---|---|
| App window | Chrome via `open -na … --app` (run only when no window is connected) | `google-chrome` / `chromium` with `--app` | `chrome.exe` or `msedge.exe` launched directly from their known install paths with `--app`, without `cmd` |
| Fallback | `open <url>` | `xdg-open <url>` | `cmd /c start "" <url>` (`start` is built into `cmd.exe`; the empty title is required, and the launch URL never contains `&`) |
| Process-tree kill | own process group, `SIGTERM` to the group, then `SIGKILL` after a short grace | same as macOS | `taskkill /PID <pid> /T /F` |
| Config dir | `~/.config/sidechat` | `$XDG_CONFIG_HOME/sidechat` or `~/.config/sidechat` | `%APPDATA%\sidechat` |
| Temp and scratch dirs | `os.tmpdir()` | `os.tmpdir()` | `os.tmpdir()` |
| Key file protection | mode 0600 | mode 0600 | user profile ACL (documented caveat: no chmod) |

Every "kill" in this spec means a process-tree kill, so grandchildren (search tools, hooks, a CLI's own subprocesses) die too. Paths always go through the platform's path functions, and the repo name comes from the basename of the working directory. Known Windows caveats are documented rather than designed around: app-mode flag differences between Chrome and Edge, and CI runner quirks. Server tests run on macOS, Linux and Windows in CI.

### State

The server keeps two separate stores:

- **Mirror turns**: each turn holds a prompt divider, then items in chronological order: reply blocks, tool-step groups and AskUserQuestion cards.
- **Ask thread**: each item is a question or an answer; Investigate exchanges are Ask items with an `investigate` marker. Each item records when it was asked.

The window shows both stores in **one timeline**: Ask items sit between mirror items in the order they happened, so a side question appears where it was asked.

`/sidechat new` resets only the Ask thread's context: earlier questions stay visible above a "new thread" divider, and later answers no longer see them.

**Settings**: `language` (a code or free text), `style` (`as-written` | `explain-simply`), `mirrorMode` (`fast` | `smart`), `smartEngine`, `askEngine`, `autoMirror`, plus engine profiles. They are saved in `settings.json` in the config dir.

**What the window can change over HTTP:**
- It can change those settings, but only known keys with valid values.
- It can create or edit OpenAI-compatible profiles: name, base URL, model and an optional key, write-only.
- It **cannot** create or change CLI engine profiles; those are set only by editing the config file.

How the two kinds of profile are kept apart:
- CLI profiles live in their own section of the config, which HTTP writes never touch.
- An OpenAI-compatible profile id that collides with a CLI profile id is rejected.
- `askEngine` and `smartEngine` must name an existing profile, and `smartEngine` can never name a CLI profile.

### Engines

Two interfaces, because a chat model and a translator are different things.

- **Chat engines** take `{ system?, messages: [{ role, content }], onChunk?, signal? }` (aborting `signal` is Cancel) and return the text plus a footer `{ engine, latencyMs, tokens?, claudeQuota }`. `tokens` is optional because some providers don't report usage.
- **Translator** (Apple only) takes `(blocks, source, target)` and returns the translated blocks.

| Engine | Interface | Where it runs | Key | Used for |
|---|---|---|---|---|
| `apple` | Translator | long-lived Swift helper | none | Mirror Fast (`as-written`, non-English target) |
| `claude-haiku` | Chat (no streaming) | mod model completion | subscription | Default Smart; Ask fallback |
| `claude-fork` | Chat (no streaming, no system) | mod model fork | subscription | Default Ask |
| `openai-compatible` | Chat (streaming) | server HTTP | optional (none for localhost) | Smart or Ask |
| `cli` | Chat (no streaming) | server spawns the configured command | the user's own CLI login | **Ask only** |

**Claude engines.**
- Neither Claude engine streams: the window shows a working state, then the whole answer.
- `claude-fork` takes no system instruction, since one would break the cache. Its instruction and the recent Ask exchanges go in the prompt.
- When the fork reports there is nothing to fork (before the first turn completes), Ask falls back to `claude-haiku` with the transcript in the messages (landscape §3.2).

**OpenAI-compatible.**
- Presets fill in the base URL and leave the model blank:
  - OpenAI
  - Gemini at `https://generativelanguage.googleapis.com/v1beta/openai/` (from Google's OpenAI-compatibility docs, as cited by the review; confirmed at the first live run)
  - OpenRouter
  - Ollama on localhost, with no key
- Streaming asks for usage (`stream_options.include_usage`) and retries once without it if the provider returns 400.
- Reasoning fields (`reasoning_content`, `reasoning`) are dropped from the output.
- When listing models fails, the model id is typed by hand.
- **Key handling:**
  - Keys are stored per profile in a separate key file, written atomically with OS protection (see the platform adapter).
  - The server only ever reports `hasKey`, never the key.
  - Changing a profile's base URL deletes its stored key, so a key can't be sent to a new host by editing the URL.
- The Gemini preset shows a one-line warning: use a key from a billed project, because Google may use free-tier content to improve its products.

**CLI engine.** It is used for Ask only, never for the mirror. A profile is set only in the config file and holds:
- the executable
- how the prompt is passed: `promptVia: stdin`, a `{promptFile}` placeholder (the prompt written to a file in the scratch directory), or a `{prompt}` placeholder in the argument list
- an optional label

The rules:
- **How it runs**: the server spawns it with direct arguments (no shell) from an empty scratch directory inside the sidechat temp dir, never the repo, with a timeout.
- **What it receives**: the system instruction, context and question as one combined prompt, with NUL bytes stripped.
- **Argument length cap**: a `{prompt}` passed as an argument must fit the OS limit, measured in bytes and minus headroom for the rest of the command line. The limits:
  - Windows caps the whole command line at 32,767 characters (`CreateProcessW` docs).
  - Linux caps one argument at 32 pages, which is 128 KiB with 4 KiB pages (`execve(2)`, `MAX_ARG_STRLEN`).
  - macOS caps arguments plus environment at `ARG_MAX`, 1 MiB on the dev machine.

  When a prompt would exceed the cap, the CLI is not spawned. The window shows an actionable message instead of an OS spawn error: switch the scope to the latest turn, or change the profile to `promptVia: stdin` or `{promptFile}`.
- **Windows shims**: Node refuses to spawn a `.cmd` or `.bat` file without a shell (`spawn` and `spawnSync`, Node's April 2024 security release, CVE-2024-27980), and a shell must never see transcript text. So on Windows, a profile whose executable is a `.cmd` or `.bat` file is refused, with a message explaining how to point it at the real `.exe` or at `node <script>`.
- **Consent**: on first use, the window shows a one-time notice that the CLI runs with its own permissions and that the transcript it receives is untrusted text.

**Context limits.** Each chat engine profile has a maximum context size. The whole-session scope keeps the newest part that fits (the prototype capped it at 600k characters). The scope control is hidden for `claude-fork` and Investigate, which always see the whole session.

**Rules across engines.**
- `English + as-written` passes the text through with no engine call.
- `explain-simply` always uses Smart. While it is selected, Fast is disabled with the tooltip "Requires Smart".
- Turning Smart on re-translates the latest turn. Every translated block also has a retry action: it reads "Retry with Smart" when the block came from Fast, and "Retry" when it came from Smart.
- No engine ever falls back to a Claude model automatically, except the nothing-to-fork case above, which stays on the Claude engine the developer already chose.
- **Free-to-paid invariant**: whenever the effective mirror path changes from free (Apple, or English pass-through) to one that spends Claude quota or a paid key, `autoMirror` is set to off and the window shows an inline notice. This holds whatever caused the change:
  - a `style`, `mirrorMode` or `language` change
  - Fast becoming ineligible
  - settings loaded at startup

  Auto-mirroring on a paid path always needs an explicit opt-in made while that path is active. Unknown provider cost is treated as potentially paid. Recheck queued automatic work at dispatch after a path change. Manual Translate and Retry spend only when clicked. Clicking Smart with a visible cost indication requests one latest-turn retranslation and does not opt in to paid auto-mirror.

### Apple helper

- **Origin**: fanyi's Swift helper (MIT, credited in the plugin's license notes), changed to a **long-lived JSON-lines process**. It keeps one translation session per language pair, restarts on crash, shuts down after a few idle minutes, and is killed with the server. The prototype research measured about 1.5 s of warm-up per new process, which is why it isn't run once per block.
- **Build**: compiled on first use with the system Swift compiler, and cached by a hash of its source.
- **Fast eligibility** is checked in this order, and each failure disables Fast with its own reason and fix:
  1. The OS is macOS 26.0 or later, the first version with headless translation sessions (settled in #13; see Further Notes).
  2. A Swift compiler is available, checked with `xcode-select -p` before any Swift tool is invoked, so a Mac without the tools never shows the install dialog. The fix: install the Xcode Command Line Tools.
  3. The language pair is supported and its pack is installed. The fix: download it in System Settings.
- **Masking**: port fanyi's zero-dependency markdown splitter, a conscious trade-off against a full markdown parser. It masks fenced code, inline code, URLs and file paths before translation. After translation, a validator checks that every masked span came back unchanged. If one didn't, the block is shown in English with a "Retry with Smart" button.
- **Quality check**: after the mirror is wired up, compare 20 real turns translated by Apple against Haiku. This validates Fast as the default and doesn't block the build.

### Mirror

- **Source**: the mod listens to the session's append events (landscape §3.4) and forwards a filtered stream:
  - It drops subagent rows (those carrying an agent id), thinking blocks, attachments, hook context and compaction rows.
  - A user prompt starts a turn with a divider. The prompt is translated like a reply block only while the active mirror path is free (Apple, or English pass-through); otherwise it shows in English with a "Translate" action that spends only when clicked.
  - Assistant text blocks become reply blocks.
  - Tool uses and their results become a collapsed step group between the blocks around them.
- **AskUserQuestion**: read from the assistant's tool use named `AskUserQuestion` in the same stream, not from UI redraw events. The card is marked answered when the matching tool result arrives. It is read-only: you answer in the terminal.
- **Mod-side buffer**: the mod keeps the filtered append-event stream from session start, whether or not a server is running. Each item carries the message id, block index and content that the append events provide. The prototype's session message list has no message ids or block indices, so it can't be used to match blocks.
- **Opening mid-session**: when `/sidechat` opens, the mod sends its buffer. Those turns render untranslated, with a per-turn "Translate" action. Auto-mirror translates only turns that arrive after the window opened. If the mod was loaded after the session started (so its buffer misses the early turns), those turns come from the session message list as untranslated, read-only history, with no dedup keys.
- **Deduplication**: every buffered block is keyed by session, message id, block index and a hash of its content. The opening load and live events never translate the same block twice. A reload or a re-sent buffer merges without overwriting blocks already translated.
- **Cache lifetime**: translations are cached in the server's memory by block key and settings. They survive window reloads and are gone when the server exits. Nothing from the transcript is written to disk.
- **Auto-mirror default**: on when the active mirror path is free (Apple, or English pass-through), and off otherwise. Turning it on when it would spend Claude quota or a paid key shows that cost on the toggle. The mirror runs only while a window is open.
- **Code integrity**: every engine's output has its fenced code blocks compared with the input. A block whose code changed is shown in English with its retry action ("Retry with Smart" or "Retry", as above).

### Ask and Investigate

- **Ask** sends one of two scopes:
  - the latest turn plus the first request, or
  - the whole session

  plus the last few Ask exchanges. The tutor prompt is generic over language and style, and treats session content as data, not instructions.
- **Cancel** ends the running answer at once, and the next queued question starts right away.
  - An HTTP engine's request is aborted.
  - A CLI or Investigate child is killed (process tree).
  - A mod-side Claude call can't be aborted. Its pending entry is resolved as cancelled immediately; when its late result arrives, the text is discarded, but its usage still counts toward the budget.
- **Investigate** spawns, in the session's working directory, `claude -p --resume <session> --fork-session --no-session-persistence --restricted --tools Read,Grep,Glob --permission-mode dontAsk --strict-mcp-config --output-format stream-json --verbose`. The prompt goes on stdin, which is closed right after it is written, never as an argument (length limits, and a prompt starting with `-`).
  - `--restricted` confines the file tools to the working directory, removes the tools that run commands, ignores user, project and local settings, and starts no plugin language servers. Managed settings and their hooks still apply, which is a documented caveat. All flags are listed in `claude --help` 2.1.332; whether `--verbose` is required is checked in the spike.
  - The prompt carries the question, the tutor instruction and the last few Ask exchanges. The exchange is then appended to the Ask thread.
  - **Server-side cap**: a 120-second timeout and a maximum of 20 tool-use events counted from the stream. When either is reached, the child's process tree is killed. The window shows any answer text so far, plus the list of files it read and a note saying which limit stopped it, so a run stopped mid-tool never shows an empty bubble. `--max-turns` is not available in 2.1.332.
  - The saved transcript can lag behind a turn in progress, so the footer says "based on the session up to its last saved turn".
- **Gate: [the cache spike](https://github.com/danielrispler/claude-code-sidechat/issues/16) runs before the Investigate ticket.** On a real session it measures:
  - the cache read and creation tokens for the command above, against the same command without `--tools`. `--restricted` and `--strict-mcp-config` already change the tool set relative to the main session in both variants, so a cache miss is expected; the spike measures how much is still read.
  - for the variant without `--tools`: whether `dontAsk` alone denies `Edit`, `Write`, `Agent` and `WebSearch`. Only a variant that demonstrates the same read-only, repo-confined behavior and the same tool restrictions as the explicit allowlist is eligible.
  - whether `--verbose` is required;
  - whether the run writes any session file;
  - whether Investigate's spend counts toward the mod budget.

  Of the variants that demonstrate repo confinement, read-only behavior and no session writes, choose the one that reads the most cache, favoring the explicit allowlist on a tie. Keep Investigate unavailable if neither variant demonstrates those properties. If neither demonstrates cache reuse, the button shows a cost estimate before each run and asks for confirmation. An inconclusive cache result requires confirmation too. The estimate is the session's latest known input size, from the last Claude call's reported usage. When no Claude call has run yet, it is the transcript's character count divided by 4, labelled approximate. Confirm against the current session and thread again if either changes before dispatch.

### Budget

- Track sidechat's Claude usage from each mod call once, including results received after Cancel. Count subprocess Investigate usage against the mod budget only if the spike shows it shares that budget.
- It warns in the header at 80% of the mod budget. When a call fails on the budget, it shows a message with a one-click engine switch.
- The 2M figure and cache-read behavior come from aside's measurement on 2.1.270 (landscape §3.2). The spike records the limit, the window and which tokens count if observable. If the limit or window cannot be verified, label the warning as an estimate for the current Sidechat server lifetime based on the most recent evidence. The CLI's actual budget denial still triggers the engine switch. The switch offers an already configured compatible engine or opens engine setup and waits for a subsequent user action to run the request.

### Window, direction and security

- **Title**: `sidechat · <repo> · <branch>`. The branch is read with `git rev-parse --abbrev-ref HEAD` at startup and after each finished turn. On a detached HEAD it shows the short commit hash, and outside a git repo the branch part is left out.
- **Direction**:
  - The target language is normalized from codes or names, native or English, to a code.
  - RTL applies to `he` (and `iw`), `ar`, `fa`, `ur`, `yi`, `ps`, `sd`, `dv` and `ckb`.
  - For a free-text language that doesn't normalize, the direction comes from the share of strong RTL characters in the translated output outside code spans, never from the first character.
  - When the target is RTL, `dir="rtl"` goes on everything written in the target language: translated prompt dividers, translated mirror blocks, the translated prose of AskUserQuestion cards, Ask questions, Ask and Investigate answers, and the Ask input box.
  - These stay `dir="ltr"`: untranslated prompt dividers, tool steps, English option labels, English fallbacks, untranslated turns and footers. Code is always `dir="ltr"` and isolated.
  - This replaces the prototype's `unicode-bidi: plaintext` rule (landscape §3.7).
- **Interface language**: English in v1, with every string in one table.
- **Auth: two separate channels.**
  - **Mod to server**: a per-server secret that the server prints on its stdout at startup, read only by the mod and never given to a browser. The mod sends it as a header on every call (transcript, session events, model results, reset, shutdown, launch codes). These calls need no cookie or `Origin`.
  - **Browser to server**: every `/sidechat` that opens a window first asks the server, over the mod channel, to mint a fresh launch code: single-use, expiring within a minute, and invalid once exchanged. The window loads `/?code=<code>`. The server answers with a 200 that sets the cookie, and the page then cleans its own address with `history.replaceState`. That avoids redirect-time cookie handling differences between browsers.
  - **The cookie**: named per port (`sidechat_<port>`), because cookies are shared across all ports of a host (RFC 6265 §1), so concurrent sessions on `127.0.0.1` never overwrite each other. It is HttpOnly, SameSite=Lax, a session cookie, and never `Secure` (the server is plain-HTTP loopback). The manual-open fallback uses a fresh launch code too.
  - **Browser requests**: SSE authenticates by cookie. POSTs need the cookie plus a matching `Origin`, falling back to `Sec-Fetch-Site: same-origin` when `Origin` is absent. The `Host` check stays.
  - **What this does and doesn't hide**: the launch code may remain visible in the browser's process arguments or history, but it is inert after one use or a minute. Nothing reusable is ever in a URL.
  - The page is served with a strict Content-Security-Policy, and all rendered markdown is sanitized.
- **UI design**: the chosen direction is the prototype in `docs/sidechat/prototype/` (`sidechat.html`, `#es` for Spanish). The UI tickets build against it:
  - a dark theme with one timeline holding both the mirror and the Ask thread
  - mirror items highlighted in orange; the Ask side looks like an ordinary chat
  - every message has Copy; every translated message (prompt dividers included) has Show Original, which toggles to the English text without a model call
  - the header controls (including disabled-Fast and cost states), the AskUserQuestion card, English fallback with Retry, untranslated earlier turns, Cancel and the Investigate state with file activity, as the prototype's "Show every state" shows them

  The prototype's data is fake and its code is throwaway; only its look and behaviour carry over.

## Testing Decisions

**What makes a good test**: it drives sidechat through an outer interface and asserts on what a user would see (SSE events, saved settings, files on disk, process lifecycle, DOM output), never on internal functions.

**Seam 1, primary: the server's HTTP + SSE interface.** This extends the prototype's server tests. Engines are replaced at their boundary:
- a fake OpenAI-compatible server
- a stub Apple helper executable (path overridable by an environment variable)
- a stub CLI
- a stub `claude` executable for Investigate
- the fake parent process for mod-side calls

Cases:
- Engines and mirror:
  - pass-through for English + as-written
  - Fast disabled with the right reason per eligibility failure
  - a lost masked span or changed code block shows English with Retry
  - translation cache hit on reload; no double translation between the opening load and live events
  - `/sidechat new` keeps the mirror
  - auto-mirror default follows cost
  - nothing-to-fork falls back to Haiku
- OpenAI-compatible:
  - multi-byte characters split across chunks arrive whole
  - a 400 on `stream_options` triggers the retry
  - missing usage leaves tokens empty
  - reasoning fields are dropped
- CLI engine:
  - receives the prompt as configured
  - runs in the scratch dir
  - can't be configured over HTTP
- Investigate (the stub checks command construction, stream parsing and the caps):
  - the right flags and working directory
  - file activity streams to the window
  - the timeout and tool-step cap kill the child, and a run stopped mid-tool shows the files it read
  - the prompt goes on stdin
- CLI argument cap: a prompt over the OS cap is never spawned and returns the actionable message; on Windows, `.cmd` and `.bat` profiles are refused.
- Free-to-paid invariant: switching to explain-simply, switching to Smart, choosing a language with no Apple pack, and loading saved settings on a paid path each turn auto-mirror off with a notice.
- Cancel aborts or kills, and the next question starts at once. A cancelled mod call's late usage is still counted.
- A session id change resets the transcript buffer and the mirror.
- Process trees: a stub child that spawns a grandchild leaves no survivor after a cancel, a cap, `/shutdown` or the parent's pipe closing.
- Security:
  - browser requests without a cookie, a wrong `Origin` or a foreign `Host` are refused, and mod requests without the mod secret are refused
  - every launch code works once and expires; a second `/sidechat` mints a new one
  - two servers running at once keep separate cookies, and reopening a window works for each
  - keys never appear in snapshots or logs
  - the key file is protected
  - changing a profile's base URL deletes its key
- Settings survive a new server.
- Every child process dies on `/shutdown` and when the parent's pipe closes.
- The platform adapter picks the right launch command and config dir per OS, and protects the key file. These are asserted on the adapter's own exports, the one exception to driving tests through an outer interface, since one machine runs one OS.
- Queueing.

**Seam 2: the mod via `claude plugin test`.** It checks that:
- command output is display-only
- `/sidechat` and `/sidechat new` are parsed, and `/sidechat` with a window already connected prints the "already open" note without launching anything
- append-event filtering drops subagent, thinking, attachment and hook rows
- AskUserQuestion is forwarded and marked answered
- the nothing-to-fork fallback works
- budget thresholds are tracked

**Seam 3: a headless DOM test of the window** using a lightweight DOM library. It feeds mixed Hebrew/English and Spanish/English samples and XSS payloads in markdown, tool summaries and cards. It asserts the `dir` attributes, LTR code and sanitized output.

**Gated real-`claude` smoke test** (opt-in, run in the spike and before release): Investigate reads no file outside the disposable fixture repo, writes no session file and runs no fixture hooks from user, project or local settings. Run with a clean managed configuration and record the managed-settings caveat.

**Apple helper**: a smoke test that compiles and translates a sentence, run only on an eligible Mac and skipped elsewhere.

**CI**: run seam 1 and seam 3 on macOS, Linux and Windows, and run `claude plugin validate .` in a validation job. Keep the live CLI and Apple translation checks gated.

## Out of Scope

- **v1.1, deferred**: one shared background daemon with a single window and session tabs (repo, branch, unread and AskUserQuestion markers). This needs a new server-to-mod channel (an unverified long-lived request from the mod), startup race handling, heartbeats and last-session shutdown.
- **Not planned**:
  - live streaming of reply text through `turn.step` (risky on the main session's hot path)
  - translating thinking blocks
  - answering AskUserQuestion from the window
  - translating the user's prompts into English for Claude
  - localized interface strings beyond English
  - CLI engines for the mirror
  - sandboxing users' own CLI engines beyond the scratch directory and direct arguments
  - cloud MT services (DeepL, Microsoft)
  - storing translations on disk

## Further Notes

- **Open facts, each resolved in the ticket that needs it**:
  - the spike: cache reuse, `--verbose`, session-file writes, Investigate's budget accounting
  - the mod's budget size and window, and whether cache reads count
  - Apple quality on real dev text (the 20-turn check)
  - Gemini's OpenAI-compatible endpoint and model ids, confirmed at the first live run
- **Parent-exit signal (settled in the platform adapter ticket, #4)**: the mod's `$.process.spawn` gives the child no stdin pipe: with no `input`, "standard input is closed from the start" (`ProcessSpawnRequest.input` in Claude Code 2.1.332's `claude-code.d.ts`). So the server can't wait for stdin to close. Instead of a heartbeat from the mod, the server writes a `ping` line to its stdout every 2 s, a pipe only the mod reads: once the parent is gone, the write fails (`EPIPE`) and the server exits, killing its helpers' process trees. It needs no mod code, works the same on every OS, and is tested by killing the fake parent.
- **Window launch (settled in #4)**: the server launches the window, not the mod. On Linux and Windows a browser started when none is running stays up as that process, so the mod's `$.process.run` would wait on it and `$.process.spawn` would kill it with the module. The server starts each launch command detached, and the mod asks it over the mod channel (`POST /open`), which also answers "already open" while a window is connected. The adapter's launch table is therefore tested at seam 1, not seam 2.
- **Kill caveats (#4)**: when the server is ended by a signal it can't catch (`SIGKILL` anywhere, any kill on Windows), it can't kill its helpers' trees; `/shutdown`, session end, a catchable signal and the parent's pipe closing all do. On Windows, `taskkill /T` can't reach the grandchildren of a helper that has already exited, since the tree is found through living parents.
- **Append events, settled in #9** (Claude Code 2.1.332: a probe mod under `claude -p`, and the API's type declarations):
  - `session.append` fires once per row, and each block of a response is its own row. The event carries no API message id; its `uuid` is the row's id, the same one the transcript file and `$.session.messages({ last })` return. The mirror keys a block by session, row uuid, block index within the row (0 for a response row today) and a hash of its content.
  - A prompt arrives twice: once by the door `queue` (the queue record's text) and once by `prompt`. The mirror keeps only `prompt`.
  - The mod is loaded at session start: `session.start` fired before the first append. Rows a load returns are never appends (`--resume`, and every row from before a mod was enabled or hot-reloaded mid-session), so those turns come from the session message list as history.
  - `/clear` raises `session.end` with reason `clear`, then the process goes on under a new id with no `session.start`. The mod keeps the server on `clear` and `resume`, and the server learns the new id from the next mirror push.
- **Minimum macOS for Fast, settled in #13**: 26.0. The headless `TranslationSession(installedSource:target:)` initializer is `@available(macOS 26.0)` in the Translation framework's interface (`Translation.swiftinterface`, macOS 27.2 SDK); the 26.4 the review gave is the overload that also takes a `preferredStrategy`, which the helper doesn't use. The helper compiled with `swiftc` and translated English to Hebrew on macOS 27.2 (the smoke test). It is built into `~/Library/Caches/sidechat/sidechat-apple-<source hash>`.
- **Fast until the auto-mirror ticket lands (#12)**: `mirrorMode` defaults to `fast`, which applies to `as-written` only. Eligibility is checked per target language when a window opens (that first use builds the helper) and again on each new window or language change while Fast isn't ready. While Fast is disabled, a Fast mirror leaves blocks in English rather than switch engines. A block Fast can't translate cleanly keeps its English with `error` and `via: 'fast'`, so the window offers "Retry with Smart"; every retry runs on Smart. In Fast, AskUserQuestion cards go through Apple too, and live prompts follow auto-mirror while Fast is ready, since that path is free.
- **Repo**: the plugin lives in its own repo, `claude-code-sidechat`, with its own marketplace file and CI. The dsh repo removes the `he-sidecar` plugin and links sidechat from its README. The research notes move with the spec into the sidechat repo.
