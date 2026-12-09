# PROTOTYPE: Send — how `$.prompt.submit` really behaves

Throwaway runtime probe for the Sidechat "Send" feature. Not for merge.

- Claude Code **2.1.332**, model Haiku 5.5, macOS, 2026-12-09.
- Probe mod: `PROTOTYPE-send-poc/` (its own plugin, `send-poc`, so it does not clash with the installed `sidechat`), loaded with `claude --plugin-dir`. It registers `/poc <action>` (`immediate: true`, so it runs mid-turn) and logs every return value plus `prompt.submit`, `session.append`, `turn.start`, `turn.complete`, `session.end` to `PROTOTYPE-send-poc.log`. Attachment rows' text is omitted from the log.
- Interactive runs were driven through tmux; headless with `claude -p ... --output-format stream-json`.
- Transcripts: `~/.claude/projects/-private-tmp-...-send-poc-cwd/0bdc3df2-....jsonl` (interactive), `8d911ac6-....jsonl` (headless).

## Answers

### 1. `submit({ text, asUser: true })` while idle — VERIFIED
- A turn runs right away. The call resolves to `{"text":"<text>","origin":{"kind":"plugin","name":"send-poc","asUser":true}}` (log `SUBMIT#1 resolved`, 10:02:27.305).
- The model sees the bare text. Asked to quote it, it answered with the text exactly, with no frame.
- The UI shows `› Prompt from the send-poc plugin` above the prompt.
- Transcript row (uuid `61d188a3-...`): `"type":"user"`, `"content":"<text>"`, `"origin":{"kind":"plugin","name":"send-poc","asUser":true}`, `"promptSource":"system"`, `"turnOrigin":"system"`, `"queuePriority":"later"`, and `promptId`, `sentAtMs`.
- Without `asUser`, content becomes `The send-poc plugin sent a message:\n<text>\n\nThis is how Claude Code surfaces a prompt a plugin submits between turns — it starts this turn in the user's place. Address the message above.` The row also gets `"promptRewritten":true` and `"pluginPrompt":{"name","text"}`.

### 2. `submit` while a turn runs — VERIFIED
- It is queued, not rejected. The UI shows it queued under the running turn.
- **The promise stays pending until the prompt enters.** DELTA was called at 10:04:05.124 and resolved at 10:04:17.676, the same millisecond as the next `turn.start`. It does not resolve when queued.
- Two queued submits (GAMMA1, GAMMA2) keep their order but are **batched into one turn**: two `session.append door:prompt` rows, then one `turn.start` whose `text` is only the last prompt, then both promises resolve and one reply answers both ("GAMMA1\n\nGAMMA2").
- Headless (`-p`): a submit made mid-turn runs as a second turn, and the stream emits a second `result` before exit.

### 3. Cancellation — VERIFIED: no API
- The types have no cancel, abort, withdraw or dequeue for a plugin prompt. `PromptSubmitArgs` holds only `text`, `attachments` and `asUser`, with no signal or id.
- `$.turn.abort` on the running turn does not drop the queued prompt: EPSILON still ran.
- The mod cannot drop its own prompt from its own `prompt.submit` hook. Debug log: `prompt.submit skipped: re-entry (the plugin's own code raised it; origin send-poc)`.
- **Esc in the terminal drops it.** The call resolved `{"drop":"the prompt was removed from the queue before it ran"}` (ZETA). The text is not put back in the composer.
- So the feature cannot offer Cancel once a prompt is submitted. Any cancel has to happen before the mod calls `submit`, for example by holding the send in the daemon until the session is idle.

### 4. Correlation — VERIFIED
- The return value has no id, uuid or turnId, and there is no field for attaching metadata.
- Reliable key: a `session.append` hook that matches `door:"prompt"` and `origin:{kind:"plugin", name:<own>}`. It fires about 4 ms *before* `submit` resolves and carries the row `uuid`. That is the same uuid as in the transcript JSONL and `$.session.messages()`.
- Match by FIFO order plus exact text. Order held across batched submits.
- Do not use `turn.start.text` to correlate: in a batch it names only the last prompt.

### 5. Accepted signal — VERIFIED
- Either the `submit` promise resolving with `{text, origin}`, or that `session.append` row, which comes slightly earlier and has the uuid. Both mean the prompt entered and its turn started.
- `{drop}` means Failed.
- "Queued" is everything between the call and the resolve. There is no separate "queued" acknowledgement.

### 6. Failure modes
- **Dialog open (`/model` picker)** — VERIFIED: the submit stays queued and pending. It ran about 13 s later, once the dialog closed. Cancelling the dialog with Esc did not drop it.
- **Permission prompt** — UNVERIFIED. It was not tested, because the brief forbids tool-running prompts and the session runs in auto mode. It probably behaves like the dialog case.
- **Headless `-p`** — VERIFIED: a submit made mid-turn works (see 2). Calling `submit` *inside* a `prompt.submit` hook rejects with `HooksError: ... called from a prompt.submit hook, it would wait on the turn this hook is holding; ... submit from a later event (turn.complete)`.
- **Just before or at session end** — VERIFIED: KAPPA (submitted about 50 ms before `/exit`) and IOTA (awaited inside `session.end`) **never settled**. They had no resolve or reject and nothing in the transcript. Awaiting it in `session.end` also held the exit until `session.end (prompt_input_exit): cut at the SessionEnd bound`.
- So the mod needs its own timeout, and must mark sends still pending at `session.end` as Failed. Never await `submit` in `session.end`.
- A draft in the composer does not block a submit (THETA ran, and the draft was kept).

### 7. `fill` — VERIFIED
- Interactive and idle: `{"isFilled":true,"text":"","cursor":0}`. `text` is `''` because the module never calls `$.prompt.read`, as documented.
- Under a dialog: `{"isFilled":false,"refusal":"dialog"}`.
- Headless: `{"isFilled":false,"refusal":"no_composer"}`.

## Where the types mislead or are silent
- `PromptSubmitResult` says "`next(e)` resolves once the prompt entered ... or it was queued behind the running one". For the caller's `$.prompt.submit`, it resolved only when the prompt **entered**: about 12 s pending while queued.
- The types do not mention that queued prompts are batched into one turn.
- The types do not say that the user's Esc drops queued plugin prompts with `{drop}`.
- The types do not say that a submit pending at session end never settles.
- The types do not say that the submitting plugin's own `prompt.submit` hook never hears its own submit (re-entry skip).
