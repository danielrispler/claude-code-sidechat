# Anthropic directory submission

Submit yourself at https://claude.ai/directory/manage (needs a paid claude.ai plan and your GitHub account connected to claude.ai). Walkthrough: https://claude.com/docs/plugins/submit.md and https://code.claude.com/docs/en/plugins/publish.md (section "Submit to Anthropic's directory"). Earliest date: after the READMEs and metadata are merged and the repository is in its final state; no waiting period.

## What the portal asks

Read from https://claude.com/docs/plugins/submit.md. The steps and fields:

1. **What would you like to submit?** Choose **Plugin bundle**.
2. **Source:** Repository `danielrispler/claude-code-sidechat`. Plugin path: leave empty (`.claude-plugin/plugin.json` is at the root). Branch or tag: leave empty to follow `main`. Press **Validate** and fix anything marked Blocks.
3. **Listing details:** read-only. Name, description and the README come from `plugin.json` and `README.md`. The README is the listing's description, so its first paragraph is the pitch.
4. **Data handling:** four questions. Answers below.
5. **Compliance:** confirm the contact email; tick all four acknowledgements.
6. **Review and submit:** choose **GitHub push webhook** (default) or **Scheduled check only**; then **Submit for review**.

## Text for the Data handling step

Paste these, adjusting if the code has changed.

- **Does the plugin read or store personal data?** It reads the text of the user's own Claude Code session turns, only to translate them and answer the user's questions. It keeps each session's Mirror and Ask thread in memory in a local daemon and does not write session text to disk. On disk it saves only the user's window settings and engine profiles (`settings.json`) and their API keys (`keys.json`), both mode 0600 on POSIX, plus event logs.
- **Does it send data to services other than declared connectors?** Only to the engines the user selects: Claude (through the user's own Claude Code login), an OpenAI-compatible API the user configures with their own key, or a CLI the user already uses. Apple on-device translation (Fast, macOS) sends nothing off the Mac. An engine the user has not selected receives nothing. The browser window loads no remote content and the server listens on `127.0.0.1` only.
- **How long is data kept?** Session text is held in memory until every session has ended and the daemon exits. Settings and keys stay until the user deletes them.
- **Is it intended for people under 18?** No. It is a developer tool.

Everything above is described in the README section "What Sidechat runs, sends and stores" (README.md in the repository root). Point reviewers there: it lists what runs (the mod, a bridge process per terminal, one loopback daemon, the macOS helper), what is sent and to whom (table), and what is saved and where.

## Note to reviewers (for any free-text or contact field)

> Sidechat is a Claude Code mod: a hooks module plus a local Node server that serves a browser side window on 127.0.0.1. Everything it runs, sends and stores is described in the README section "What Sidechat runs, sends and stores", including each engine that can receive session text and the files it writes. It needs no credentials of its own; API keys for optional OpenAI-compatible engines are entered by the user and stored locally with mode 0600.
>
> We expect a manual-review hold: the repository has `package.json` beside `package-lock.json` at the plugin root ("Dependencies install from a lockfile") and the hooks and server run Node modules rather than plain shell scripts ("Scripts the validator couldn't follow"). Both are always held for a reviewer per https://claude.com/docs/plugins/pre-submission-checklist.md. We have not run the portal validator; this is our reading of the rules.

## What to expect

- A hold is not a rejection: "an Anthropic reviewer reads the held version before it can go live".
- A first submission that fails the security scan is rejected, so keep the README's disclosure section accurate. Do not weaken it.
- The Anthropic Software Directory Policy also applies (https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy). It asks for a privacy policy link and a contact; it also says software must not persistently store conversation content. Sidechat holds session text in memory only; confirm that is still true before ticking the acknowledgements. Whether a privacy policy link is needed beyond the README section is not settled by the pages I read: check the portal's Compliance step.
- `plugin.json` `author.name` and `displayName` must use one writing system: leave them in Latin letters.
