# MP-CONST-02 (WP16) — Constellation Design Gap Ledger & Visual Evidence

- **Guide version implemented:** `docs/ui/evidence/mp-ui2/wireframe-v1.html` (v1 revision 2, SHA-256 `2b4bbce50a079516e7db2326345cfd0bd227ff7b6a5dd347616fc9c790bc3a8c`) — not edited.
- **Screens touched:** Constellation (`src/ui2/constellation/*`), Shell width modifier for Constellation only (`src/ui2/shell/shell.ts`, `src/ui2/shell/shell.css`).
- **Owner approval cited:** 2026-12-25 prototype approval and rule exceptions (full content width for the Constellation map with aside beside on wide windows and below otherwise; collapsed kind filter disclosure; old Hive layer/origin/revision filters remain removed).

## Design gap ledger

| Capability | Person's job | Class (`UI-PRINCIPLES` §5) | Destination (§6) | Pattern used | Needs owner review |
| --- | --- | --- | --- | --- | --- |
| Zoom, move, show all | See the whole map, then read one part | Browse | Constellation | Existing secondary small buttons (`+`, `−`, `Show all`), grouped in the bottom-right corner of the map | Approved 2026-12-25 |
| Search in the map | Find a note by name | Search | Constellation | Existing single `createUi2Field` search box above the map, relabelled to cover notes and topics; sits on one row with the Map/List segmented toggle, with topic chips below | Approved 2026-12-25 |
| Kind filter | See only decisions, or only open questions | Browse | Constellation | `createUi2ChipGroup` inside a `createUi2Disclosure` collapsed by default (keeps the top controls calm and below the four-control toolbar warning) | Approved 2026-12-25 |
| Focus | See what surrounds one note | Detail | Constellation | Secondary small `Focus on this` button in the existing node aside; Focus bar (`1 step` / `2 steps` segmented control + `Show full map`) appears only while Focus is active; List view groups focused neighbors by relation | Approved 2026-12-25 |

## Rule exceptions recorded (owner-approved 2026-12-25)

1. **Map width:** `.ui2-shell-view-wide` removes the 880 px cap on Constellation only (`--w-page` is unchanged for all other pages). Prose, banners, and controls stay capped at 880 px; the map uses full content width with the aside beside it at `>= 1120px` and below it otherwise.
2. **Kind filter:** Placement matrix row 12 and `DEV-02` keep the old Hive layer, origin and revision filters removed, while permitting a kind filter inside a collapsed disclosure.

## Visual QA rounds (synthetic data only)

- **Synthetic datasets:**
  - Main: 10 topics, 1,200 notes, 400 links, including long Indonesian titles.
  - Uneven: 1 topic of 1,000 notes + 20 topics of 10 notes.
  - Stress: 10 topics, 5,000 notes, 10,000 links.
- **Round 1 findings & fixes:**
  1. Canvas initially read CSS custom properties before the container was attached to `document.body`, yielding an empty palette (black fill). Fixed `readPalette()` to fall back to `document.documentElement` and refresh on `setLayout()` / first draw.
  2. Preview harness `mountUi2Shell` reset `data-theme` to default preferences; updated `scripts/ui2-constellation-visual.mjs` to pass `createUi2Preferences` with the requested theme.
  3. Adjusted `.ui2-constellation-map` height (`clamp(380px, 56vh, 680px)`) so map and controls fit cleanly above the fold on laptop/wide viewports.
- **Round 2 findings & fixes:**
  1. Topic headers overlapped on the uneven 20x10 cluster at far zoom: added priority-sorted screen-box collision filtering across topic headers.
  2. Active edge relation label could collide with a focused note's title: reserved active edge label boxes and the bottom-right zoom-control box before placing note titles.
  3. Moved `syncUi()` before initial `canvasView.setLayout()` / `fitAll(true)` and raised `DEFAULT_FIT_PADDING` to 56 px so initial fit measures the real visible canvas height and leaves breathing room for top-row topic headers.
  4. Moved the truncation notice above the map inside the card so notes-cut / links-cut messages are immediately visible without scrolling.
  5. Updated List Focus view to distinguish truly isolated notes from neighbors filtered out by an active search/kind filter.

## Scripted Chromium measurements (synthetic; not packaged WebView2)

See [`measurements.json`](measurements.json):

- 1,200 notes / 400 links: open-to-first-map `253 ms`; scripted pan/zoom `median 16.7 ms`, `p95 16.8 ms`, `p99 16.8 ms`, hover `p95 16.7 ms`.
- 5,000 notes / 10,000 links (2,000-link moving cap): open-to-first-map `996 ms`; scripted pan/zoom `median 16.7 ms`, `p95 33.3 ms`, `p99 50.1 ms`, hover `p95 50.0 ms`.
- Packaged Windows WebView2 (`MP-UI2-L1`), physical touch screen check, and owner try-out on real data: `NOT_RUN`.
