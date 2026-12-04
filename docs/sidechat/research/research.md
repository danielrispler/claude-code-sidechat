# Hebrew sidecar for a live Claude Code session

Research note, 2026-12-04. Local Claude Code is `2.1.332` (`claude --version`), logged in with `authMethod: claude.ai` (`claude auth status`). The upstream CHANGELOG head is `2.1.336`. External claims cite the live page fetched today. **V** means verified and **U** means unverified; each tag carries a confidence (H/M/L).

**The goal.** Read Claude Code's output in Hebrew with proper RTL, and ask follow-up questions that use the *live* session's context. The main session must stay English, with nothing added to its context, and there should be no copy-paste.

**Bottom line.**
- The best fit is a new, official mechanism: a **mod** (an in-process plugin, CLI ≥ 2.1.287).
- `$.model.fork({prompt})` sends *the current conversation plus your prompt* as a separate request. It runs on the session's credentials, so it bills to the subscription, and it reads the main prompt cache.
- `$.session.messages()` gives the live transcript.
- So a mod can supply the context and run the model calls on the subscription, while a small local browser page provides the RTL rendering.
- claude-sidecar is a poor base (see §3). `/btw` in the **VS Code extension** already does most of this with zero build: try it first.

---

## 1. Primary-source facts that shape every option

