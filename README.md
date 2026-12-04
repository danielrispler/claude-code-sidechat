# margin

A side window for a live Claude Code session. It mirrors each turn in your own language (or in plain English) and answers follow-up questions about the session, without adding anything to the main session's context. RTL languages render right-to-left automatically.

**Status: v1 in development.** The code here is the `he-sidecar` prototype (Hebrew only, `/he-ui`), which v1 grows from. What v1 will be is in [docs/margin/SPEC.md](docs/margin/SPEC.md); the work is tracked as GitHub issues.

## Install

```
/plugin install margin --marketplace danielrispler/margin
```

The repo is private while v1 is built, so this works only for accounts with access.

## Docs

- [SPEC.md](docs/margin/SPEC.md): the v1 spec
- [GLOSSARY.md](docs/margin/GLOSSARY.md): terms
- [research/](docs/margin/research/): architecture, translation and landscape research behind the spec

## Tests

```bash
node --test test/server.test.mjs   # server: HTTP + SSE seam
claude plugin test .               # mod
claude plugin validate .
```

## License

MIT. See [LICENSE](LICENSE).
