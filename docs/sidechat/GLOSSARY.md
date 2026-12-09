# sidechat glossary

**Main session**: the Claude Code session the developer is working in. sidechat reads it and adds to its context only when the developer explicitly sends a prompt; Mirror, Ask and Investigate never add to it.

**Mirror**: the window's running view of the main session, rendered in the target language and style.

**Earlier turn**: a Mirror turn from before Sidechat showed the session live, including turns from before Sidechat joined it. Like any Mirror turn it has Translate, Show Original and Copy.

**Catch-up**: with Fast and Auto-mirror on, the window's automatic translation of turns untranslated for the target language: the last 3 when the window opens or the target changes, older ones as they scroll into view. It never spends: on a paid route the server ignores it, and Smart translates Earlier turns only on a click.

**Ask**: a side question about the main session, answered in the target language. Neither the question nor its answer enters the main session.

**Send**: a prompt the developer writes in the target language for the main session. Sidechat translates it to English and shows the English draft to review and edit. It reaches the main session, as the developer's own words, only when the developer approves it. Mirror shows the developer's original wording for that turn, marked when the English was edited before sending. A Send is not part of the Ask thread.

**Queued / Sending / Accepted / Failed / Cancelled**: the states of an approved Send. Queued: waiting for the main session to finish its current turn; Cancel withdraws it. Sending: dispatched and awaiting the session; it can no longer be cancelled. Accepted: the main session has taken it as a turn. Failed: it did not reach the main session, with its failure reason; it is sent again only when the developer asks. Cancelled: withdrawn while Queued; its card goes and it never reaches the session.

**Resend / Discard**: the actions on a Failed Send. Resend queues the same approved English again as a new Send. Discard removes its card.

**Failure reason**: why a Send Failed, shown on its card. *Dropped*: Esc in the terminal dropped it. *Timed out*: the session had not taken it in time; it may still run, and then becomes Accepted, so the next Send waits for it. *Session ended*: a /clear, a resume or the terminal's exit came first. *Session changed*: it named a session that had already ended. *Error*: submitting it to the session failed with an error.

**Investigate**: an Ask whose answer may read the repository's files, without changing anything. It belongs to the Ask thread like any other Ask.

**Target language**: the language the developer reads in. English is a valid target. It also sets the window's own language, through its window pack.

**Window pack**: the window's labels, settings, notices and errors in one language, picked by the target language. Sidechat ships packs for the 11 languages of the translated READMEs; any other target keeps an English window. A key a pack lacks shows in English, and an RTL pack lays the window out right to left. Code, paths, model IDs and engine names stay as written.

**Style**: how text is rendered: *as written* (faithful) or *explain simply* (plain, simplified explanation).

**Engine**: what produces translations or answers, such as on-device translation, a Claude model, an API the developer provides, or a CLI the developer already uses.

**Fast / Smart**: the two mirror modes. Fast is on-device translation; Smart is an LLM engine.

**Retranslate with**: Retry's menu on a translated or failed message: it translates that one message with another engine that can mirror. Settings stay unchanged.

**Protected text**: code blocks, inline code, file paths, identifiers, URLs and link targets. Every engine leaves it exactly as written, so it can be copied as-is. A translation that changes protected text is not shown; the block stays in English with a retry action. In *explain simply*, only code blocks are held to this, since a simplified rewrite may leave out a path or identifier.

**Kept term**: a technical noun Fast leaves in English, the way developers say it (*hook*, *endpoint*, *pull request*), instead of translating it literally.

**Space**: one local repository copy including its linked worktrees, or one non-Git starting folder.

**Session tab**: one main session's Mirror and Ask thread, shown in its space.

**Daemon**: the one background Sidechat process per OS user. It serves the window and holds every session tab, and exits once the last attachment ends.

**Bridge**: the small process each opted-in terminal starts. It attaches to the daemon, starting one if none answers, and relays that terminal's commands.

**Attachment**: one terminal's place in the daemon, held through its bridge: its credential, its lease and its session tab. It outlives changes of branch, folder and Claude session ID.

**Reconnecting / Ended**: a session tab that is not live. Reconnecting: its bridge lost the daemon and has a short grace to come back; automatic work pauses. Ended: its terminal exited or the grace ran out; its timeline stays readable until dismissed.
