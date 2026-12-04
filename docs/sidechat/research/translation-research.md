# Translation engine for the Hebrew sidecar auto-translate

Research note, 2026-12-04, sibling of [research.md](research.md). The machine runs macOS `27.2.1` (`sw_vers`), Swift 6.4.2, and `agy` at `/opt/homebrew/bin/agy`. External claims cite the live page fetched today. **V** means verified and **U** means unverified; each tag carries a confidence (H/M/L). Local probes used only generic English test sentences.

**The goal.** Auto-translate each English assistant turn (markdown, fenced code, inline `code`, paths, CLI commands) into Hebrew for the browser page. It should cost as little as possible: ideally no Claude quota and no paid quota. Quality should stay high and latency low.

**Bottom line.**
- **Apple's on-device Translation framework works from a plain CLI binary on this Mac, and en→he is already installed.** No key, no quota, no network, nothing leaves the machine. It took about 0.4 s per sentence when warm, and it kept placeholders, `<code>` tags, backticks and markdown intact. Its weak spot is terminology: it translates jargon literally. This should be the default.
- For quality, use an LLM told to keep English technical terms. Both `agy` with `gemini-4-hydrogen-low` and Haiku via `$.model.complete` need no setup. Hydrogen took about 6 s per call through the CLI.
- Cloud MT (DeepL, Microsoft, Google) needs an account and an API key, and its free quotas are probably too small for daily heavy use. It is not worth it as a first step.

---

## 1. Local probes (this machine)

| Probe | Result | Tag |
|---|---|---|
| `LanguageAvailability().status(from: en, to: he)` from a `swift` script | `installed` | V/H |
| `TranslationSession(installedSource:target:)` + `translate()` from a CLI, with no app bundle, entitlement or SwiftUI | Works. The first call took 1526 ms (session warm-up); the next sentence took 389 ms. | V/H |
| Batch `translations(from:)` of 5 segments (about 600 chars) from a compiled `swiftc -O` binary | 3.7–4.0 s per run, repeated over 3 runs. The segments seem to run one after another (about 0.75 s each). | V/H for the timing; serial behaviour U/M |
| Placeholder survival | `⟦C0⟧`, `[[0]]`, `<code>src/server.ts</code>`, backtick `` `parseTurn()` ``, `##` headings and `**bold**` all came back unchanged | V/H for these 5 cases; overall reliability U/M |
| Quality failures seen | "session emits a turn.complete event" → "ההפסקה משחררת אירוע" ("the break releases an event"). "fallback" → "המעבר המוחזר" (nonsense). "**Fixed** the race" came out as the imperative "תקן". It also added a blank line between list items. | V/H that these happened |
| Quality wins seen | "ה-hook `useEffect`", "בפורט 3000 ומחזיר JSON": natural, with code left untouched | V/H |
| `shortcuts list` | Empty. The CLI only *runs* existing shortcuts; a "Translate Text" shortcut would have to be built once in the GUI. The Swift binary is simpler and faster, so Shortcuts is not needed. | V/H for the empty list; GUI-only creation U/M |
| `agy --model gemini-4-{hydrogen,carbon,neon}-low -p '<translate prompt>'` | Wall time 5.7 s, 7.9 s and 8.2 s (CLI start included). All three kept `src/server.ts` and `turn.complete` and wrote "ה-pane", "ה-session", "ה-fallback": what a Hebrew dev expects. | V/H for one run each; lightest model U/M |
| `agy -p` gotcha | `-p` takes the *next* token as its prompt, so flags must come before `-p`. `--mode plan` is ignored alongside `--disable-slash-commands`. | V/H |

---

## 2. Non-LLM MT options

