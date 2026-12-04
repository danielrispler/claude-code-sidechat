# Outside reviews

Three Gemini reviews through `agy`, each one round, read-only. Run from the repository's root; each takes up to 15 minutes, so run it as a background task. The reviewer reads `HEAD`, so commit what it should see. Check every finding against the code, fix the valid ones, and don't rerun on the fixes.

## Spec critic

Order: grill, draft spec, critic, fixes, veto summary, publish, `$to-tickets`. A docs-only or research spec skips the critic.

- `node scripts/delegate.mjs pick critic --spec <draft>`
- First line names `agy`: its findings follow. It names `claude` (Gemini short of quota or gave nothing): spawn a fresh subagent, never a fork, at the model and effort it names, with the printed prompt.
- **Veto summary.** Give the user at most eight lines: the consequential decisions made without them (hard to undo, visible to them, or spending quota) and every rejected finding. Publish only once they pass it.

## Breakdown critic

After drafting the tickets and before the user sees them: write one file holding the spec, the breakdown (each ticket with its route and blockers) and the `ticket-routing` skill's text, then `node scripts/delegate.mjs pick critic --breakdown <file>`. Fallback as above. Show the user the fixed breakdown with one line per finding, fixed or rejected and why.

## Final diff

Automatic, without asking: once `/implement`'s or `/implement-spec`'s `/code-review` fixes are committed and checks pass, before `gh pr create`, run `node scripts/outside-review.mjs --out <scratchpad>` as a background task.

The script decides whether Gemini reads the diff (`decide` in the script, tested in `test/outside-review.test.mjs`). It reviews only when a code hunk outside the tests adds or removes a line that:
- spawns or kills processes, or the hunk is in `server/platform.mjs` (process lifecycle)
- touches the server's request checks or API keys (auth and keys)
- spends Claude quota: the mod's `$.model` calls, the Claude engines, the budget, auto-mirror

or, with none of those, when the branch's issue is a spec: it has sub-issues, its `Route:` line names a risk area, or the branch is a spec's integration branch (`issue-<feature>`). Anything else prints `skipped: no risk match`. `--force` reviews any diff, but never under the quota floor.

The PR body gets an "Outside review" section: the model, the `cost:` line, and each finding marked fixed or rejected with its reason. On `skipped` or `review unavailable` the section is that one line and the PR goes ahead; when the line is about the Gemini quota, also post it as a comment on the PR.
