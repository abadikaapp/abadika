# Work packages WP11 to WP42 (owner decision 2026-12-31)

**Authority.** On 2026-12-31 the owner dropped "Release 1", "Release 2" and so on as planning units
and approved one ordered list of work packages. This file sets the order of work. It replaces the
execution order, the release-candidate packages and the one-100K-per-release rule in
[2026-11-27-release-1-2-work-packages.md](2026-11-27-release-1-2-work-packages.md).

Scope, invariants, locks and gates of absorbed tasks still come from [MAIN-PLAN.md](../MAIN-PLAN.md)
and `AGENTS.md`. Live status stays in the Notion database *Mind Place · Execution Tasks*. Nothing here
accepts a task, passes a gate or grants merge authority.

**Update, later on 2026-12-31.** After using 1.0.0 the owner reported seven problems and asked for new
packages and a new order, with the priority left to the planner. WP36 to WP42 are new, and section 3 sets
the order of work. The file keeps its old name so links still work.

Planner: Claude Opus 5.6.

## 1. How the list works

- **IDs.** The task ID is `MP-WP11` to `MP-WP35`; "WP11" is the short form. `MPW-WPxx` is a different
  list, for Mind Place Workstation. WP01 to WP10 are the old `MP-R1-WP01` to `MP-R1-WP10`, shipped in
  1.0.0. A number is only a name: it never changes and gives no order. Section 3 gives the order and
  the "Waits for" column gives the dependencies.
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
| WP13 | Sharing comes back on after unlock; idle lock becomes a setting | rest of MP-R1-FIX-04 | WP12 (in `dev`) | IR |
| WP14 | Link counts ignore forgotten chats. **Already done:** PR 310, reviewed, shipped in 1.0.0 | step 0 of MP-CONST-02 | done | IR |
| WP15 | Import progress | MP-R2-FIX-01 | none | self |
| WP36 | Large folders can be indexed | owner report 2026-12-31 | none | IR |
| **Connecting** | | | | |
| WP37 | Connect a local AI app, with its skill, in one click | owner report 2026-12-31 | WP13 | IR |
| WP38 | Step-by-step connection guide inside the app, local and web | owner report 2026-12-31 | WP37 | self |
| WP39 | Web access without installing Tailscale: probe, then ADR | owner report 2026-12-31 | none | IR |
| WP40 | Built-in web access | owner report 2026-12-31 | WP38, WP39 accepted by the owner | IR |
| **Daily use** | | | | |
| WP41 | Detailed search in Archive | owner report 2026-12-31 | none | IR |
| WP42 | Own name for the map page; colour palettes | owner report 2026-12-31 | WP13 | self |
| WP16 | Constellation: zoomable, readable map | MP-CONST-02 | none (WP14 is done) | IR |
| WP17 | Constellation: topic colours and links between topics | MP-CONST-01, MP-CONST-03 | WP16, WP42 | IR |
| WP18 | "Continue this conversation": original link and local agents | MP-CONT-01, part A | brief | self |
| WP19 | Import local Claude Code sessions | MP-IMPORT-CC-01 | design approved by the owner | IR |
| WP20 | Continue a chat in Claude or Gemini on the web | MP-CONT-01, part B | WP18, ADR | IR |
| **Writing from the web** | | | | |
| WP21 | Write probe with fake data, then the ADR amendment | step 0 of the remote write spec | none | IR |
| WP22 | Claude and Gemini on the web can propose notes | MP-R2-WP01 | WP21 | IR |
| WP23 | Qualification in the real web apps, with the upgrade test | MP-R2-WP02, MP-R2-WP05 | WP22, WP40 | owner |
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

## 3. Order of work (planner's choice, 2026-12-31)

The rule: first make what people already have work, then make it easy to connect, then add new things.
Large new systems wait.

| Step | Packages | Why here |
| --- | --- | --- |
| 0 | `dev` to `main`: WP11, WP12, WP15, WP16, WP21, WP24, WP25, WP31 | Already built and reviewed. It waits for the owner's decision |
| 1 | WP36, WP13, WP37, WP38, with WP39 running beside them | A promised feature fails (WP36), and connecting an app is too hard and does not last |
| 2 | WP40, WP41, WP42 | Web access without Tailscale; finding and personal look |
| 3 | WP26, WP18, WP19, WP17, WP20 | A privacy promise first, then daily use |
| 4 | WP22, WP23 | Writing from the web is tested once, on the final web connection |
| 5 | WP27 to WP30 | Workstation |
| 6 | WP32 to WP35 | Memory |

