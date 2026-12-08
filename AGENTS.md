# Repository guidance

sidechat is a Claude Code plugin: a mod (`hooks/`) plus a local node server (`server/`) that serves a browser side window.

- Make code changes in a dedicated linked worktree. Use the worktree and branch assigned by the implementation workflow. For standalone changes, create a worktree beside this checkout on a new branch from the default branch.
- Before designing, implementing or reviewing Sidechat, read [domain.md](docs/agents/domain.md) for the spec, glossary and ADRs.
- For GitHub tickets, read [issue-tracker.md](docs/agents/issue-tracker.md) and use the status labels in [triage-labels.md](docs/agents/triage-labels.md). When drafting tickets or selecting implementer models, use `$ticket-routing` and the [repo mapping](docs/agents/ticket-routing.md).
- Work moves from `$grilling` to `$to-spec`, `$to-tickets`, then `/implement-spec`. Before publishing either draft or opening the PR, follow [reviews.md](docs/agents/reviews.md).
- Finish implementation with an open PR after the outside review. Follow the [issue tracker workflow](docs/agents/issue-tracker.md) for `/implement` and `/implement-spec`. The `workflow-implement` helper uses the base in [workflow.json](docs/agents/workflow.json). On an explicit ship request, follow [ship.md](docs/agents/ship.md).
- A grilling asks the user only product, UX, scope, workflow, privacy/quota and roadmap questions; settle implementation questions yourself and list them under "Made without you" in the spec.
- A change to any short-set section of the English `README.md` (what Sidechat does, install command, opening `/sidechat`, picking the language, screenshot) updates every `README.<code>.md` in the same PR. `test/readme.test.mjs` checks the install command, switcher and notice.
- Run `npm test` (after `npm install`), `claude plugin test .` and `claude plugin validate .` before opening an implementation PR.
