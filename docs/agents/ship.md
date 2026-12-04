# Ship

Read by `/ship-it`.

- **Checks:** the PR's CI (`.github/workflows/ci.yml`).
- **Merge method:** squash, keeping the remote branch until cleanup.
- **Stacked PRs and worktrees:** retarget first; rebase only a branch no worktree holds.
- **After the merge:** close any issue the PR resolves that is still open, delete the merged branch and its worktree, and `git pull --ff-only` on `main`.
