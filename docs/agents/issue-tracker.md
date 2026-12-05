# Issue tracker: GitHub

Tickets for this repo live as GitHub issues; use the `gh` CLI for all operations. The [Sidechat v1 spec](https://github.com/danielrispler/claude-code-sidechat/issues/36) is a GitHub parent issue. Its implementation tickets are native sub-issues. Keep the glossary and ADRs in the repository.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body-file <file> --label <feature> --label <status>`.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,assignees,comments`.
- **List issues**: `gh issue list --state open --label <feature> --json number,title,labels,assignees`.
- **Comment**: `gh issue comment <number> --body "..."`.
- **Labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`.
- **Close**: `gh issue close <number> --comment "..."`.

Infer the repo from `git remote -v`; `gh` does this inside a clone. GitHub shares one number space across issues and PRs, so a bare `#42` may be either.

## Tickets

- **Body**: `## What to build`, a link to the spec, `## Acceptance criteria` as checkboxes, and `## Route` holding the `- **Route:**` line ([repo routing](./ticket-routing.md)).
- **Labels**: the feature's name (`sidechat` for v1; v1.1 tickets also carry `v1.1`), plus one status label from [triage-labels.md](./triage-labels.md): `ready-for-agent`, or `ready-for-human` for a ticket only the user can do.
- **Blocking**: GitHub's native issue dependencies: `gh api --method POST repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where the database id comes from `gh api repos/<owner>/<repo>/issues/<blocker> --jq .id` (not the `#number`). Create tickets in dependency order so blockers exist first.

## Publish

Run the breakdown critic ([reviews.md](./reviews.md)) before the user sees a breakdown. Publish the spec as a parent issue. Attach the approved tickets as native sub-issues and record their blocking dependencies. Replacing an existing ticket set needs the user's approval of the new breakdown first.

## Read, frontier and claim

- **Read**: `gh issue view`; the user passes the number.
- **Frontier**: open issues with the feature label and `ready-for-agent`, no assignee, and no open blocker (`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` is `0`). Lowest number wins.
- **Claim**: `gh issue edit <n> --add-assignee @me` before any work.

## Implementing one ticket

`/implement <n>` claims the ticket, works on a branch `issue-<n>-<slug>` cut from `origin/main`, runs `/code-review` and the checks, commits, then always finishes with a PR: the outside review ([reviews.md](./reviews.md)), push, and `gh pr create` against `main`, its body written with `$pr`. Don't stop at a local commit or ask before opening the PR. Merge only when the user asks, by [ship.md](./ship.md).

## Implementing a spec

`/implement-spec` takes the parent issue number or URL. Read the spec from the issue body and use its native sub-issues as the task list. Where the installed skill differs, follow this section.

- **Integration branch.** Name it `issue-<feature>`, cut from `main`, and push it when created. Merge `origin/main` into it at the start of each pass.
- **Routing.** Spawn every implementer by its ticket's route, by `ticket-routing`. A `ready-for-human` ticket goes to the user; its dependents wait until the user says it is done and it is closed.
- **Before spawning.** Spawn a ticket's implementer only once its blockers are merged into the integration branch, as the branch's `git log` shows. First refresh the ticket against the branch: paths it names that moved or were renamed.
- **Worktrees.** Each implementer works in its own worktree on its own branch, cut from the integration branch's tip, and builds there; it never shares build or cache output with another worktree.
- **Brief.** Every implementer and fix brief points at the issue and the spec, and includes: "Run each new test red, an assertion failure, not an import failure, before writing its fix."
- **Checks.** A ticket is green when `npm test` (after `npm install` in the worktree), `claude plugin test .` and the checks its acceptance criteria name all pass in its worktree.
- **Merges.** Merge tickets into the integration branch one at a time, re-running the checks on the merged result.
- **Unmet criteria.** A criterion that stays unmet moves to a new follow-up issue, linked from the original, before the original is closed.
- **Blocked commands.** An implementer that hits a command auto mode blocks reports the command and stops; pass it to the user, and resume the implementer once they have run or allowed it.
- **Resolve.** Once the ticket is merged into the integration branch, tick its criteria in the issue body, then close it with a comment holding the resolution, the merge commit and the `Route outcome:` line.
- **Final review.** Once every ticket is closed, run `/code-review` on the integration branch; the implementer that fixes its findings runs on the `strong` tier.
- **Finish with a PR.** Run the outside review ([reviews.md](./reviews.md)), then push the branch and open a PR against `main`, its body written with `$pr`. Merge only when the user asks, by [ship.md](./ship.md).
