# Ticket routing

Use the installed `ticket-routing` skill for tier and effort decisions. Keep the skill's default risk areas.

Load the `ticket-routing` skill and make its worker choice before launching any implementer. The table below only maps tiers to models; it does not replace that choice.

| Tier | Claude Code | Codex | Antigravity (`agy`) |
| --- | --- | --- | --- |
| strong | `opus` | `astra` | `neon` |
| medium | `sonnet` | `sol` | `carbon` |
| cheap | `haiku` | `luna` | `hydrogen` |

On Antigravity, substitute `medium` or `high` from the route to select the model ID. For a ticket worked in the current session, use `/model` to select that ID.

For delegated implementation, run `agy -p "$brief" --model <model-id> --output-format json` from the assigned ticket worktree. Save the returned `conversation_id` and check stderr for permission denials. Resume the same worker after a first failed check or once a blocked command is resolved, using `--conversation <id>` and the same model ID. Start a fresh conversation when escalating tiers. Verify the worker's commit and the required checks before marking the ticket complete.