| Engine | Hebrew | Free quota / cost | Markup protection | Setup | Tag |
|---|---|---|---|---|---|
| **Apple Translation** (`Translation.framework`) | en→he installed locally | Free, on-device, unlimited | None built in; placeholders survived in the probe | A compiled Swift helper (about 30 lines); no key | V/H (probe) |
| **Google Cloud Translation** (NMT, v2/v3) | yes | "First 500,000 characters per month Free (applied as $10 credit every month)", then $20 per 1M ([pricing](https://cloud.google.com/translate/pricing), scraped) | `mimeType text/html` plus `<span translate="no">` or `class="notranslate"` ([troubleshooting](https://cloud.google.com/translate/troubleshooting)) | GCP project, billing account and key or service account | V/H for quota and markup; billing-account requirement U/M |
| `translate.googleapis.com` `client=gtx` (unofficial) | yes | "Free" but undocumented | none | none | Not used: undocumented, rate-limited, and probably against Google's ToS (U/M). Also unsuitable because turns may contain private code. |
| **DeepL API Free** | `HE`: `translation:true, tagHandling:true` ([supported-languages](https://developers.deepl.com/docs/getting-started/supported-languages)) | 500k chars/month (U/M: only a third-party source and the docs' file-size table show it). DeepL's Free-services terms allow training on content; whether that covers *API* Free is unclear (U/M). | `tag_handling=html`; `translate="no"` or `class="notranslate"` excludes elements ([html handling](https://developers.deepl.com/docs/xml-and-html-handling/html)) | Account and key (`api-free.deepl.com`) | V/H for Hebrew and markup |
| **Microsoft Translator F0** | yes | "2 million characters … free per month" ([pricing](https://azure.microsoft.com/en-us/pricing/details/translator/)) | `textType=html` plus `class=notranslate` ([v3 translate](https://learn.microsoft.com/en-us/azure/ai-services/translator/text-translation/reference/v3/translate)) | Azure subscription, resource and key | V/H for quota and markup; credit card needed for Azure sign-up U/M |
| **Bergamot / Firefox Translations** | `enhe` and `heen` v1.0 in Firefox Remote Settings; "tiny" model, 17 MB, **FLORES BLEU 32.0, COMET 0.8673** ([metadata.json](https://github.com/mozilla/firefox-translations-models/blob/main/models/tiny/enhe/metadata.json)) | Free, offline | HTML mode in the engine (U/M) | `@browsermt/bergamot-translator` 0.4.9 is on npm, but its WASM is built for browsers; Node wiring is U/L | V/H for the model and score |
| **Opus-MT en-he** (Marian) | yes; Tatoeba **BLEU 40.1, chrF 0.609** ([model card](https://huggingface.co/Helsinki-NLP/opus-mt-en-he)) | Free, offline, Apache-2.0 | none | `@huggingface/transformers` 4.3.2 plus a community ONNX port (no `Xenova/` port exists; several third-party ones do) | V/H for the score. Tatoeba sentences are short and casual, so the score is a poor proxy for tech prose (U/H). |
| **NLLB-200 distilled 600M** | yes (`heb_Hebr`) | Free, offline, but **CC-BY-NC-4.0** ([card](https://huggingface.co/facebook/nllb-200-distilled-600M)) | none | `Xenova/nllb-200-distilled-600M` ONNX for transformers.js, about 600M params: slow on CPU | V/H for the license and port; en→he score not fetched |
| **Argos Translate** | `en→he` package v1.5 ([index](https://github.com/argosopentech/argospm-index)) | Free, offline | none | Python and CTranslate2, so a second runtime | V/H for the package; quality U/L |

**Quality evidence gap.** No WMT or FLORES en→he scores were found for Apple, Google, DeepL or Microsoft (WMT24 had no en→he pair, U/M). Published offline scores (Bergamot COMET 0.867) come from news and Wikipedia text, not developer prose. The local probe above is the best evidence for this use case: the grammar is fine, and the failures are jargon.

**Volume check.** A heavy day of perhaps 50 turns × about 2k chars of prose (code masked out) is about 100k chars a day, or roughly 3M a month (U/M estimate). That exceeds DeepL's and Google's 500k and strains Microsoft's 2M. Only on-device engines and existing LLM quotas scale to it.

---

## 3. Masking code and RTL

**Recommended pipeline** (engine-agnostic, built once):
1. Parse the markdown with a real parser such as `marked` or `remark`; don't use regex. **Never send fenced code blocks.** Translate only the text nodes of paragraphs, list items, headings and table cells.
2. Replace inline code, URLs, file paths and `ALL_CAPS`/`camelCase` identifiers with numbered placeholders such as `⟦0⟧`, and keep a map.
3. Translate each block, using batching or concurrency.
4. Validate: every placeholder must appear exactly once. If any are missing or duplicated, show that block in English (or retry). Then restore the originals.
5. Render. Put `dir="rtl"` on the translated block, and render restored code as `<code dir="ltr">` / `<bdi>`. Keep `pre { direction: ltr; unicode-bidi: isolate }` (see research.md §1).

- **Placeholders vs HTML `translate="no"`.** For DeepL, Google and Microsoft, the documented way is HTML with `translate="no"` or `class="notranslate"` (V/H, links in §2). Apple and the offline models have no markup mode, so placeholders are the only option there. Apple kept both `⟦n⟧` and `<code>…</code>` in the probe (V/H, 5 cases). Placeholders plus validation work with every engine, so implement only those. (Recommendation, confidence M-H.)
- **Why validate.** NMT systems sometimes drop, duplicate, reorder or translate placeholders (U/M; this is general practice and did not happen in the probe). The fallback guarantees the code is never corrupted.
- **LLM path.** Send the raw markdown and have the prompt say "keep code, paths, identifiers and English technical terms; output markdown only". It is simpler, but you still need the placeholder validator or a code-block diff check, because an LLM may "fix" code (U/M).
- **RTL.** A Hebrew sentence that starts with an English term (e.g. "`useEffect` רץ…") goes LTR under `dir="auto"`. Force `dir="rtl"` on translated blocks rather than `auto` (V/H, MDN via research.md). The `ה-` prefix glued to English (`ה-hook`) renders correctly inside an RTL block (seen in the probe output; browser rendering untested, U/M).

---

## 4. Cheap LLM tier

| Option | Cost to the user | Data use | Latency | Tag |
|---|---|---|---|---|
| `agy --model gemini-4-hydrogen-low -p …` | Draws on the user's shared weekly Gemini budget; how much per call is unknown | Antigravity's terms were not checked (U/L) | About 5.7 s wall per sentence, including CLI start (§1) | V/H latency, one run; "hydrogen is the lightest" U/M (it was the fastest, and it is the one Gemini 4 model on the API free tier) |
| **Gemini API free tier** (AI Studio key): `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-2.5-flash-lite` and others are "Free of charge" | $0 | **"Used to improve our products": Yes on free, No on paid** ([pricing](https://aistudio.google.com/docs/pricing)). Private code in the turns would go to training. | Probably about 1 s via direct HTTP, without the CLI (U/M) | V/H for models and data row; free RPM/RPD is not on the [rate-limits page](https://aistudio.google.com/docs/rate-limits) ("viewed in Google AI Studio"), U |
| **Haiku via `$.model.complete({model:'haiku', system, prompt})`** | Claude subscription quota (small per call; exact share U/M). Supports prompt caching for a static system prompt ([mods/api](https://code.claude.com/docs/en/plugins/mods/api)). | Same as the session itself | In-process, no CLI start; probably about 1–3 s (U/M, not measured) | V/H for the API |

**When an LLM beats MT for this text** (U/M-H, based on the probe plus general experience):
- **Terminology.** Hebrew developers keep *hook, fallback, session, pane, re-render* in English with `ה-`. MT translates them literally, sometimes into nonsense (seen with Apple). An LLM follows "keep English technical terms" (all three Gemini models did).
- **Register and tense.** MT read "Fixed X" as an imperative. An LLM picks the past-tense summary voice.
- **Ambiguous jargon** ("emits", "wire up", "race"). MT goes literal; an LLM goes by meaning.
- **MT wins on** latency, zero cost and privacy, and on plain explanatory sentences, where Apple's output was already natural.

---

## 5. Recommendation: auto-translate dropdown

| Dropdown entry | Engine | Setup for the user | Cost |
|---|---|---|---|
| **מהיר (default)** | Apple Translation via a long-lived Swift helper (`stdin`/`stdout` JSON lines, one warm `TranslationSession`) | None on this Mac: en→he is installed. Elsewhere: System Settings → Language & Region → Translation Languages. | $0, offline, private |
| **חכם (cheap LLM)** | `agy` with `gemini-4-hydrogen-low` (or Haiku if Gemini quota is tight) | None: `agy` is already logged in | Shared Gemini weekly budget |
| **איכות (quality)** | Haiku via `$.model.complete`, with a cached system prompt and a glossary of keep-English terms | None | Claude subscription quota |
| Off | none | none | none |

**Implement first.**
1. The masking pipeline from §3 (parser, placeholders, validator, RTL render), shared by all engines.
2. The Swift helper (`swiftc -O`, about 30 lines; the probe source is the starting point). Spawn it from Node with `$.process.spawn` or `child_process`, keep it warm, and translate blocks *progressively* so the first paragraph shows in under 1 s.
3. Add the LLM entries. Translate on demand per turn (a button) rather than auto, to save quota.
4. Leave out cloud MT and Gemini API keys unless the MT quality proves too poor and agy quota runs out. If you add one, use DeepL Free or Microsoft F0, not the gtx endpoint.

**Top uncertainties.**
1. Apple's quality on long, real turns. Five probe sentences are not enough: compare 20 real turns against Haiku before making it the default.
2. Whether Apple's batch API really serialises. If so, run several sessions or requests concurrently for long turns.
3. How much of the weekly budget one `agy` hydrogen-low call uses. Also, Antigravity's data terms.
4. Haiku latency and quota share under `$.model.complete`, which was not measured here.
