# GitHub description and topics

Proposal only. Nothing here has been applied. Apply it yourself with `gh repo edit` or Settings, after the READMEs are merged.

## Description (English, then Chinese)

```
Live translator and side window for Claude Code: read each turn in your language and ask follow-ups off the main context. Works in any language, including right-to-left ones. | Claude Code 实时翻译侧边窗口：用你的语言阅读每一轮对话，追问不进入主会话的上下文。支持任意语言，包括从右到左的文字。
```

GitHub's limit is 350 characters; this text is 241.
Search matches name, description and topics by default, so the Chinese phrase makes the repo findable by Chinese queries (research: `docs/sidechat/research/global-reach-research.md`, section 3).

## Topics (18 of 20, ASCII only)

Existing six: `claude-code`, `claude-code-plugin`, `multilingual`, `rtl`, `sidecar`, `translator`.

Added: `chinese`, `spanish`, `zh-cn`, `i18n`, `translation`, `localization`, `claude-code-mod`, `side-window`, `portuguese`, `japanese`, `korean`, `arabic`.

GitHub topic rules: lowercase letters, digits and hyphens; 50 characters or less; at most 20. Source: https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics

One command, when you decide to apply it:

```
gh repo edit danielrispler/claude-code-sidechat \
  --description "<the description above>" \
  --add-topic chinese --add-topic spanish --add-topic zh-cn --add-topic i18n \
  --add-topic translation --add-topic localization --add-topic claude-code-mod \
  --add-topic side-window --add-topic portuguese --add-topic japanese \
  --add-topic korean --add-topic arabic
```
