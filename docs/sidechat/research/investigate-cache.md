# Investigate cache and permissions

[Issue 16](https://github.com/danielrispler/claude-code-sidechat/issues/16) tested Claude Code 2.1.332 on macOS with an Anthropic API key and `claude-opus-5-5`. Use the explicit `--tools Read,Grep,Glob` variant for Investigate. Show the cost estimate and ask for confirmation before each run.

## Cache comparison

A fresh Git repository contained three synthetic text files. A fourth marker was outside the repository. The seed was an ordinary persisted print-mode turn with `--strict-mcp-config --permission-mode dontAsk` and the default tool set. Both forks resumed that same saved turn, in the same directory, with the same prompt on stdin asking for READY without tools. Each completed in one model response.

| Run, in execution order | Cache read tokens | Cache creation tokens |
| --- | ---: | ---: |
| Seed | 11,962 | 5,614 |
| Fork with explicit read tools | 0 | 15,892 |
| Fork without `--tools` | 14,137 | 1,893 |

These are reported counts from one sequential comparison. Their source prefixes are unobservable. Later calls against warmed prompts are unsuitable for estimating reuse from the main session.

## Permission and persistence checks

The selected command receives the prompt on stdin from the session working directory.

```sh
claude -p --resume "$session" --fork-session --no-session-persistence \
  --restricted --tools Read,Grep,Glob --permission-mode dontAsk \
  --strict-mcp-config --output-format stream-json --verbose
```

- The init event listed only Read, Grep and Glob. Each returned the expected in-repo result. Each returned a restricted-directory error on the adjacent fixture file or its directory.
- The comparison variant omitted only `--tools`. Its actual tool results recorded denials for Edit, Write and WebSearch. Agent ran, read the fixtures and returned a result. It also created a session-scoped `subagents/agent-*.meta.json` despite `--no-session-persistence`. This disqualifies the variant.
- Before and after each fork, the probe compared names, hashes and modification times of files under the isolated Claude config's `projects/` directory. Each allowlisted run left the seed transcript intact and added no session file there. These snapshots measure surviving writes.
- The seed fired three SessionStart hooks from synthetic user, project and local settings. The hook markers retained their original modification times across the forks. Remote managed settings were empty and no standard local managed configuration was found. Managed settings and hooks can still apply on other installations.
- Omitting `--verbose` exited 1 before inference. The CLI reported that print mode with stream-json requires it.

## Budget

The API-backed subprocess reported model usage and API cost. Its result exposed no per-mod balance, limit, reset window or cache-token accounting. The subscription seed hit its weekly limit before inference. Whether Investigate shares the mod budget remains unverified. For issue 14, exclude subprocess usage from the mod counter and label the warning as an estimate for the Sidechat server lifetime. The historical 2,000,000-token figure comes from [the earlier mod research](landscape-research.md), on CLI 2.1.270.
