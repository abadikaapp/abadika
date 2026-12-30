# License change: MIT to AGPL-3.0-or-later (core), MIT kept for the UI and extension

Owner decision, 29 December 2026. It replaces the target license in
[MIT-TRANSITION.md](./MIT-TRANSITION.md), which stays as the record of the October 2026 change.
The change takes effect on the commit that brings it to `main`. This file is a provenance record, not legal advice.

## What applies where

[LICENSING.md](../../LICENSING.md) is the current map. In short: everything is AGPL-3.0-or-later,
except `src/`, `extension/` and the generated `docs/curation/agent-kit/`, which are MIT.

The Windows app links the AGPL crates and embeds the UI, so the app as a whole is distributed under AGPL-3.0-or-later.

## Why the owner can do this

- All recorded commits up to this change carry the owner's Git identity, except nine by `github-actions[bot]`
  (formatting and lockfile output of the owner's own workflows). No outside contributor's work is relicensed.
- Many commits were written with AI assistance and say so in their trailers. How much copyright covers
  AI-assisted code is not settled in every country.
- Git identity is a record, not legal proof of authorship.

## What does not change

- Revisions already published under MIT stay available under MIT to anyone who has them.
- Revisions published under AGPL before October 2026 keep their AGPL grant.
- Third-party components keep their own licenses. `THIRD-PARTY-NOTICES.txt` still ships with every package.

## Third-party compatibility check (29 December 2026)

Declared licenses of the resolved Windows x64 Rust dependency graph and `package-lock.json`:

| License | Result |
| --- | --- |
| MIT, BSD, ISC, Zlib, 0BSD, Unicode-3.0, Unlicense, CC0, BlueOak, blessing, WTFPL | Permissive; keep the notices |
| Apache-2.0, including OpenSSL 3.6.3 through `openssl-src` | Compatible with version 3 of the GNU licenses |
| MPL-2.0 (`cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, `selectors`) | Compatible. No "Incompatible With Secondary Licenses" notice was found in their `.rs`, `.toml` or `.md` files |

No dependency declares the old OpenSSL license, which conflicts with the GNU licenses, so `deny.toml` no longer allows it.
This check reads declared licenses. It is not a file-by-file audit of every dependency.

## Before the first AGPL release

- Attach or link the exact source of the release next to the installer. A GitHub release for the tag does this.
- Check the packaged `LICENSE` and `THIRD-PARTY-NOTICES.txt` with `npm run verify:distribution-license`.
- Decide the contributor agreement before merging the first outside pull request. Without one, outside
  contributions to the AGPL parts can only be used under the AGPL, also by the owner.
- Consider a "Source code and license" link in the app, so users can find the source.
