# Design gap ledger: live import progress (WP15)

Guide version implemented: `docs/ui/evidence/mp-ui2/wireframe-v1.html` (sha256 `2b4bbce50a079516e7db2326345cfd0bd227ff7b6a5dd347616fc9c790bc3a8c`, not changed; it does not show live per-phase import progress).

| Capability | Person's job | Class (section 5) | Destination (section 6) | Pattern used | Needs owner review |
| --- | --- | --- | --- | --- | --- |
| Live import progress (phase, item count/percentage, multi-file counter) | See how far an export import has progressed and stop it safely if needed | Progress / long running | Archive (Import dialog, step 3) | Inline status line (`role="status"` on phase change only) + inline `ui2-tag` with count or percentage (`1,240 of 2,729 (45%)`, capped below 100% until finished, no progress bar) + muted `File X of Y` note for multi-file batches + Stop button | n |

Screens touched: Archive (Import dialog, step 3; made with `node scripts/ui2-wp15-import-progress-visual.mjs`, synthetic data only).
Evidence: this folder — light and dark, EN and ID, wide (1440x900), laptop (1024x720) and narrow (390x844), plus staging and stopping states on laptop.
Technical strings visible in default view: none.
i18n: EN and ID added together; no raw strings in UI2 modules; all numbers formatted through `i18n.formatNumber`; plurals via `Intl.PluralRules`.
Accessibility: in-place DOM updates without calling `render()` keep keyboard focus on the Stop button across progress ticks; `role="status"` covers only the phase text so screen readers announce phase changes rather than every record count.
Deviations from the guide: none (addition following the section 5 Progress / long running pattern).
