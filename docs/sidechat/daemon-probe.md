# Shared daemon probe: real terminals

This guide checks the shared daemon from [#48](https://github.com/danielrispler/claude-code-sidechat/issues/48) under real Claude Code teardown, on macOS, Linux and Windows ([#49](https://github.com/danielrispler/claude-code-sidechat/issues/49)). CI can't do this, because the automated suite uses fake parents rather than Claude Code.

With `SIDECHAT_DAEMON_PROBE=1`, a bare `/sidechat` attaches the terminal to the shared daemon through the production bridge without opening the window. It prints which daemon it reached and the session id and cwd the mod reads. It makes no model call, so use disposable sessions and never type a prompt: slash commands and `!` shell lines only. A platform fails the gate on any unexpected result. Fix the launcher (`startDetached` in `server/platform.mjs`) and repeat the whole run on that OS.

## Setup

1. Record `claude --version`, `node --version` and the OS version.
2. Make two empty folders, `probe-a` and `probe-b`.
3. In each of two separate terminal windows, start Claude Code from one of the folders:
   - macOS and Linux: `SIDECHAT_DAEMON_PROBE=1 claude --plugin-dir <this checkout>`
   - Windows (PowerShell): `$env:SIDECHAT_DAEMON_PROBE='1'; claude --plugin-dir <this checkout>`

The daemon's private folder holds its socket, startup lock, credential and `daemon.log`:

| OS | Folder | Endpoint |
| --- | --- | --- |
| macOS | `$TMPDIR/sidechat-$(id -u)` | `daemon.sock` in the folder |
| Linux | `$XDG_RUNTIME_DIR/sidechat`, else `/tmp/sidechat-$(id -u)` | `daemon.sock` in the folder |
| Windows | `%LOCALAPPDATA%\sidechat\run` | named pipe `\\.\pipe\sidechat-<hash>` |

To list the processes:

- macOS and Linux: `ps -axo pid,ppid,pgid,sess,command | grep '[s]erver/\(bridge\|daemon\)'` (on Linux, `ps -eo` instead of `ps -axo`)
- Windows: `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select ProcessId,ParentProcessId,CommandLine`
- Windows pipe: `Get-ChildItem \\.\pipe\ | Where-Object Name -like 'sidechat-*'`

## 1. Startup

1. In terminal A, run `/sidechat`. Expect `started daemon <P> (generation <G>)`.
2. In terminal B, run `/sidechat`. Expect `joined daemon <P>` with the same generation.
3. List the processes and record the result. There should be one bridge per terminal, each a child of its Claude Code process, and a single `daemon.mjs`. Its parent should be init or launchd, or gone on Windows, and on POSIX its session should differ from both terminals'. The bridge starts the daemon through `server/detach.mjs`, which exits at once; if one still shows, record it.

## 2. Fallback: stale and failed startup

1. Kill the daemon hard: `kill -9 <P>`, or on Windows `Stop-Process -Id <P> -Force`.
2. On POSIX, `daemon.sock` stays behind. On Windows, the pipe disappears.
3. In terminal A, run `/sidechat`. Expect `- the daemon went away`, then a new bridge reporting `started daemon <Q>` with a new generation. In terminal B, `/sidechat` should report `joined daemon <Q>`.
4. Check that `daemon.log` shows `removed a stale endpoint` (POSIX), then `elected`.
5. Optional failed start: on POSIX, `chmod 755` the private folder, and `/sidechat` should name the folder and say how to fix it. Restore the folder with `chmod 700`.

## 3. First exit

1. Exit terminal A, the one that started the current daemon. Try each variant on its own run: `/exit`, closing the terminal window, and on Windows closing the console window, which terminates the whole process tree. `/exit` also kills its own process tree by parent (seen on macOS in the first #49 run), which is why the daemon must not descend from the terminal that started it.
2. List the processes. Expect A's bridge gone and the daemon still running. For `/exit` and for closing the window, `daemon.log` should show `ended (terminal ended), 1 left` within a second or two, never `lease reconnecting` followed by `ended (expired)`.
3. In terminal B, run `/sidechat`. Expect the same daemon and generation, and no `the daemon went away`.

## 4. Final cleanup

1. Exit terminal B.
2. Within about 5 seconds, no `bridge.mjs` or `daemon.mjs` process should remain. `daemon.sock` should be gone (POSIX), or the pipe should be gone (Windows).
3. Check that `daemon.log` ends with `shutting down: the last attachment ended`.

## 5. Session id and cwd on clear and resume

1. In a fresh probe terminal, run `/sidechat` and note `now: session <S1>, cwd <C1>`.
2. Run `/clear`, then `/sidechat`. Record:
   - the `session.end clear: ending <S1>; read <X>, cwd <Y>` line, which shows whether the mod reads the old or the new id while the session ends
   - the `after session.end clear; read <X>, cwd <Y>` line, which shows whether the id read once the engine's end step is done is already the new one. The mod sends that read to the daemon (`POST /session`); if it is still the old id, the tab waits for the next turn or `/sidechat` before it dispatches anything
   - `now: session <S2>, cwd <C2>`
   - that the daemon and generation are unchanged, because the bridge outlives a clear
3. For resume, first give a disposable session a transcript without a provider call by entering a `!echo probe` shell line. Then run `/resume` and pick it. Run `/sidechat` and record the `session.end resume` line and the new `now:` line, including any cwd change. If your version writes no transcript for a shell-only session, record that and skip this step.

## What to record per OS

Record the versions, plus the process list and outcome for each step: startup, fallback, each first-exit variant and final cleanup. For clear and resume, record the session ids and cwds the mod read at `session.end` and on the next `/sidechat`.
