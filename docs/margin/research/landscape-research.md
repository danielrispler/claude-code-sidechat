# Landscape check: existing tools near he-sidecar

Research note, 2026-12-04, sibling of [research.md](research.md) and [translation-research.md](translation-research.md). It checks what already exists before `plugins/he-sidecar` is finalized. Stars and last push come from `gh api repos/OWNER/REPO` today; code was read in shallow clones (never run) at the commit named in each permalink. **V** means verified and **U** means unverified; each tag carries a confidence (H/M/L).

**Our design, for comparison** (`plugins/he-sidecar`): a mod (`hooks/register.ts`) starts a loopback node server and pushes `$.session.messages()` after every `turn.complete`. A Chrome app window (`server/ui.html`, `dir="rtl"`) shows a Hebrew side chat and optional auto-translate. Answers come from Gemini (API key), Claude Haiku (`$.model.complete`) or Claude Fork (`$.model.fork`). Command output is display-only.

**Bottom line.**
- **Nothing found combines all four**: live mirror, proper browser RTL, zero-pollution follow-up Q&A, and no extra paid key. Each project covers one or two (§2). V/M-H (the search was broad but can't be exhaustive).
- The space is crowded in two separate lanes. One lane is **in-terminal translation mods** (fanyi, sermo, translate-bridge, about 10 more). The other is **side-chat mods** (aside, btw-chat). A third group are **RTL patches** for the terminal or VS Code. None of them renders outside Claude Code except the full web clients.
- The closest single tool is **siteboon/claudecodeui** (14.9k★, AGPL-3.0). It is a full browser client with native and forked side questions, but it uses `dir="auto"` and has no translation.
- **Verdict: keep building he-sidecar, and borrow specific parts** (§4). The biggest win is fanyi's MIT-licensed Apple on-device helper, which removes the need for a Gemini key for auto-translate. Confidence H.

---

## 1. Comparison table

"Pushed" is `pushed_at`. "Hook" lists the Claude Code mechanism used. "Key" says whether a paid key outside the Claude subscription is needed by default.

| Repo | ★ / pushed | License | Hook | UI | RTL | Side Q&A | Model / key | Tag |
|---|---|---|---|---|---|---|---|---|
| [JrCx7scC/claude-code-fanyi](https://github.com/JrCx7scC/claude-code-fanyi) | 16 / 2026-10-03 | MIT | Mod (`prompt.submit`, `session.append`, `ui.render` ×6, `tool.call`) plus a bundled stdio MCP server | Terminal / Desktop, inline under each block | No RTL code. `ar` is in the language list; `he` is not, though a free-form tag is accepted (README "Your language") | No | OpenAI-compatible key (default DeepSeek via OpenCode Go), **or Apple on-device (no key)** | V/H |
| [jhao0413/sermo](https://github.com/jhao0413/sermo) | 12 / 2026-11-14 | **none** | Mod (`turn.step` generator, `prompt.submit`, `ui.render`). Also a Pi extension. | Terminal | No | No | Default `microsoft` = the undocumented `edge.microsoft.com/translate` endpoint (no key); or `session` = `$.model.complete` (subscription); or OpenAI-compatible | V/H |
| [xiaobaaaa/translate-bridge](https://github.com/xiaobaaaa/translate-bridge) | 1 / 2026-10-25 | MIT | Mod (`prompt.submit`, `ui.render`) | Terminal / Desktop | No | No | Own OpenAI-compatible key; ordered `fallback` list over 6 named providers | V/H |
| [kakha13/claude](https://github.com/kakha13/claude) (georgian-bridge) | 14 / 2026-10-06 | **none** | Mod (`prompt.submit`) | Terminal (input only) | n/a | No | Haiku via `$.model.complete` (subscription) | V/H |
| [jrenaldi79/sidecar](https://github.com/jrenaldi79/sidecar) (the "claude-sidecar" in research.md; `jrenaldi79/claude-sidecar` is a 404) | 23 / 2026-04-06 | MIT | JSONL snapshot | Electron + OpenCode web UI | Unchecked | Yes, snapshot, folds back | OpenRouter / provider keys | V/H (link); see research.md §3 |
| [JayDoubleu/aside](https://github.com/JayDoubleu/aside) | 7 / 2026-09-14 | MIT | Mod (`$.model.fork`, falling back to `$.model.complete`) | Terminal side pane | No | **Yes, zero-pollution, measured** | Subscription | V/H |
| [Coverup20/claude-code-btw-chat](https://github.com/Coverup20/claude-code-btw-chat) | 0 / 2026-11-14 | MIT | Mod (`$.model.fork`) | Terminal side pane | No | Yes (12 exchanges replayed) | Subscription | V/H |
| [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) | 14,906 / 2026-12-04 | AGPL-3.0 | Agent SDK: full client; side question by native `askSideQuestion` or by `resume` + `forkSession` | **Browser** | `dir="auto"` on messages (`MessageComponent.tsx:139,161,196,432`): first-strong only | **Yes**, read-only fork with Read/Grep/Glob | Subscription via local CLI | V/H for code; whether it serves sessions started in a plain terminal is U/M |
| [eladcandroid/claude-code-hebrew-rtl](https://github.com/eladcandroid/claude-code-hebrew-rtl) | 0 / 2026-11-25 | MIT | Mod (`ui.render`, `prompt.change`) | Terminal | **Yes**: pre-flipped bidi plus right-align; tested in cmux, iTerm2 (bidi on) and Apple Terminal | No | none | V/H (README); rendering untested here |
| [DanielCohen07/claude-code-hebrew](https://github.com/DanielCohen07/claude-code-hebrew) | 0 / 2026-10-27 | MIT | Mod (`ui.render` plus a system-prompt note) | Terminal; adds RLM marks for Desktop / VS Code | **Yes** (U+200F per block) | No | none | V/H |
| [avraham12200540/claude-code-hebrew](https://github.com/avraham12200540/claude-code-hebrew) | 0 / 2026-10-16 | MIT | Mod (`prompt.compose`, `tool.call` blocks English labels, `classic.Stop` recheck) | Terminal / Desktop | Yes (RLM marks) | No. It makes **the main session itself** Hebrew, which is the opposite of our goal | Subscription | V/H |
| [aliir74/claude-code-rtl](https://github.com/aliir74/claude-code-rtl) | 2 / 2026-10-29 | MIT | Mod plus external `fribidi` | Terminal | Yes (fa/ar/he, Arabic shaping) | No | none | V/H (README) |
| [noambrand/kivun-terminal-wsl](https://github.com/noambrand/kivun-terminal-wsl) | 13 / 2026-12-01 | MIT | Ships a bidi-capable terminal (Windows / Linux) | Terminal | Yes | No | none | V/M (description only) |
| [yechielby/claude-code-rtl-extension](https://github.com/yechielby/claude-code-rtl-extension) | 46 / 2026-07-28 (17,575 VS Code installs) | MIT | VS Code extension injecting CSS into the official extension's webview | IDE panel | Yes | Only through the official `/btw` panel | none | V/H for metadata; behaviour U/M. About 7 more RTL extensions exist (marketplace query "claude code rtl"). |
| [d-kimuson/claude-code-viewer](https://github.com/d-kimuson/claude-code-viewer), [daaain/claude-code-log](https://github.com/daaain/claude-code-log) | 1,307 / 2026-08-18; 1,281 / 2026-11-24 | MIT | JSONL watch | Browser | No `dir="auto"` hit in code search | No | n/a | V/M (from research.md §2(i); RTL via code search only) |
| [KyleAMathews/claude-code-ui](https://github.com/KyleAMathews/claude-code-ui) | 417 / 2026-01-09 | none | JSONL watch daemon | Browser kanban of sessions | No | No (Sonnet summaries) | Anthropic API key (README "Generates AI summaries via Claude Sonnet API") | V/M |

**Smaller translation mods seen, all 0★, terminal only** (V/H for README claims, code not read):
- [AceSilent/quick-translate](https://github.com/AceSilent/quick-translate): Google Translate, plus a per-reply "translate" button.
- [JarredRbw/claude-code-bilingual-zh-en](https://github.com/JarredRbw/claude-code-bilingual-zh-en): Claude by default; Google Cloud, DeepL or LibreTranslate optional; placeholder protection.
- [ImTopz/translate-to-english](https://github.com/ImTopz/translate-to-english): Haiku pre-translates only for Opus/Fable sessions.
- [CreeperZzz/prompt-translator](https://github.com/CreeperZzz/prompt-translator): rewrites the draft in place from icons above the prompt.
- [wmwby/claude-code-translate](https://github.com/wmwby/claude-code-translate) and [boykioyb/claude-code-translate-mod](https://github.com/boykioyb/claude-code-translate-mod): already listed in research.md.

**Excluded after checking**:
- [Diluka/dsh-side-session](https://github.com/Diluka/dsh-side-session) is for DeepSeek Harness, not Claude Code.
- [riodenaro/hermes-ask-plugin](https://github.com/riodenaro/hermes-ask-plugin) is for Hermes.
- The "claude code sidecar" search hits (snagnever, smlfg, wai-lau…) are command filters or Agent-SDK hosts, not Q&A over a live session.

**Searched**:
- `gh search repos`: about 30 queries across the three buckets.
- `gh search code "model.fork"` in `register.{ts,tsx,js}`: about 90 mods use it; aside is the only side-chat among those whose names suggest one.
- The npm registry (nothing relevant), HN Algolia (one hit: kivun-terminal-wsl), and the VS Code Marketplace gallery API.
- **Reddit r/ClaudeCode: not checked.** `reddit.com/…/search.json` returned non-JSON (blocked).

---

## 2. Gap check

**Question:** does anything combine a live session mirror, proper browser RTL, zero-pollution follow-up Q&A, and no extra paid key?

**Answer: no.** V/M-H. Closest candidates:

| Candidate | Live mirror | Browser RTL | Zero-pollution Q&A | No paid key | What's missing |
|---|---|---|---|---|---|
| claudecodeui | Yes, for sessions it hosts | Partial: `dir="auto"`, so a Hebrew line that opens with an English word goes LTR (research.md §1) | Yes: `persistSession: false`, read-only tools ([provider.ts:99-117](https://github.com/siteboon/claudecodeui/blob/747a8e2fd219ca9c0baa576e710577f2056dabd2/server/modules/providers/list/claude/claude-side-question.provider.ts#L99-L117)) | Yes (local CLI login) | No translation and no Hebrew tutor. You must run the session *in* its client. AGPL and a very large codebase. |
| aside / btw-chat | No mirror; the pane sits beside the transcript | No (terminal) | **Yes**, structurally (aside FINDINGS §9) | Yes | No Hebrew or browser |
| fanyi / sermo | In-terminal translation of every block | No (terminal; no RTL handling) | No | fanyi with Apple: yes. sermo `session`: subscription | No Q&A, no RTL |
| VS Code `/btw` + an RTL extension | Official panel | Yes (patched CSS) | Yes (official `/btw`) | Yes | The main session must run in VS Code, not the terminal (research.md §2(f)). No auto-translate. |

he-sidecar fills that gap. One caveat: as built today it is **not** keyless by default. `AUTO_DEFAULT = 'gemini:gemini-3.5-flash-lite'` and `QA_DEFAULT = 'gemini:gemini-4-hydrogen'` (`server/server.mjs:30-31`), and the README asks for a billed key. The Claude Haiku and Fork options are keyless. Borrow #1 below closes the auto-translate side.

---

## 3. Ideas worth borrowing

Ordered by value. "Fit" says where each idea would go in `plugins/he-sidecar`.

### 3.1 fanyi's Apple on-device engine (MIT; copy with attribution). Value: high
- **Helper**: [apple/FanyiApple.swift](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/apple/FanyiApple.swift) is 113 lines.
  - It is a long-lived process that reads one JSON request per line: ops `detect` (NaturalLanguage), `status` and `translate`.
  - It caches one `TranslationSession` per language pair (`:30, :65-66`).
  - It checks `LanguageAvailability` and returns a readable error when the pack isn't downloaded (`:58-63`).
  - It batches with `translations(from:)` and `clientIdentifier` to map results back (`:68-76`).
- **Build and invoke**: [mcp/translator.mjs:174-222](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/mcp/translator.mjs#L174-L222).
  - On first use it runs `xcrun swiftc -parse-as-library -O` into a data dir, naming the binary by the **sha256 of the source** so an edit rebuilds it. It writes to a `.tmp` and then renames.
  - It spawns the binary once and matches replies by `id`. On exit it rejects every pending request.
- **Markdown masking**: [mcp/markdown.mjs](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/mcp/markdown.mjs).
  - It works line by line. Fences, list and heading prefixes, and table pipes stay literal. Inline code, link targets and URLs become `⟦n⟧`.
  - Its rebuild silently keeps a missing placeholder. Add the "every placeholder exactly once, else show English" validator from translation-research.md §3.
- **Fit**:
  - Add an `apple` engine to the auto-translate dropdown in `server/server.mjs`, and make it the default instead of `gemini:gemini-3.5-flash-lite`. The server already spawns from node, so no mod change is needed.
  - It is exactly the pipeline translation-research.md §5 planned. fanyi is a working, tested implementation of it (V/H that the code exists; quality on real turns is still U/M, as noted there).
- Also worth taking: the script check (`translator.mjs:99-150`), which skips a block already in the target language at no cost.

### 3.2 aside's measured `$.model.fork` facts, and a fallback when there is nothing to fork. Value: high
[docs/investigation/FINDINGS.md](https://github.com/JayDoubleu/aside/blob/cf2b7562ae7b376cdcf9e2436a926aba77dc759f/docs/investigation/FINDINGS.md) answers research.md's top uncertainty #1 with measurements. Its author measured on 2.1.270 and we run 2.1.332, so these are third-party V, U/M for our version.
- **Fork internals** (`:36`): the fork runs with `skipTranscript: true`, a constant-deny `canUseTool` and `maxTurns: 2`. In every probe the message count was unchanged after forks (`:170`).
- **Cost** (`:44-54`): one cache read of the whole prefix (72,848 read for a 73k-token session) plus a few dozen new tokens.
- **Model budget** (`:36`): a **per-plugin session budget of 2,000,000 tokens** for mod model calls. A long session with auto-translate on Haiku plus whole-session Claude Fork questions could hit it. U/M whether cache reads count toward it.
- **When a fork answers** (`:87`):
  - It resolves empty **until the session's first turn completes**.
  - After that, it answers from the *last completed* turn even while a new turn runs.
  - On the current API the shape is `{isAnswered:false, reason:'nothing-to-fork'}` ([btw-chat register.tsx:62-66](https://github.com/Coverup20/claude-code-btw-chat/blob/4e61f140fec321ccdbd20a2d0cea093666de0e54/hooks/register.tsx#L62-L66)).
- **Fallback**: aside answers over `$.session.messages()` with Haiku, capped at 60k chars and labelled `live` ([register.ts:94-107, 109-133](https://github.com/JayDoubleu/aside/blob/cf2b7562ae7b376cdcf9e2436a926aba77dc759f/hooks/register.ts#L94-L133)).
- **Fit**: in `runClaude` (`hooks/register.ts:48-60`), when `reason === 'nothing-to-fork'`, re-run as Haiku over the transcript, or tell the server so the UI says "ask again after the first turn". Today the raw reason is shown as an error. Also show a budget warning if `$.model.*` starts failing with the budget message.

### 3.3 A tools-enabled "investigate" fork without pollution (claudecodeui). Value: medium
research.md §2(a) worried that `claude -p --resume --fork-session` writes a new `.jsonl` per question and loads the repo's hooks and plugins. claudecodeui's fork options solve both ([claude-side-question.provider.ts:99-117](https://github.com/siteboon/claudecodeui/blob/747a8e2fd219ca9c0baa576e710577f2056dabd2/server/modules/providers/list/claude/claude-side-question.provider.ts#L99-L117)):
```
resume, forkSession: true, persistSession: false,
tools/allowedTools: ['Read','Grep','Glob'], permissionMode: 'dontAsk',
settingSources: [], strictMcpConfig: true, maxTurns: 4
```
- They measured the fork at about 5–7.5 s median, against about 1.5–2 s for the SDK's undocumented native `askSideQuestion` (`claude-runtime.provider.ts:2105-2113`).
- Their `systemPrompt.append` would break the main cache (research.md §1). Put the Hebrew instruction in the user prompt instead.
- Read the code for the idea only: the license is AGPL. The option names are public SDK API.
- **Fit**: an optional "חקור עם כלים" button in `server/ui.html`. `server.mjs` would run the Agent SDK `query` (or the CLI: `claude -p --resume <id> --fork-session --no-session-persistence`. The flag exists in local `claude --help`, V/H; that it matches `persistSession: false` is U/M) with those options. This is the only path that can read the repo.

### 3.4 Translate per block as it is stored, and keep translations across reloads (fanyi). Value: medium
- **Per block**: [register.js:841-855](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/hooks/register.js#L841-L855) translates each assistant **text block** from `session.append`, in the background, instead of waiting for the turn to end. It skips subagents (`e.agentId`).
- **Saved store**: [register.js:31-95](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/hooks/register.js#L31-L95) keeps finished translations in `$.store`, capped at about 3 MB, so a restart or `/resume` redraws them without new calls.
- **Limits**: [register.js:221-223](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/hooks/register.js#L221-L223) caps concurrency at 3 and retries at 2 s and 6 s.
- **Fit**:
  - In `hooks/register.ts`, add `on('session.append')` that posts new assistant text blocks to the server. The Hebrew mirror then fills in while Claude is still working, not only after `turn.complete`.
  - Persist the server's translations keyed by block hash (today `chat` lives only in memory in `server.mjs`).

### 3.5 Bilingual AskUserQuestion (fanyi). Value: medium, and changes only the drawing
- **Drawing**: [register.js:465-500, 906-915](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/hooks/register.js#L465-L500) rewrites the dialog's props in `ui.render { component: 'AskUserQuestion' }`.
  - The question gets its translation on the next line.
  - Descriptions get `→ translation`.
  - **Option labels stay English**, because the label is the answer Claude receives and the dialog refuses a rewrite of it. The label's translation goes at the front of the description instead.
  - The header chip is translated only if it fits in 12 characters.
- **Batching**: the short strings of one draw are batched into one numbered request, split back by `^\d+[.)]` (`:433-455`). If the model merged lines, it falls back to one request per string.
- **Typed answers**: these go back to English in `tool.call { tool: 'AskUserQuestion' }` after `next(e)` (`:939-947`).
- **Fit**: two options.
  - (a) The non-invasive one, matching our "terminal untouched" stance: on `ui.render AskUserQuestion`, post the questions to the server and show them in Hebrew in the window, then call `next(e)` unchanged.
  - (b) fanyi's in-terminal bilingual dialog. `ui.render` changes only the drawing, not the model's context, so it is still zero-pollution.

### 3.6 Watching the live stream through `turn.step` (sermo). Value: low to medium, but risky
- **How sermo does it**: [register.js:870-918](https://github.com/jhao0413/sermo/blob/e2cca9f1d2de5bdbc194cc358cc9a4a59d0fbb21/claude/sermo-translate/hooks/register.js#L870-L918) wraps `turn.step` as an async generator.
  - It buffers the `kind: 'thinking'` chunks of one block, translates them, and yields the translation in the first chunk's `text` (empty text in the rest).
  - It keeps each chunk's other fields, so the signed thinking block in the transcript is preserved ("retaining each chunk's ref preserves the engine's signed transcript block").
  - On a stream error it re-yields the untranslated chunks. It only affects the live display.
- **Fit**: an observe-only version would `yield chunk` unchanged and tee the text and thinking deltas to the server. The window could then stream Claude's reply, and its thinking, live.
- **Risks**:
  - The hook sits on the main turn's hot path, so any throw or await delay slows or breaks the main session.
  - sermo has **no license**, so take the idea, not the code.
  - It is U/M whether `$.session.messages()` exposes thinking at all.
  - Spike it before adopting.

### 3.7 Smaller patterns
- **Hebrew→English input** (fanyi [register.js:828-838](https://github.com/JrCx7scC/claude-code-fanyi/blob/dea8e05b3556d473bf07f1d40c2ab98cb8789db9/hooks/register.js#L828-L838); sermo's safer version at `register.js:942-972`).
  - sermo hooks only `origin.kind: 'composer'`.
  - It validates the rewrite with `okRewrite` (`:526-570`), which rejects meta-preambles and checks that inline code is unchanged.
  - It masks `@file` mentions and fails if they changed (`:573-593`).
  - It skips stack traces, JSON, logs and diffs with `looksTechnical` (`:213-238`).
  - It **drops** the prompt on failure rather than sending the Hebrew.
  - **Not recommended for he-sidecar**: it rewrites what the main session receives, which goes beyond a read-only sidecar. Keep it as a possible separate opt-in mod.
- **RLM per paragraph** ([DanielCohen07 markdown.ts:237-270](https://github.com/DanielCohen07/claude-code-hebrew/blob/8b3641b773dc57f4c6e519ee64573d15e49b8188/hooks/markdown.ts#L237-L270)).
  - Our `server/ui.html:36` sets `unicode-bidi: plaintext` on `p, li, h*`, which picks direction from each paragraph's first strong character.
  - Backticked code is isolated (`:37-38`), so it is skipped. But a Hebrew paragraph that opens with a bare English word ("Claude כתב…") will render LTR. U/M, not tested in the browser.
  - Prefixing U+200F to Hebrew-containing translated paragraphs fixes this. So does forcing `dir="rtl"` on translated blocks, as translation-research.md §3 recommends.
- **Provider fallback chain** (translate-bridge README "fallback"): on a Gemini error, retry the same request on Haiku rather than failing the turn's mirror.
- **Don't borrow**: sermo's default `edge.microsoft.com/translate/translatetext` (`register.js:106-121`). It is an undocumented endpoint with no key, and the same concerns as the `gtx` endpoint ruled out in translation-research.md §2 apply (U/M on its terms).

---

## 4. Verdict

**Keep building he-sidecar as planned, and borrow parts. Don't fork or contribute.** Confidence **H**.

- **Why not fork**:
  - fanyi and sermo are built around redrawing the *terminal* transcript. Their core (`ui.render` on `AssistantMessage`) is the part we don't need.
  - aside and btw-chat are about 260–340 lines of terminal pane. We'd keep only their prompt shape, which he-sidecar already has (`HISTORY_TURNS`, a "you have no tools" fork prompt).
  - claudecodeui is a whole AGPL client that replaces the terminal.
- **Why not contribute**: "a browser RTL window with Hebrew Q&A" is outside every project's stated scope. sermo and kakha13 have no license. fanyi's maintainer is active (v0.13.0), but it is terminal-first.
- **Do next, in order**:
  1. Port fanyi's Swift helper, build-on-first-use and markdown splitter as the default `apple` auto-translate engine, adding a placeholder validator. This makes the plugin keyless for the mirror.
  2. Handle `nothing-to-fork` with a Haiku fallback, and note the 2M per-plugin model budget (§3.2).
  3. Feed the mirror from `session.append` per block, and cache translations (§3.4).
  4. Optionally: the Hebrew AskUserQuestion view (§3.5) and the tools-enabled investigate fork (§3.3).
  5. Spike `turn.step` streaming (§3.6) only if waiting for whole blocks feels slow.

**Top uncertainties.**
1. aside's fork facts were measured on 2.1.270. Re-check `skipTranscript`, the cache-read cost and the 2M budget on 2.1.332, using `usage.cache_read_input_tokens` in the footer.
2. Apple translation quality on real turns (carried over from translation-research.md).
3. Whether claudecodeui's fork path works on a session that is running in a plain terminal. That matters only if you ever consider it as an alternative UI.
