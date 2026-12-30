# Design gap ledger: tray and Start with Windows

Owner order of 2026-12-30. Guide version implemented: `docs/ui/evidence/mp-ui2/wireframe-v1.html` (not changed; it shows neither capability).

| Capability | Person's job | Class (section 5) | Destination (section 6) | Pattern used | Needs owner review |
| --- | --- | --- | --- | --- | --- |
| Start with Windows | Have Abadika open when I sign in to Windows | Configure | Settings, Privacy & lock | Settings row with a switch, same as "Lock with Windows"; the card now has its maximum of seven rows | y |
| Tray menu (Open, Lock now, Quit) | Get back to Abadika, lock it or stop it while the window is hidden | Status | Outside the window (Windows system tray) | Native menu, app icon, no custom styling | y |
| First-close notification | Know that closing did not quit | Warning | Outside the window (Windows notification) | Native notification, shown once per PC, no actions | y |

Screens touched: Settings (made with `node scripts/ui2-tray-autostart-visual.mjs`, synthetic data).
Evidence: this folder, light and dark, EN and ID, wide, laptop and narrow.
Technical strings visible in default view: none.
i18n: EN and ID added together; no raw strings in the page. The desktop keeps English tray words only until the page sends the chosen language.
Accessibility: the switch is a named `switch` control and keeps focus after a change (tested). Native menu and notification were not checked natively.
Deviations from the guide: none (both capabilities are additions).
