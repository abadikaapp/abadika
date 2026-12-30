# Design gap ledger: Abadika brand (owner decision, 2026-12-29)

Screenshots: `scripts/ui2-abadika-brand-visual.mjs` (real shell, gate and popup, synthetic data; Settings and
Connections come from their own scripts), named `<screen>-<theme>-<locale>-<size>.png`. No new destination, font size,
radius, spacing or control style. The owner ordered the palette and logo, which replaces the monochrome zinc look and
the logo-only sidebar header in `UI-PRINCIPLES.md` section 7.

| Capability | Person's job | Class | Destination | Pattern used | Needs owner review |
| --- | --- | --- | --- | --- | --- |
| Palette from the logo, with `--brand`, `--logo-tile`, `--logo-ink` | I recognise the app by its colours. | Status (visual system) | Whole app, extension popup, on-page save panel | Existing tokens with new values; `--brand` only for the logo slip and the active-item bar | n (owner ordered) |
| Sidebar header with logo and name | I see which app I am in. | Browse (shell) | Sidebar | Logo and name, left-aligned; collapsed shows the logo only; the mobile drawer keeps the name | n (owner ordered) |
| Active destination marker | I see where I am without relying on colour alone. | Status | Sidebar | Thin bar next to the existing background and weight | y |
| Logo on the locked gate and popup | I know this password field and popup belong to Abadika. | Status | Locked gate; extension popup | Same logo in place of the letter mark | n |
| Extension icon | I find the extension in the browser toolbar. | Connect | Browser | `extension/icons/` rendered from `src-tauri/icons/icon.svg` | n |

No new user-facing copy (`app.name` only). The orange is about 2.9:1 on the light surface, so it never carries text.

Not captured: the on-page save panel (colour values only), a real browser toolbar with the new icon, and Windows
WebView2 (owner gate).