- **Moved up:** WP13, because one-click connecting has little value if sharing is off again after each unlock.
- **Moved down:** WP17, WP18, WP20 and WP22. None of them fixes something that is broken now.
- **One after another:** WP13, WP37, WP38 and WP40 share the Connections page. WP13 and WP42 share Settings.
  WP42 comes before WP17 because both change colours.
- **May run together:** WP36, WP13 and WP39. WP41 can start early if someone is free.
- **Owner's part, any time:** the WP21 probe in the real web apps. WP22 cannot start without its result.

## 4. Where the detail lives

| Packages | Detail |
| --- | --- |
| WP11 to WP15 | section 5 below and the Notion cards |
| WP36 to WP42 | section 6 below and the Notion cards |
| WP16 | [PR 309](https://github.com/abadikaapp/abadika/pull/309), Constellation stage 1 plan |
| WP21 to WP23 | [PR 270](https://github.com/abadikaapp/abadika/pull/270), `2026-12-22-release-2-remote-write-spec.md` |
| WP26 | PR 270, `2026-12-22-trust-gate-plan.md` |
| WP27 to WP30 | PR 270, `2026-12-07-release-3-5-roadmap-and-r3-spec.md` and its four briefs |
| WP32 to WP35 | PR 270, `2026-12-22-release-4-memory-spec.md` |
| the rest | the Notion card; WP17 to WP20 need a brief before work starts |

Both PRs are open drafts, so these specs are not on `main` yet. Where they name a release, a version
number, another integration branch or a release candidate, this file wins. Their combined tests, upgrade
tests and backup tests are kept: they belong to WP23, WP30 and WP35, the last package of each group.

## 5. Scope of the first fixes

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

## 6. Scope of the packages added on 2026-12-31

Code facts below were read on `dev` at `e7a66002`.

### WP36: large folders

**Cause, measured.** `document_scanner.rs` stops the whole folder at 10,000 entries. It counts every entry,
also files it would never read. The owner's `mind-place` checkout has 11,946 entries under the scanner's own
rules, of which only 2,181 files (77 MB) are of a supported type. Most of the rest is in `outputs`. The page
then only says "The folder could not be indexed. Try again.", and trying again cannot help.

Other limits that stop a whole folder: 512 MB of text in total, 24 levels deep, 10,000 entries in one
directory (`ntfs.rs`), and one file that changes or disappears during the scan. The last one is likely in a
folder where an agent is working.

- Count only supported files towards the file limit, with a separate and higher safety limit for entries seen.
- Skip build output and what the folder's `.gitignore` excludes. The owner can see what was skipped and why.
- A file that changes or cannot be read is skipped and tried again later. It does not stop the others.
- When a limit is still reached, keep what was read, call it incomplete, and say which limit in plain words.
  An incomplete list must never be treated as proof that the missing files were deleted.
- Show progress. Use the WP31 job kernel if it fits without a new design.
- Choose new limits by measuring time, memory and storage. **Backup accepts at most 100,000 stored files**
  (`vault_backup.rs`, `vault_online_backup.rs`), so indexing must not be able to make a backup fail.

Done when the `mind-place` checkout and a synthetic folder of 50,000 entries index, search and update, a
backup of that archive is accepted and restored, and the approved-root checks are unchanged. Lock: `folder-authority`.

### WP37: one-click connect for local AI apps

**Today** a person creates a key, sets it in a PowerShell window every time, and runs a script from a source
checkout. The skill is copied and saved by hand.

- Connections lists the supported apps found on this computer, each with **Connect**. One click, then one
  confirmation that names the files that will change, sets up both the MCP connection and the skill.
- First apps: Claude Code and Antigravity, because their skills exist. Then Codex, then Gemini CLI. An app that
  was not tested is not shown as supported.
- After connecting, Abadika waits for the app's first real request and shows **Connected**, or says what is
  missing, such as "restart the app".
- **Repair** replaces a key that stopped working. **Disconnect** revokes the key and removes only what Abadika added.
- Each app gets its own key. Existing settings are kept, the file is backed up first, and a file that cannot be
  read safely is left alone with manual steps shown instead.

**Decision needed before code.** Today Abadika writes nothing into other programs' folders. A short security
note must allow it and settle where the key is stored. The key may not go on a command line, so
`claude mcp add --header` is not an option. A project file that could be committed is not an option either.
Locks: `mcp-write-authority`, `mcp-parity-contract`.

### WP38: connection guide in the app

- A guide opened from Connections and offered once after setup. The first question is "Where do you use AI?":
  on this computer, or on the web. It then shows only the steps for that app.
- Local: turn on sharing, connect (WP37), try a first question.
- Web: Claude and Gemini, including what to click on their side, choosing private chats, and allowing the sign-in.
- Each step checks itself where it can and shows a tick. A person can leave and continue later.
- A "Something is not working" part covers: Abadika locked, sharing off, key revoked, app needs a restart,
  Tailscale not ready, and Cloudflare WARP active.
- The same content updates `docs/setup`. The web guides exist only in English today; add Indonesian.
- ChatGPT on the web is not offered in current packages, so the guide says that plainly.

WP40 later replaces the Tailscale steps. Keep them in one separate part so that is a small change.

### WP39: web access without Tailscale, probe and ADR

**Problem.** Claude and Gemini on the web need a public HTTPS address. Today that needs the Tailscale app, an
account and three settings in its admin console. The owner reports that it does not work at all with Cloudflare
WARP. On the owner's computer on 2026-12-31, WARP was connected and Tailscale reported that it could not reach
its coordination server. That fits the report but does not prove the cause.

Compare with fake data only, with WARP off and on:

| Option | For the user | Known limits |
| --- | --- | --- |
| A. Tailscale built into Abadika (`tsnet`) | No install; sign in once in the browser | Needs a Tailscale account, and Funnel and HTTPS allowed in it; adds a Go helper. Behaviour with WARP is unknown |
| B. ngrok built in | No install; paste a token once | Needs an account; one fixed address on the free plan; a warning page before the browser sign-in |
| C. Cloudflare quick tunnel | No install, no account | Address changes on each start; Cloudflare offers it for testing only, with no uptime promise |
| D. A relay run by Abadika | No install, no account | The only option that is truly ready at once, but it costs money and needs someone to run it and handle abuse |

The planner expects A to be the best free option and D to be the only one with no account at all. The probe may
show otherwise. It records, for each option: setup steps, whether Claude and Gemini connect, reconnect after a
restart, who can read the traffic, limits, licence and download size.

The ADR amends MP-ADR-018, which allows only the installed Tailscale app (D1) and leaves other tunnels out of
scope. If the relay is chosen it also amends the zero-cost rule in MAIN-PLAN. It must also decide whether web
apps stay signed in after a lock; today every app signs in again (T11), which works against phone use.

Done when the owner has chosen an option. No product code. Lock: `remote-gateway`.

### WP40: built-in web access

- Build the option accepted in WP39. **Turn on web access** does the rest, apart from a sign-in if that option needs one.
- It works with Cloudflare WARP on. If the chosen option cannot do that, the app detects WARP and says so before setup.
- People who already use Tailscale keep a working connection.
- All protections of the current gateway stay: off by default, consent, sign-in approval, private chats, closed on lock.
- Any bundled helper has a pinned hash and passes the packaging and licence checks.
- Update the guide from WP38 and the threat model from WP25.

Lock: `remote-gateway`.

### WP41: detailed search in Archive

**Today** Archive has app chips and sorting but no search field. Search (`Ctrl+K`) shows at most 8 chats, one
snippet each, with no filters. The engine in `retrieval.rs` already filters by app, model, role and saved date,
and supports exact phrases; no screen uses that.

- A search field in Archive, with a **Filters** panel: app, date range, who wrote it (me or the AI), exact phrase.
- Results show the chat, date and matching text with the match marked, how many matches a chat has, and pages.
- Opening a result goes to that message. Going back keeps the search.
- The date means the chat's own date where it is known. The engine filters only on the saved date today, so this
  needs work, possibly in the index format.
- `Ctrl+K` gets **See all results in Archive**.
- Forgotten chats never appear and are never counted.

This is word search. WP34 (search that understands intent) builds on it and uses it as the baseline.

### WP42: map name and colours

- **Name.** Settings already offers five names for the map page (Constellation, Atlas, Mindscape, Synapse, Hive).
  Add **Your own name**: up to 24 characters, used in the sidebar, breadcrumb, search and page title. Clearing
  it brings back Constellation.
- **Colours.** Offer a small set of ready palettes, each designed for light and dark, plus an own accent colour.
  Abadika adjusts that accent so text stays readable. The colours for success, warning and danger do not change.
- Both are saved on this device and apply without a restart, also on the map and the lock screen.
- Every palette passes WCAG AA contrast in an automated test.

`UI-PRINCIPLES.md` section 7 fixes one palette. The owner's request changes that; update the section in the same
PR. Components still use tokens only.

## 7. What can start

WP36, WP13 and WP39 can start now; WP13 needs WP12, which is in `dev`. WP41 can start when someone is free.
WP37 follows WP13 and first needs its security note.
