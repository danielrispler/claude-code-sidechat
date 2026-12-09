# sidechat glossary

**Main session**: the Claude Code session the developer is working in. sidechat reads it and adds to its context only when the developer explicitly sends a prompt; Mirror, Ask and Investigate never add to it.

**Mirror**: the window's running view of the main session, rendered in the target language and style.

**Ask**: a side question about the main session, answered in the target language. Neither the question nor its answer enters the main session.

**Send**: a prompt the developer writes in the target language for the main session. Sidechat translates it to English and shows the English draft to review and edit. It reaches the main session, as the developer's own words, only when the developer approves it. Mirror shows the developer's original wording for that turn, marked when the English was edited before sending. A Send is not part of the Ask thread.

**Queued / Accepted / Failed**: the states of an approved Send. Queued: waiting for the main session to finish its current turn. Accepted: the main session has taken it as a turn. Failed: it did not reach the main session; it is sent again only when the developer asks.

**Investigate**: an Ask whose answer may read the repository's files, without changing anything. It belongs to the Ask thread like any other Ask.

**Target language**: the language the developer reads in. English is a valid target.

**Style**: how text is rendered: *as written* (faithful) or *explain simply* (plain, simplified explanation).

**Engine**: what produces translations or answers, such as on-device translation, a Claude model, an API the developer provides, or a CLI the developer already uses.

**Fast / Smart**: the two mirror modes. Fast is on-device translation; Smart is an LLM engine.

**Protected text**: code blocks, inline code, file paths, identifiers, URLs and link targets. Every engine leaves it exactly as written, so it can be copied as-is. A translation that changes protected text is not shown; the block stays in English with a retry action. In *explain simply*, only code blocks are held to this, since a simplified rewrite may leave out a path or identifier.

**Space**: one local repository copy including its linked worktrees, or one non-Git starting folder.

**Session tab**: one main session's Mirror and Ask thread, shown in its space.

**Daemon**: the one background Sidechat process per OS user. It serves the window and holds every session tab, and exits once the last attachment ends.

**Bridge**: the small process each opted-in terminal starts. It attaches to the daemon, starting one if none answers, and relays that terminal's commands.

**Attachment**: one terminal's place in the daemon, held through its bridge: its credential, its lease and its session tab. It outlives changes of branch, folder and Claude session ID.

**Reconnecting / Ended**: a session tab that is not live. Reconnecting: its bridge lost the daemon and has a short grace to come back; automatic work pauses. Ended: its terminal exited or the grace ran out; its timeline stays readable until dismissed.
