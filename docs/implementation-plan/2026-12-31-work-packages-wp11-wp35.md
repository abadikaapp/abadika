# Work packages WP11 to WP35 (owner decision 2026-12-31)

**Authority.** On 2026-12-31 the owner dropped "Release 1", "Release 2" and so on as planning units
and approved one ordered list of work packages. This file sets the order of work. It replaces the
execution order, the release-candidate packages and the one-100K-per-release rule in
[2026-11-27-release-1-2-work-packages.md](2026-11-27-release-1-2-work-packages.md).

Scope, invariants, locks and gates of absorbed tasks still come from [MAIN-PLAN.md](../MAIN-PLAN.md)
and `AGENTS.md`. Live status stays in the Notion database *Mind Place · Execution Tasks*. Nothing here
accepts a task, passes a gate or grants merge authority.

Planner: Claude Opus 5.6.

## 1. How the list works

- **IDs.** The task ID is `MP-WP11` to `MP-WP35`; "WP11" is the short form. `MPW-WPxx` is a different
  list, for Mind Place Workstation. WP01 to WP10 are the old `MP-R1-WP01` to `MP-R1-WP10`, shipped in
  1.0.0. Numbers give the default order; the "Waits for" column gives the real dependencies.
- **Work goes to `dev` first.** `dev` is the one integration branch, cut from `main` on 2026-12-31.
  Each package works on its own branch from `dev` and opens a **Draft** PR with base `dev`. It stays
  Draft: a Draft runs the cheap checks and skips the native Windows checks and the 100K. A package may
  use more than one PR where its spec says so.
- **Into `dev`.** The assigned reviewer merges the reviewed SHA after the cheap checks pass, under
  "Repository merge authority" in `AGENTS.md`. IR means an independent read-only review is required on
  that SHA. The implementor never merges. A package that touches native Windows code may dispatch
  `ci.yml` on its own head first.
- **`dev` to `main`.** When `dev` is fit to ship, merge `main` into it, freeze it and open one PR from
  `dev` to `main`. Mark it Ready once. That starts the native Windows checks and the single 100K run
  (54 minutes on the 1.0.0 candidate). A later change to a fingerprinted path costs another run.
  Merge it with a merge commit, never squash, so `dev` and `main` keep a shared history. `dev` is kept.
- **Status.** A package merged into `dev` stays `Review` in Notion with the merge SHA. It becomes `Done`
  when that `dev` PR reaches `main`.
- **Urgent fixes.** Data loss, a security hole or an archive that cannot be opened may go straight to
  `main` in its own PR, and is then merged back into `dev`.
- **Branches.** Delete a package branch and its worktree after its PR is merged.
- **Versions.** Each merge of `dev` to `main` is meant to ship. Fixes only raise the last number (1.0.1);
  a feature raises the middle number (1.1.0). No part reaches two digits. The owner approves each public
  release.
- **Upgrade check.** People now have real archives made by 1.0.0. Before each public version, open a
  synthetic archive made by the previous public version, and check that a backup is still accepted.

## 2. The list

| ID | Package | Comes from | Waits for | Review |
| --- | --- | --- | --- | --- |
| **Fixes** | | | | |
| WP11 | ChatGPT chat gets the wrong title when saved | MP-R1-FIX-02 | none | self |
| WP12 | Open the extension folder from Connections; correct the local access guide; final check of browser registration | MP-R1-FIX-01, MP-R1-FIX-03 | none | self |
| WP13 | Sharing comes back on after unlock; idle lock becomes a setting | rest of MP-R1-FIX-04 | WP12 | IR |
| WP14 | Link counts ignore forgotten chats. **Already done:** PR 310, reviewed, shipped in 1.0.0 | step 0 of MP-CONST-02 | done | IR |
| WP15 | Import progress | MP-R2-FIX-01 | none | self |
| **Daily use** | | | | |
| WP16 | Constellation: zoomable, readable map | MP-CONST-02 | none (WP14 is done) | IR |
| WP17 | Constellation: topic colours and links between topics | MP-CONST-01, MP-CONST-03 | WP16 | IR |
| WP18 | "Continue this conversation": original link and local agents | MP-CONT-01, part A | brief | self |
| WP19 | Import local Claude Code sessions | MP-IMPORT-CC-01 | design approved by the owner | IR |
| WP20 | Continue a chat in Claude or Gemini on the web | MP-CONT-01, part B | WP18, ADR | IR |
| **Writing from the web** | | | | |
| WP21 | Write probe with fake data, then the ADR amendment | step 0 of the remote write spec | none | IR |
| WP22 | Claude and Gemini on the web can propose notes | MP-R2-WP01 | WP21 | IR |
| WP23 | Qualification in the real web apps, with the upgrade test | MP-R2-WP02, MP-R2-WP05 | WP22 | owner |
| **Trust** | | | | |
| WP24 | Exact-SHA qualification and a speed gate | MP-CI-QUAL-01 | none | self |
| WP25 | One threat model | MP-SEC-15 | none | self |
| WP26 | Deleted data does not come back from a backup | MP-9C3 | WP24 | IR |
| **With Workstation** | | | | |
| WP27 | Bridge and saved agent sessions | R3-WP01 | WP23, WP24, WP25, WP26 | IR |
| WP28 | Context compiler | R3-WP02 | WP27 | IR |
| WP29 | Move a task to another provider | R3-WP03 | WP28 | IR |
| WP30 | Token and cost ledger, with the combined test | R3-WP04 | WP27, WP29 | self |
| **Memory** | | | | |
| WP31 | Background job kernel | MP-JOB-01 | none | self |
| WP32 | Notes that still apply and notes that were replaced | R4-WP01 | WP30 | IR |
| WP33 | Skills every agent can use | R4-WP02 | WP32 | IR |
| WP34 | Search that understands intent; measure first | R4-WP03 | WP30 | IR |
| WP35 | Periodic curation, off by default | R4-WP04 | WP31, WP32 | IR |