| Fact | Source | Tag |
|---|---|---|
| `/btw` answers from the full conversation, "never enter[s] the conversation history", has **no tool access**, and gives a single response per ask. It replays the newest 20 side exchanges, and pressing `f` forks it into a background subagent. | [interactive-mode#side-questions-with-btw](https://code.claude.com/docs/en/interactive-mode) | V/H |
| In the **VS Code extension**, `/btw` opens a *panel beside the chat* where you can ask follow-ups. The thread survives reloads and keeps 20 exchanges. Requires ≥ 2.1.227. | [vs-code](https://code.claude.com/docs/en/vs-code) | V/H |
| `/btw` debut: the earliest CHANGELOG mention is 2.1.79 (a fix). The "shipped 2.1.72" date still comes only from third-party sources. | CHANGELOG.md:10439 ([raw](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)) | V/H for the mention; debut version U/L |
| VS Code chat panel RTL has been worked on repeatedly: "RTL … rendering reversed" fixed (2.1.69), "RTL … wrong order when mixed with English or code" fixed (2.1.216), "right-to-left text from mods showing its punctuation on the wrong side" fixed (2.1.332). | CHANGELOG.md:10860, 7710, 1008 | V/H that fixes shipped; current quality U/M |
| Terminal RTL: Hebrew was fixed for Windows Terminal, conhost and the VS Code terminal (2.1.74). A mod `Text` got a `dir` prop whose rows read RTL "on Windows and in VS Code's terminal" (2.1.300). Nothing is said for macOS terminals. | CHANGELOG.md:10604, 3757 | V/H; macOS terminal quality U/M (a third-party mod reports iTerm2 works only "with bidi setting on", [eladcandroid/claude-code-hebrew-rtl](https://github.com/eladcandroid/claude-code-hebrew-rtl)) |
| **Mods** draw panes (with `Markdown`, `Input` and buttons) in the CLI, the Desktop Code tab and the VS Code panel. They also run in `-p`, but draw nothing there. | [mods/overview#where-mods-run](https://code.claude.com/docs/en/plugins/mods/overview), [mods/interface](https://code.claude.com/docs/en/plugins/mods/interface) | V/H |
| `$.model.fork({prompt})` sends "the conversation so far, then your prompt". Claude's tools are attached but the model "can't call" them. It "repeats the conversation's last request, so the Claude API serves most of it from the prompt cache", and it bills to "the user's plan, API key, or cloud provider". | [mods/api#call-a-model](https://code.claude.com/docs/en/plugins/mods/api) | V/H |
| That a `$.model.fork` exchange is **not** written into the main history is implied (it is the mod's own request, like `/btw`) but not stated. | same | U/M-H |
| Mods also get `$.session.messages()` (live `{role,text,toolUses}`), `$.fs`, `$.process.spawn`, `$.http.fetch`, `$.clock.every`, `turn.complete` events, and `$.command.register` (with `isTextDisplayOnly` to keep command output away from Claude, ≥ 2.1.326). | [mods/api](https://code.claude.com/docs/en/plugins/mods/api) | V/H |
| Hooks receive `transcript_path`, but "the transcript file is written asynchronously and may lag". Stop/SubagentStop carry `last_assistant_message`. `async: true` runs a hook in the background. Plain stdout reaches Claude only on UserPromptSubmit, SessionStart and a few other events. Stop affects context only through JSON decision or `additionalContext` output. | [hooks#common-input-fields](https://code.claude.com/docs/en/hooks) | V/H |
| `--fork-session` and SDK `forkSession`: a "new session that starts with a copy of the original's history. The original stays unchanged." Two processes resuming the *same* ID both write one transcript and lose messages, so the docs say to add `--fork-session`. | [sessions#branch-a-session](https://code.claude.com/docs/en/sessions), [agent-sdk/sessions](https://code.claude.com/docs/en/agent-sdk/sessions) | V/H |
| `claude -p --resume <id>` on a session running **in the background** attaches to it and sends the prompt as its next turn (pollution!) unless flags such as `--output-format json` are present; `--fork-session` resumes a copy instead. | [sessions#resume-a-running-background-session](https://code.claude.com/docs/en/sessions) | V/H |
| Auth for `-p`: "bare mode doesn't use your subscription login", which implies that non-bare `-p` does. Non-bare `-p` loads the project's hooks, plugins, MCP servers and CLAUDE.md. The Agent SDK note forbids *third-party products* from offering claude.ai login; it doesn't address personal scripts. | [headless#start-faster-with-bare-mode](https://code.claude.com/docs/en/headless), [agent-sdk/overview](https://code.claude.com/docs/en/agent-sdk/overview) | V/H for the docs text; "personal `-p` on subscription is fine" U/M |
| Cache: a fork "inherits the parent's system prompt, tools, and conversation history exactly, so its first request reads the parent's cache". A changed system prompt, model or tool set invalidates it. A resumed conversation "keeps the system prompt it started with". The main conversation gets a 1h TTL on a subscription; "everything else", forks included, gets 5m. | [prompt-caching](https://code.claude.com/docs/en/prompt-caching) | V/H |
| The JSONL format is "internal to Claude Code and changes between versions"; the docs recommend `/export`, `-p --resume`, hooks or the SDK instead. Locally, entries are typed `user`/`assistant`/`attachment`/`system`/`api-request`… and linked by `parentUuid`. | [sessions#where-transcripts-are-stored](https://code.claude.com/docs/en/sessions); local transcript inspection | V/H |
| Browser RTL: `dir="auto"` takes its direction from the *first strong character*, so a Hebrew paragraph that starts with `useEffect` goes LTR. `unicode-bidi: plaintext` applies the UBA P2/P3 rules per paragraph. | [MDN dir](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/dir), [MDN unicode-bidi](https://developer.mozilla.org/en-US/docs/Web/CSS/unicode-bidi) | V/H |

**What this means for RTL:** in a browser you control the RTL fully. Set `dir="rtl"` on the Hebrew answer container, force `pre, code { direction: ltr; unicode-bidi: isolate }`, and use `<bdi>` or `unicode-bidi: plaintext` on mixed lines. The VS Code panel is probably good but not under your control. Terminals are the weakest. (U/M on the last two: not tested here.)

---

## 2. Options compared

### (a) Local web view: tail the JSONL, and answer each question with `claude -p --resume <id> --fork-session`
- **Live sync**: each question forks the session *as it is now*, so the context is live. But the transcript "may lag", so the newest turn can be missing for a beat. **V/H**
- **Tools and repo access: yes, the only option with real tools.** Run it with `--permission-mode plan` or a `dontAsk` + Read/Grep allowlist. Each process starts without the main session's grants. **V/H**
- **Main-session safety**: the original JSONL is only read, and never written while you keep `--fork-session` (V/H). Every question adds a new `.jsonl` to the project. Without `--fork-session` you corrupt the main transcript (V/H).
- **Pollution traps**:
  - Non-bare `-p` runs the repo's `.claude/settings.json` hooks and plugins. In dsh that means 23 auto-enabled plugins, plus any SessionStart or Stop hooks with side effects. **V/H that they load; side-effect risk U/M**
  - `--bare` avoids that but needs an API key. **V/H**
- **Cost and cache**:
  - The fork reads the main cache only if the model, system prompt and tools are identical.
  - Don't add `--append-system-prompt`; put the Hebrew instruction in the user prompt.
  - A different plugin or tool set under `-p` could miss the cache entirely. That means re-sending 100k+ tokens uncached per question. **U/M**
- **Latency**: CLI cold start plus loading plugins and MCP, then the model call. Probably seconds before the first token. **U/M, not measured**
- **Multi-turn**: re-forking from the main session each time loses your earlier Hebrew Q&A. Replay the last N exchanges inside the prompt, as `/btw` does. **design note**
- **Effort**: about 1–2 days, including the RTL page, a stream-json reader and a session picker.

### (b) Stop hook pushes each assistant turn to a live viewer with auto Hebrew translation
- Use `last_assistant_message` from the Stop input; don't parse the transcript. Run with `async: true` and exit 0 with no stdout, so nothing reaches Claude. **V/H**
- **Translation call**: `claude -p` from inside a Stop hook loads the same hooks, so it can recurse. Guard with an env var, or use `--bare`/`--settings` (an API key) or a direct API call. **V/H for loading; recursion risk U/H**
- It translates *every* turn: you pay even for turns you skip, though a cheap model (Haiku) keeps it small. It has no Q&A by itself; pair it with (a) or (g).
- **Effort**: about 0.5 day on top of a viewer.

### (c) Thin `--fork-session` wrapper in a split terminal
- This is just `claude --resume <id> --fork-session --permission-mode plan`. Tools work and it costs about 0 hours (V/H).
- But it is a **snapshot** taken at fork time: you re-fork to catch up, and you lose the side thread each time.
- It also renders in the terminal, which is the worst place for RTL on macOS (U/M).
- It is fine as a fallback for "investigate with tools".

### (d) Extend or fork claude-sidecar
See §3. It is a snapshot design built on OpenCode with provider keys. It is far from this purpose and stale since April.

### (e) Integrate into dsh-visual or dsh-session-brief
- Both skills produce **static, dated HTML snapshots** with git-pinned evidence and Playwright checks (`skills/engineering/dsh-session-brief/SKILL.md:44-46`, `skills/engineering/dsh-visual/SKILL.md:10-19`). There is no chat and no live update.
- **Blind spot**: a skill runs *inside* the session that invokes it. Calling it from the main session pollutes the main session; it is only clean when run from a fork.
- A good *secondary* use: "explain this turn in Hebrew as a page", run from a `--fork-session`.
- The natural dsh home for the real tool is `plugins/<name>/`, as a first-party mod plugin, then run `scripts/gen-marketplace.sh` (dsh CLAUDE.md). It is not `skills/`.

### (f) `/btw` as-is
- **Terminal**: it has the live context, adds no history, is cheap while the cache is warm, and runs even while Claude works. **V/H**
  - It is an overlay with no follow-up turns, rendered in the terminal, with no tools.
- **VS Code extension**: a panel beside the chat with follow-up questions, which is a webview with the RTL fixes listed above. **V/H**
  - This is close to the whole requirement, except tools and auto-translation.
- **The catch**: you must run the main session in the VS Code extension, not in the terminal.
  - The extension refuses to share a session that is open in a terminal ("Using it in two places at once can mix up its messages") ([vs-code](https://code.claude.com/docs/en/vs-code)). **V/H**
- Ask in Hebrew ("ענה בעברית"). The `language` setting would change the *main* session too, so don't use it. **V/H** ([settings-reference](https://code.claude.com/docs/en/settings-reference))
- **Effort**: 0.

### (g) NEW: a mod with a "Hebrew" pane, using `$.model.fork` (best leverage)
- `/he` opens a pane with an `Input` and a `Markdown` answer.
- Each question calls `$.model.fork({prompt: hebrewInstruction + lastN side-exchanges + question})`.
- **Context**: the live, in-memory conversation, with no transcript lag. **V/H**
- **Credentials and cache**: it uses the session's credentials, so the subscription, and it reads the main cache, so it is fast and cheap. **V/H**
- No new session files and no hooks re-run. **V/M**
- **No tools.** It is the same limit as `/btw`. A workaround: the mod reads files the user names with `$.fs.read` and inlines them into the prompt.
- **Optional auto-translate**: on `turn.complete`, run `$.model.complete({model:'haiku', prompt: lastAssistantText})` into the pane.
- **RTL**:
  - Good in the VS Code panel; the 2.1.332 fix exists precisely for RTL mod text.
  - Desktop Code tab: unknown.
  - macOS terminal: weak unless the terminal does bidi.
- **Prior art**: [boykioyb/claude-code-translate-mod](https://github.com/boykioyb/claude-code-translate-mod) is a translate pane on the user's own Claude model. [wmwby/claude-code-translate](https://github.com/wmwby/claude-code-translate) translates I/O. Both have 0 stars; they show the pattern works, but they are not a base.
- **Effort**: about 0.5–1 day.

### (h) NEW: a mod as the bridge plus a local browser page (recommended end state)
- This is (g)'s engine with the UI moved to a browser tab, so the RTL is fully controlled.
- **How it works**:
  - The mod `$.process.spawn`s a tiny loopback server, or writes JSON files.
  - The page shows a live Hebrew mirror of each turn, from `turn.complete` plus an optional Haiku translation.
  - The page has a question box. The mod polls the inbox with `$.clock.every`, then answers with `$.model.fork`.
- It works with the main session in a terminal. **V/H for the APIs; the end-to-end design is untested, U/M**
- **Effort**: about 2–3 days. Risks: server lifecycle, and the mod API is young (timers stop on reload).

### (i) Existing OSS live viewers (as the mirror component only)
- [claude-code-log](https://github.com/daaain/claude-code-log): MIT, 1.3k★, pushed 2026-11-24. `serve --watch` makes "an open session page grow as messages arrive". No chat, no Hebrew.
- [claude-code-viewer](https://github.com/d-kimuson/claude-code-viewer): MIT, 1.3k★, pushed 2026-08-18. It watches sessions live from `~/.claude/projects`. In subscription mode its chat becomes a "copy command" mode.
- [claudecodeui](https://github.com/siteboon/claudecodeui) and [opcode](https://github.com/winfunc/opcode): AGPL-3.0, so heavier and copyleft.
- Their RTL handling was not checked (U/L).
- Useful as a read-only mirror next to (g). Not worth adopting for the Q&A part.

---

## 3. claude-sidecar: build vs contribute

Read at commit `d1060bc` (2026-04-04), in a shallow clone.

- **License and activity**:
  - MIT; 23★ and 8 forks.
  - The last push was **2026-04-06**, eight months ago.
  - `jrenaldi79` made 292 of 294 commits.
  - PR #30 (a security fix) and #25 are open and unanswered (`gh api`).
  - **Low maintenance: contributions would likely stall.** V/H
- **Context is a snapshot**: `filterContext` reads the JSONL once with `fs.readFileSync` (`src/jsonl-parser.js:34`), capped at 50 turns / 80,000 tokens (`src/cli.js:27-28`, `src/context.js:146-188`). It then shows a "drift" warning when the main session moves on (`src/drift.js:70-131`). It is **not live.** V/H
- **UI**: Electron hosts the **OpenCode web UI** in a BrowserView (`electron/main.js:149-152`, README:164,542). RTL depends on OpenCode's UI, which was not checked (U/L).
- **Auth**: provider API keys stored in `~/.config/sidecar/.env`, including `ANTHROPIC_API_KEY` (`src/utils/api-key-store.js:14`, README:112). There is no subscription path, so Claude via sidecar means API billing. V/H
- **Read-only enforcement**: delegated to OpenCode agent modes (`src/prompt-builder.js:190-214`). V/M
- **Fold**: writes a `[SIDECAR_FOLD]` summary to stdout for the main session to ingest (`electron/fold.js:43-55`). That is the exact opposite of "unpolluted", so you would just never fold. V/H
- **Verdict**: its purpose is multi-model second opinions that fold back. Ours is live, single-model, Hebrew, and never folds back. You would replace its context loader, its UI and its auth. Don't build on it, and contribute only if you want a different feature there. **Recommendation confidence H.**
- **Other projects**: none does live-context Hebrew Q&A. A standalone mod plugin is small enough to own, and dsh's `plugins/` lane is the right home if you want it public. dsh rules require that skill and plugin text name no person or machine.

---

## 4. Ranking

| Rank | Option | UX comfort (RTL / live / no-copy) | Tools | Cost path | Effort |
|---|---|---|---|---|---|
| 1 | **(f) `/btw` in the VS Code extension**: try today | Good / live / yes | No | Subscription, cache-warm | 0 |
| 2 | **(h) Mod + browser page**: recommended build | Best / live, in-memory / yes, plus auto-mirror | No (inline files) | Subscription, cache hit | 2–3 d |
| 3 | (g) Mod pane only (step 1 of h) | Good in VS Code, weak in macOS terminal / live / yes | No | Subscription, cache hit | 0.5–1 d |
| 4 | (a) Web page + `-p --resume --fork-session` | Best / live, may lag / yes | **Yes** | Subscription (U/M); possible cache miss | 1–2 d |
| 5 | (b) Stop-hook auto-translate | Mirror only | n/a | Per-turn Haiku | +0.5 d |
| 6 | (c) Split-terminal fork | Poor / snapshot | Yes | Subscription | 0 |
| 7 | (e) dsh-visual pages | Good RTL / snapshot | n/a | n/a | 0.5 d |
| 8 | (d) claude-sidecar | Unknown RTL / snapshot | Yes | API keys | Large |

**Recommendation.**
1. Today: run one real session in the VS Code extension and use `/btw` in Hebrew. If its RTL and follow-ups are good enough, stop there.
2. If you need to stay in the terminal or want a nicer page: spike (g) first (half a day). This confirms `$.model.fork` does not touch the main history and measures its latency and cache reads.
3. Then grow it into (h).
4. Keep (a) as an on-demand "investigate with tools" button inside the same page, because only that path can read the repo.

**Top uncertainties to test first.**
1. `$.model.fork` really leaves the main history untouched, and reads the cache (check `usage.cache_read_input_tokens`).
2. RTL quality with mixed Hebrew and code in the VS Code `/btw` panel and in mod panes, compared with the user's actual terminal.
3. Whether `claude -p --resume --fork-session` in this repo hits the main cache and stays free of hook side effects, or whether it re-sends the whole context uncached each question.
