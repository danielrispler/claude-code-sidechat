# Send is the only way Sidechat writes to the main session

Sidechat began as read-only: it never added to the main session's context, which is why Mirror, Ask and Investigate are "zero-pollution". Developers who don't work in English also want to drive the session from the window while keeping the session's record (transcripts, commits, PR text) in English. So we allow exactly one write: a Send, which the developer writes in the target language, reviews as an English draft, and approves explicitly. Nothing else in Sidechat writes to the main session, and nothing is ever sent without that approval. Mirror, Ask and Investigate keep the zero-pollution guarantee.

## Considered options

- **Stay read-only, and tell developers to type in their own language in the terminal and add "respond in English" to `CLAUDE.md`.** Rejected: the developer's own prompts stay in their language in the session's record, and the session's language is left to the model to follow.
- **Fill the terminal's input box and let the developer press Enter there.** Rejected: the review already happens in the window, so going back to the terminal only adds a step.
- **Send the prompt labelled as coming from the plugin.** Rejected: the model may give a plugin message less weight, or treat it as possible injected text. A Send reaches the model as the developer's own words, and the transcript still records that Sidechat sent it.