"Self" does not lower a rule elsewhere: if a package touches a lock that requires independent review,
it needs that review.

**No package number.** `MP-SEC-13` (password-bound key) shipped in 1.0.0. The evaluation work once
called Release 5, ChatGPT parity and every other open task stay in the backlog. The Workspace packages
`MP-R2-WP03` and `MP-R2-WP04` moved to Workstation on 2026-11-30.

## 3. Where the detail lives

| Packages | Detail |
| --- | --- |
| WP11 to WP15 | section 4 below and the Notion cards |
| WP16 | [PR 309](https://github.com/abadikaapp/abadika/pull/309), Constellation stage 1 plan |
| WP21 to WP23 | [PR 270](https://github.com/abadikaapp/abadika/pull/270), `2026-12-22-release-2-remote-write-spec.md` |
| WP26 | PR 270, `2026-12-22-trust-gate-plan.md` |
| WP27 to WP30 | PR 270, `2026-12-07-release-3-5-roadmap-and-r3-spec.md` and its four briefs |
| WP32 to WP35 | PR 270, `2026-12-22-release-4-memory-spec.md` |
| the rest | the Notion card; WP17 to WP20 need a brief before work starts |

Both PRs are open drafts, so these specs are not on `main` yet. Where they name a release, a version
number, another integration branch or a release candidate, this file wins. Their combined tests, upgrade
tests and backup tests are kept: they belong to WP23, WP30 and WP35, the last package of each group.

## 4. Scope of the fixes

### WP11: ChatGPT title

Two causes, both read in the code and not yet reproduced:

- `extension/providers/chatgpt.mjs` takes the first `main h1` as the title, so a heading inside a message
  can become the title.
- The vault keeps showing the fuller saved copy (`fuller_live_copy` in `vault_archive.rs`), with that copy's
  title. A smaller later save with the right title therefore does not correct what Archive shows.

Done when a message heading is never the title, a page that changes before its title is handled, and a later
save with the right title corrects Archive. Stored copies do not change, and the fuller copy stays on screen.

### WP12: extension folder, guide and registration

- Connections offers **Open folder** for the extension, with short loading steps. `get_setup` already
  returns `extension_path`; no screen uses it.
- `docs/setup/mcp-local-read` (EN and ID) says local apps read only chosen chats. In 1.0.0 they read all
  saved chats. Correct both files.
- Browser registration was fixed in 1.0.0. Check it against the list in the `MP-R1-FIX-01` card and fix
  only what is missing.

### WP13: sharing and idle lock

The tray part of `MP-R1-FIX-04` shipped in 1.0.0.

- After unlock, local sharing returns to the owner's last choice. Sharing that was turned off stays off.
  It never starts before a successful unlock, and a failed start does not block the unlock.
- Idle lock becomes a setting: 30 minutes, longer, or off. The default stays 30 minutes. Sleep always locks.
- Web access through the gateway is not changed.

### WP14: link counts (done)

[PR 310](https://github.com/abadikaapp/abadika/pull/310) fixed this on 2026-12-26 with an independent review.
It is part of 1.0.0. No work remains.

### WP15: import progress

The backend already sends `import-progress`; nothing in `src/` listens to it.

- The dialog shows the phase in plain words, with a count and a percentage when the total is known.
- An unknown total never shows an invented percentage.
- Reopening the dialog shows current progress, and Stop still works.

Every UI change ships in English and Indonesian and follows the UI work rules in `AGENTS.md`.

## 5. What can start

WP11, WP12, WP15, WP16, WP21, WP24, WP25 and WP31 wait for no other package. Packages that touch the same
files run one after another. The owner's preferred start is the fixes.
