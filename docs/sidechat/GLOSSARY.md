# sidechat glossary

**Main session**: the Claude Code session the developer is working in. sidechat only reads it and never adds to its context.

**Mirror**: the window's running view of the main session, rendered in the target language and style.

**Ask**: a side question about the main session, answered in the target language. Neither the question nor its answer enters the main session.

**Investigate**: an Ask whose answer may read the repository's files, without changing anything. It belongs to the Ask thread like any other Ask.

**Target language**: the language the developer reads in. English is a valid target.

**Style**: how text is rendered: *as written* (faithful) or *explain simply* (plain, simplified explanation).

**Engine**: what produces translations or answers, such as on-device translation, a Claude model, an API the developer provides, or a CLI the developer already uses.

**Fast / Smart**: the two mirror modes. Fast is on-device translation; Smart is an LLM engine.

**Space**: one local repository copy including its linked worktrees, or one non-Git starting folder.

**Session tab**: one main session's Mirror and Ask thread, shown in its space.
