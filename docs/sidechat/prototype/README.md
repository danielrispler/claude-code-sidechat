# UI prototype (throwaway, issue #1)

Open `a-stack.html` or `b-tabs.html` from disk. Add `#es` for Spanish; the default is Hebrew, and the Language control switches too.

- **A · stacked**: all header controls visible; mirror on top, Ask docked below.
- **B · tabs**: only Fast/Smart in the header, the rest under Settings; Mirror and Ask are tabs.

The dashed bar at the top is demo-only: it forces "Fast unavailable", "question answered" and which kind of answer is running. "Explain simply" or Smart shows the cost state and the auto-mirror notice. All data is fake.

## One timeline (C and D)

Side questions sit in the session timeline where they were asked, with the answer under each, and a running one stays pinned above the composer. Both follow the system's light or dark setting.

- **C · chat** (`c-chat.html`): chat bubbles; side questions are tinted violet blocks.
- **D · journal** (`d-journal.html`): a reading view; side questions are inset note cards.

## V1–V3 · current candidates

Each shows a short example first; "Show every state" in the dashed bar switches to the full timeline. One fixed palette each.

- **V1 bubbles** (`v1-bubbles.html`), green on paper: the session is a plain document, and only your private chat uses bubbles.
- **V2 names** (`v2-names.html`), black, white and orange: every message has a name badge; the private chat is an orange box.
- **V3 folded** (`v3-folded.html`), navy and yellow: each private question folds to one line inside the session.

- **V4 dark** (`v4-dark.html`), the latest ask: dark, laid out like the Claude web chat, with everything mirrored from the session highlighted in orange.
