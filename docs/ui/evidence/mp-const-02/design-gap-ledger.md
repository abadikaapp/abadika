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
| Focus | See what surrounds one note | Detail | Constellation | Secondary small `Focus on this` button in the existing node aside; Focus bar (`1 step` / `2 steps` segmented control + `Show full map`) appears only while Focus is active; List view groups focused neighbors by relation | Approved 2026-12-25 |

## Rule exceptions recorded (owner-approved 2026-12-25, updated 2026-12-31)

1. **Map width & height:** `.ui2-shell-view-wide` removes the 880 px cap on Constellation only (`--w-page` is unchanged for all other pages) and lets the map fill the remaining viewport height without scrolling at `1440×900` (`1160×685 px`) and `1280×720` (`1000×505 px`). The aside opens beside the map at `>= 1120px` (scrolling independently, without jumping the map) and below otherwise.
2. **Kind filter:** Placement matrix row 12 and `DEV-02` keep the old Hive layer, origin and revision filters removed, while permitting a kind filter collapsed behind a compact button.
3. **Topic packing (owner decision 2026-12-31):** Replaces equal-sized hex slots in Decision 6 with deterministic publication-order landscape gravity packing using quantized size steps (`1.18x` radius steps). A new topic moves no existing topic; growth inside a size step moves no other topic; crossing a size step moves only topics placed after it.

## Visual QA rounds (synthetic realistic data only)

- **Synthetic datasets (`test/fixtures/constellation-realistic.ts`):**
  - Realistic main set: 10 topics (170 down to 65 notes, 1,200 notes total), 390 intra-topic links (0 cross-topic), 59.3% unlinked, 108 linked components (60 pairs, largest 70-note tree with 24-link hub), topics ranging from 88% linked to 6% linked, natural EN/ID titles without `#12` suffixes.
  - Uneven: 1 topic of 1,000 notes + 20 topics of 10 notes.
  - Stress: 10 topics, 5,000 notes, 10,000 links.
- **Visual round 1 -> round 3 fixes (addressing `WP16-fix.md`):**
  1. **Gravity & component-body layout (`layout.ts`):** Replaced per-note random-home force layout with planar zero-crossing radial tree/star component bodies (staggered dual rings for hubs >7 leaves), hashed group homes, organic feathered topic contours, even-spacing relaxation/polish, and deterministic landscape-gravity topic packing (`1.68` width/height, `0.10` median topic gap/radius, `1.33` median link/spacing, `2.70` p95 link/spacing, `82` crossings, `0.86` closest-5% spacing/typical).
  2. **Night-sky & ink-on-paper drawing (`canvas-view.ts`):** Switched background from `--sunken` to `--bg`, removed topic circles, drew solid dots (`--fg` growing with degree via `dotScreenRadius`, smaller `--fg-3` for unlinked, hollow dashed outline only for replaced), straight thin `--fg` edges trimmed cleanly to dot edges before dots, cached 64×64 offscreen dark-mode hub glow sprite (zero color literals), 16 px semibold topic titles with 12 px count below, smooth 120 ms hover fade to ~15%, 300 ms first-open fade-in (instant with reduced motion, zero idle loop), and exact `devicePixelContentBoxSize` canvas backing sizing.
  3. **Hover/selected full-title fix (`label-placement.ts`):** Ignored faded dots when placing priority 0/1 labels; hovered or selected note always shows its full title (wrapped up to 2 lines), ambient labels stay hidden at far zoom (`<= 1.18× fit`) and fade in while zooming (`13 px`, centred under dot first).
  4. **Map-first chrome (`page.ts`, `constellation.css`, `shell.css`, `topic-chips.ts`):** Removed outer cards around controls and map, consolidated search + kind button + Map/List onto one slim row, kept topic chips on one non-wrapping line, tucked 1-line legend into bottom-left corner with `--bg` backing, made `+` and `−` identical quiet squares, preserved left-edge anchor on aside open/close (`ensureNodeInView` keeps clicked note visible), and fixed first-show fitting when switching from List to Map on narrow screens.
  5. **Round 2 & 3 screenshot inspection fixes:** Resolved 2 missing topic titles on `1280×720` via `96` world-unit title headroom + 2D collision-free title nudge solver (all 10/10 topic titles visible at both `1440×900` and `1280×720`), fixed ghost ambient labels after aside resize (`ambientBaseZoom`), collision-checked Focus relation labels, and scaled active arrowheads proportionally so dense hubs stay sleek at far zoom.

## Scripted Chromium measurements (synthetic; not packaged WebView2)

See [`measurements.json`](measurements.json):

- **Viewport fit:** `1440×900` -> `1160×685 px` (all on screen, 0 scroll, 1 topic row); `1280×720` -> `1000×505 px` (all on screen, 0 scroll, 1 topic row).
- **Realistic 1,200 notes / 390 links geometry:** median link/spacing `1.33` (`<= 2.0`), p95 link/spacing `2.70` (`<= 3.2`), crossings `82` (`<= 200`), closest-5%/typical spacing `0.86` (`>= 0.85`), median topic gap/radius `0.10` (`<= 0.2`), width/height `1.68` (`1.4..1.8`).
- **Realistic 1,200 notes / 390 links timing:** open-to-first-map `700 ms` (includes 380 ms screenshot settle wait past 300 ms intro fade); scripted pan/zoom `median 16.7 ms`, `p95 16.8 ms`, `p99 16.8 ms`, hover `p95 16.7 ms`.
- **Stress 5,000 notes / 10,000 links timing (headless software Chromium):** open-to-first-map `1847 ms`; scripted pan/zoom `median 16.7 ms`, `p95 66.6 ms`, `p99 133.4 ms`, hover `p95 100.0 ms`.
- Packaged Windows WebView2 (`MP-UI2-L1`), physical touch screen check, and owner try-out on real data: `NOT_RUN`.
