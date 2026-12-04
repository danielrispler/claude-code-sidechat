# UI prototype (throwaway, issue #1)

Open `a-stack.html` or `b-tabs.html` from disk. Add `#es` for Spanish; the default is Hebrew, and the Language control switches too.

- **A · stacked**: all header controls visible; mirror on top, Ask docked below.
- **B · tabs**: only Fast/Smart in the header, the rest under Settings; Mirror and Ask are tabs.

The dashed bar at the top is demo-only: it forces "Fast unavailable", "question answered" and which kind of answer is running. "Explain simply" or Smart shows the cost state and the auto-mirror notice. All data is fake.

## One timeline (C and D)

Side questions sit in the session timeline where they were asked, with the answer under each, and a running one stays pinned above the composer. Both follow the system's light or dark setting.

- **C · chat** (`c-chat.html`): chat bubbles; side questions are tinted violet blocks.
- **D · journal** (`d-journal.html`): a reading view; side questions are inset note cards.

## E · the current candidate (`sidechat.html`)

One timeline on one palette: slate neutrals, iris for side questions and actions, amber only for cost and warnings, in light and dark. The Demo button holds the state switches.
