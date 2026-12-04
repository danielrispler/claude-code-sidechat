sidechat is a Claude Code plugin: a mod (`hooks/`) plus a local node server (`server/`) that serves a browser side window.

- Before a session's first code change, create a new worktree on a new branch cut from `main` (beside this checkout, e.g. `../claude-code-sidechat-issue-9`) and work only there. Never change code in a checkout another session may be using. Sessions that only read or answer questions stay where they are.

- The spec is `docs/sidechat/SPEC.md`, beside its `GLOSSARY.md`; use the glossary's terms.
- Tickets are GitHub issues in this repo. To read, write, claim or implement them, read `docs/agents/issue-tracker.md`; status labels are in `docs/agents/triage-labels.md`. Route tickets with `$ticket-routing`.
- Work moves from `$grilling` to `$to-spec`, `$to-tickets`, then `/implement-spec`. Gemini reviews the spec, the ticket breakdown and the final diff: before publishing either draft or opening the PR, read `docs/agents/reviews.md`.
- `/implement` and `/implement-spec` always finish with an open PR against `main`, never at a local commit: outside review, push, `gh pr create`. No need to ask first.
- A grilling asks the user only product, UX, scope, workflow, privacy/quota and roadmap questions; settle implementation questions yourself and list them under "Made without you" in the spec.
- Checks: `npm ci` once, then `node --test test/server.test.mjs test/outside-review.test.mjs test/ui.test.mjs`, `claude plugin test .`, `claude plugin validate .`.
