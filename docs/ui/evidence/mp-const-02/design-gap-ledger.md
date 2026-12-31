# MP-CONST-02 (WP16) — Constellation Design Gap Ledger & Visual Evidence

- **Guide version implemented:** `docs/ui/evidence/mp-ui2/wireframe-v1.html` (v1 revision 2, SHA-256 `2b4bbce50a079516e7db2326345cfd0bd227ff7b6a5dd347616fc9c790bc3a8c`) — not edited.
- **Screens touched:** Constellation (`src/ui2/constellation/*`), Shell width & height modifier for Constellation only (`src/ui2/shell/shell.ts`, `src/ui2/shell/shell.css`).
- **Owner approvals cited:**
  - 2026-12-25 prototype approval and rule exceptions (full content width for the Constellation map with aside beside on wide windows and below otherwise; collapsed kind filter; old Hive layer/origin/revision filters remain removed).
  - 2026-12-31 visual round 1 direction & gravity decision (replaces "every topic gets an equal-sized place" in Decision 6: each topic takes the room it needs quantized by size steps and topics are pulled together by landscape gravity in deterministic publication order; solid stars on `--bg` without topic circles; dark-mode soft starlight hub glow; full viewport height map above a slim single-row toolbar and single-line non-wrapping topic chips).

## Design gap ledger

| Capability | Person's job | Class (`UI-PRINCIPLES` §5) | Destination (§6) | Pattern used | Needs owner review |
| --- | --- | --- | --- | --- | --- |
| Zoom, move, show all | See the whole map, then read one part | Browse | Constellation | Equal-sized quiet ghost small buttons (`+`, `−`, `Show all`) in the bottom-right corner of the map | Approved 2026-12-25; refined 2026-12-31 |
| Search in the map | Find a note by name | Search | Constellation | Single `createUi2Field` search input (visually hidden accessible label) on one slim borderless row with the Kind filter button and Map/List segmented toggle, and single-line non-wrapping topic chips below | Approved 2026-12-25; refined 2026-12-31 |
| Kind filter | See only decisions, or only open questions | Browse | Constellation | Compact `Filter by kind` secondary small button toggling a `createUi2ChipGroup` strip collapsed by default | Approved 2026-12-25; refined 2026-12-31 |
| Titles by zoom level | Know which constellation is which, then which group, then which note | Browse | Constellation | Topic title in the middle of its stars (20 px, small count), then sub-topic titles (16 px), then note titles; soft edge in `--bg` behind the big titles | Owner decision 2026-12-31 |
| Map legend | Understand what circle sizes and dashes mean | Info | Constellation | Quiet `i` button beside the zoom buttons opening a small note in the map corner | Yes (new in round 2) |
| Focus | See what surrounds one note | Detail | Constellation | Secondary small `Focus on this` button in the existing node aside; Focus bar (`1 step` / `2 steps` segmented control + `Show full map`) takes the topic-chip row only while Focus is active; the map shows the note in the middle with its neighbours on rings; List view groups focused neighbors by relation | Approved 2026-12-25 |

## Rule exceptions recorded (owner-approved 2026-12-25, updated 2026-12-31)

1. **Map width & height:** `.ui2-shell-view-wide` removes the 880 px cap on Constellation only (`--w-page` is unchanged for all other pages) and lets the map fill the remaining viewport height without scrolling at `1440×900` (`1160×685 px`) and `1280×720` (`1000×505 px`). The aside opens beside the map at `>= 1120px` (scrolling independently, without jumping the map) and below otherwise.
2. **Kind filter:** Placement matrix row 12 and `DEV-02` keep the old Hive layer, origin and revision filters removed, while permitting a kind filter collapsed behind a compact button.
3. **Topic packing (owner decision 2026-12-31):** Replaces equal-sized hex slots in Decision 6 with deterministic publication-order landscape gravity packing using quantized size steps (`1.18x` radius steps). A new topic moves no existing topic; growth inside a size step moves no other topic; crossing a size step moves only topics placed after it.

## Visual QA rounds (synthetic realistic data only)

- **Synthetic datasets (`test/fixtures/constellation-realistic.ts`):**
  - Realistic main set: 10 topics (170 down to 65 notes, 1,200 notes total), 390 intra-topic links (0 cross-topic), 59.3% unlinked, 108 linked components (60 pairs, largest 70-note tree with 24-link hub), topics ranging from 88% linked to 6% linked, natural EN/ID titles without `#12` suffixes.
  - Uneven: 1 topic of 1,000 notes + 20 topics of 10 notes.
  - Stress: 10 topics, 5,000 notes, 10,000 links.
- **Round 1 (agy, Gemini):** canvas drawing on `--bg`, planar component layout, first gravity packing, full-height map, one-row toolbar.
- **Round 2 (Claude Sonnet 5.6):**
  1. **Titles (owner decision 2026-12-31):** three levels by size on screen (`map/titles.ts`): topic, sub-topic (linked group of 3+ notes; 15+ split around hubs), note. On the whole map every topic keeps its main title.
  2. **Packing:** topics nestle along their own less-round outlines; no room is reserved above a topic.
  3. **Light:** hub glow with a bright core and wide halo (dark); fixed brightness differences between loose notes.
  4. **Moving and hovering:** no hover while moving; hover starts after 80 ms rest; thin links and no arrowheads on the far view.
  5. **Note titles:** hubs try more places around their dot; breaks only at spaces.
  6. **Focus:** its own ring arrangement with a short move there and back (instant with reduced motion); lines stop around titles; relation names for every link up to 8, else only the hovered one.
  7. **Legend** behind the `i` button; 150% pictures use real display scaling.
- **Still weak:** the whole map leaves empty corners at its left and right; half-way between two title levels both are faint and can cross each other; some one-line note titles end early with `…`; on a 390 px window the map is small and one topic title may be left out (List is the default there).

## Scripted Chromium measurements (synthetic; not packaged WebView2)

See [`measurements.json`](measurements.json):

- **Viewport fit:** `1440×900` -> `1160×685 px`; `1280×720` -> `1000×505 px`; `1920×1080` -> `1640×865 px` (all on screen, 1 topic row).
- **Realistic 1,200 notes / 390 links geometry:** median link/spacing `1.42` (`<= 2.0`), p95 `2.74` (`<= 3.2`), crossings `73` (`<= 200`), closest-5%/typical spacing `0.85` (`>= 0.85`), median topic gap/radius `-0.04` (outlines now follow each other; notes of two topics never mingle), width/height `1.57` (`1.4..1.8`), topic discs cover about `60%` of the map's box (`>= 55%`, was `39%`).
- **1,200 notes timing:** scripted pan/zoom and hover `p95 16.7 ms`.
- **Stress 5,000 notes / 10,000 links (headless software Chromium):** open `1770 ms`; pan/zoom `p95 33.3 ms`, `p99 50 ms`; hover `p95 83.4 ms` (target `<= 33 ms`: **not met** here).
- Packaged Windows WebView2 (`MP-UI2-L1`), physical touch screen check, and owner try-out on real data: `NOT_RUN`.
