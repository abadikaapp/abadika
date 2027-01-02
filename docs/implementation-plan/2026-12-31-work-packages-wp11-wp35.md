# Work packages WP11 to WP51 (owner decisions 2026-12-31, 2027-01-01 and 2027-01-02)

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

**Update, 2027-01-01.** The owner made the living Constellation, including full customisation, the main sprint.
Writing notes from Claude and Gemini on the web, and automatic import from Claude Code, Codex and Antigravity,
run beside it with high priority. WP43 to WP50 are new, WP19 and WP22 are wider, WP17 is absorbed, and section 3
is new. Strict scope and checks: [the briefs](2027-01-01-briefs-living-constellation.md). How the map must look:
[the visual reference](../ui/evidence/living-constellation/README.md).

Planner: Claude Opus 5.6.

## 1. How the list works

- **IDs.** The task ID is `MP-WP11` to `MP-WP51`; "WP11" is the short form. `MPW-WPxx` is a different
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
- **`dev` to `main`: only for a release** (owner decision, 2027-01-01). Plans, briefs and packages stop at `dev`; agents read the
  plan there. When the owner calls a release, merge `main` into it, freeze it and open one PR from
  `dev` to `main`. Mark it Ready once. That starts the native Windows checks and the single 100K run
  (54 minutes on the 1.0.0 candidate). A later change to a fingerprinted path costs another run.
  Merge it with a merge commit, never squash, so `dev` and `main` keep a shared history. `dev` is kept.
- **Status.** A package merged into `dev` stays `Review` in Notion with the merge SHA. It becomes `Done`
  when that `dev` PR reaches `main`.
- **The owner follows the work in [PAPAN-KERJA.md](../PAPAN-KERJA.md)**, not in Notion. Whoever changes a status in Notion or the order
  here updates that page too: the row, the counts and the date. Only the planner or the reviewer edits it, right after a merge.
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
| WP36 | Large folders can be indexed | owner report 2026-12-31 | WP50 part a | IR |
| **Connecting** | | | | |
| WP37 | Connect a local AI app, with its skill, in one click | owner report 2026-12-31 | WP13 | IR |
| WP38 | Step-by-step connection guide inside the app, local and web | owner report 2026-12-31 | WP37 | self |
| WP39 | Web access without installing Tailscale: probe, then ADR | owner report 2026-12-31 | none | IR |
| WP40 | Built-in web access | owner report 2026-12-31 | WP38, WP39 accepted by the owner | IR |
| **Daily use** | | | | |
| WP41 | Detailed search in Archive | owner report 2026-12-31 | WP51 | IR |
| WP42 | Own name for the map page; colour palettes | owner report 2026-12-31 | WP13 | self |
| WP16 | Constellation: zoomable, readable map | MP-CONST-02 | none (WP14 is done) | IR |
| **Living Constellation** | | | | |
| WP43 | Every chat on a living map | owner 2027-01-01 | none (WP16 is in `dev`) | IR |
| WP44 | Gravity, dead stars and lines | owner 2027-01-01 | WP43 | IR |
| WP51 | One page frame and one spacing system for every page, and one Memory page: the map, notes and Archive as tabs | owner 2027-01-02 | WP44 | IR |
| WP46 | Looks: recipes, then own code in a sealed frame | owner 2027-01-01 | WP44; part b also an ADR | IR |
| WP47 | Live AI activity | owner 2027-01-01 | WP44 | IR |
| WP49 | Files on the map and as evidence | owner 2027-01-01 | WP36, WP44, WP48 | IR |
| WP50 | Long work keeps its status when you leave the page | owner report 2027-01-01 | none | IR |
| **Context and notes** | | | | |
| WP45 | An AI knows the context | owner 2027-01-01 | none | IR |
| WP48 | Notes while you talk, local apps first | owner 2027-01-01 | WP45, the WP21 ADR | IR |
| **More daily use** | | | | |
| WP17 | Constellation: topic colours and links between topics. **Absorbed** by WP44 and WP48 | MP-CONST-01, MP-CONST-03 | closed | none |
| WP18 | "Continue this conversation": original link and local agents | MP-CONT-01, part A | brief | self |
| WP19 | Sessions from Claude Code, Codex and Antigravity: import and live | MP-IMPORT-CC-01; owner 2027-01-01 | its design note | IR |
| WP20 | Continue a chat in Claude or Gemini on the web | MP-CONT-01, part B | WP18, ADR | IR |
| **Writing from the web** | | | | |
| WP21 | Write probe with fake data (kit is in `dev`), then one ADR for everything an AI may write | step 0 of the remote write spec | none; the web part needs the owner's probe | IR |
| WP22 | Claude and Gemini on the web can write notes | MP-R2-WP01 | WP48, probe passed | IR |
| WP23 | Qualification in the real web apps, with the upgrade test | MP-R2-WP02, MP-R2-WP05 | WP22 | owner |
| **Trust** | | | | |
| WP24 | Exact-SHA qualification and a speed gate | MP-CI-QUAL-01 | none | self |
| WP25 | One threat model | MP-SEC-15 | none | self |
| WP26 | Deleted data does not come back from a backup | MP-9C3 | WP24 | IR |
| **With Workstation** | | | | |
| WP27 | Bridge and saved agent sessions | R3-WP01 | WP19 (storage), WP23, WP24, WP25, WP26 | IR |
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

## 3. Priority and parallel work (owner direction, planner's order, 2027-01-01)

A number is only a name. **This table is the priority**; when two packages compete for a person or a file, the
higher one goes first.

| # | Package | Why here |
| --- | --- | --- |
| | **Main sprint** | |
| 1 | WP43 Every chat on a living map | Everything on the map builds on it |
| 2 | WP44 Gravity, dead stars and lines | This is what makes the map useful |
| 3 | WP51 One page frame, one spacing system, one Memory page | Pages have different widths and spacing, and three pages show the same chats and notes. Before WP41, so that the search field is built once |
| 4 | WP46 Looks | Customisation is part of the sprint, not an extra |
| | **Critical, beside the sprint** | |
| 5 | WP45 An AI knows the context | Reading first; also gives WP48 its ground |
| 6 | WP21, second part: the write ADR | Blocks WP48 and WP22 |
| 7 | WP48 Notes while you talk | The engine for writing, local first |
| 8 | WP22 Claude and Gemini on the web can write | The web cannot write at all today |
| 9 | WP23 Proof in the real web apps | |
| 10 | WP19 Sessions from Claude Code, Codex and Antigravity | Needed to learn rules and changes of plan from real work |
| 11 | WP50 Long work keeps its status | Small; today a failed backup can go unnoticed. WP36 needs it for its progress |
| 12 | WP36 Large folders | A promised feature fails |
| 13 | WP13 Sharing after unlock, idle lock | Without it a connection stops after each lock |
| | **Next** | |
| 14 | WP37 One-click connect | |
| 15 | WP47 Live AI activity | |
| 16 | WP39 Probe for web access without Tailscale, Portal included | |
| 17 | WP38 Guide in the app | |
| 18 | WP40 Built-in web access | |
| 19 | WP49 Files on the map | |
| 20 | WP26 Deleted data does not come back from a backup | Weighs more once sessions are saved too |
| 21 | WP41 Detailed search in Archive | |
| 22 | WP42 Own name and app palettes | |
| | **Later** | |
| 23 | WP18, then WP20 | |
| 24 | WP27 to WP30 | Workstation, as an optional part of Abadika |
| 25 | WP32 to WP35 | WP48 already covers a part of WP32 and WP35; trim them before they start |

### Lanes

One writer per lane at a time. Packages in different lanes may run together.

| Lane | Packages, in this order | Owns |
| --- | --- | --- |
| **A. Map** (main) | WP43, WP44, WP51, WP46, WP47, map part of WP49 | `src/ui2/constellation`, `living_map_commands.rs`; for WP51 also the shell routes, `src/ui2/memory` and the frame of the Archive page |
| **B. Context and writing** | WP45, WP21 ADR, WP48, WP22, WP23 | `integration-core` tools, `state-core`, the write part of the gateway, `extension` |
| **C. Connections and Settings** | WP13, WP37, WP38, WP40, WP42 | Connections and Settings pages, sharing start and stop |
| **D. Folders** | WP50, WP36, file part of WP49 | `document-core`, `document_scanner.rs`, Sources page |
| **E. Agent sessions** | WP19 (19a, then 19b and 19c together, then 19d), then WP41 | `archive-core` importers, `vault_archive.rs`, Archive page |
| **Probe** | WP39 | Nothing in the product |

### Waves

| Wave | Together | Starts when |
| --- | --- | --- |
| 1 | **WP43**, WP45, WP19 design note and 19a, WP50 then WP36, WP13 | Now |
| 2 | **WP44**, WP48, WP19b and 19c, WP37 | Each when its own "Waits for" is met |
| 3 | **WP51**, then **WP46**, WP22, WP19d, WP38, WP49 file part | The same |
| 4 | **WP47**, WP23, WP40, WP49 map part, WP41, WP42, WP26 | The same |

- **At most five packages at once.** There is one reviewer and one computer for the heavy tests. With fewer
  agents: WP43 first, then WP45, then WP19, then WP50 with WP36, and WP13.
- **If lane A is stuck, it gets the free agent.** A side package never delays the main sprint.
- **Where lanes meet.** `src-tauri/src/main.rs` gets registration lines only. WP43 and WP44 read chats and notes through new
  read-only modules, so they do not edit `vault_archive.rs` (lane E) or the note format (lane B). In `integration-core`, WP46 (its one
  tool) and WP47 (its signal) hand their part to lane B or merge after it. The second PR to merge rebases and
  runs its checks again.
- **WP50 touches two pages of other lanes.** Part b edits the backup dialog (lane C) and part c the import dialog (lane E). Each is a
  small PR of its own; the other lane rebases on it.
- **One change of the note format.** WP48 makes it for WP44, WP19 and WP49 too, so people get one migration, not four.
- **`dev` can ship on any day.** Half-built parts are not reachable in a normal build.

### The next large version

Fit to ship when WP43, WP44, WP45 and part a of WP46 are done, with the checks in the briefs. Whatever else is
finished in `dev` goes with it. WP50, WP36 and WP13 may ship earlier in a small version.

### What only the owner can do

1. Run the WP21 probe in the real web apps (`scripts/write-probe/RUNBOOK.id.md` on `dev`). WP22 waits for it.
2. Accept the write ADR, the ADR for own code (WP46 part b) and the choice in WP39.
3. Look at the running map before WP44 and WP46 are merged.
4. Call a release. [PR 332](https://github.com/abadikaapp/abadika/pull/332) (`dev` to `main`) waits for that; no wave waits for it.

Decided on 2027-01-01: web apps may read agent sessions like any other chat, once known secrets are masked (WP19).

## 4. Where the detail lives

| Packages | Detail |
| --- | --- |
| WP11 to WP15 | section 5 below and the Notion cards |
| WP19, WP43 to WP49, the WP21 ADR, WP22, WP23 | [the briefs of 2027-01-01](2027-01-01-briefs-living-constellation.md) |
| Look and motion of the map | [visual reference](../ui/evidence/living-constellation/README.md) with twelve pictures |
| Why it is designed this way | [design](2027-01-01-living-constellation-design.md) |
| WP13, WP36 to WP42, WP50 | scope in sections 5 and 6 below; checks in the briefs of 2027-01-01 |
| WP51 | scope and checks in section 6 below |
| WP16 | [PR 309](https://github.com/abadikaapp/abadika/pull/309), Constellation stage 1 plan |
| Security checks for WP22 and WP23 | [PR 270](https://github.com/abadikaapp/abadika/pull/270), `2026-12-22-release-2-remote-write-spec.md` |
| WP26 | PR 270, `2026-12-22-trust-gate-plan.md` |
| WP27 to WP30 | PR 270, `2026-12-07-release-3-5-roadmap-and-r3-spec.md` and its four briefs |
| WP32 to WP35 | PR 270, `2026-12-22-release-4-memory-spec.md` |
| the rest | the Notion card; WP18 and WP20 need a brief before work starts |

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

### WP50: long work keeps its status

Reported by the owner on 2027-01-01: index a folder, open another page, come back to Sources, and it says "Index
status is not known yet". Found by reading the code; not yet reproduced in a test.

**Cause.** The shell destroys a page when the owner leaves it (`src/ui2/shell/shell.ts`). Sources keeps "indexing", the
result and "paused" only in that page (`known` in `src/ui2/sources/page.ts`), and `list_document_roots` returns no index
information. The indexing itself goes on. What the owner sees afterwards is wrong in three ways:

- a finished folder looks as if it was never indexed, also after a restart of the app;
- a folder that is still being indexed offers **Index now** again, so the same work can be started twice;
- **Pause** is gone while the check every 5 minutes still runs.

**The same mistake in two more places.** Leave Settings during a backup and its result is never shown, **also when it
failed**. Leave Archive during an import and the progress, **Stop** and the result are gone while the import goes on.
**Rebuild search** does it right: the engine holds the status (`search_state.rs`) and the page asks for it. Copy that.

- **Rule.** Work that can take longer than a few seconds has its status in the engine. A page only shows it. Closing or
  leaving a page changes nothing about the work or what is known about it.
- **Part a, Sources.** One read command gives for each folder: never indexed, indexing, ready, incomplete or failed; the
  number of files and of skipped files; when it finished; and whether changes are being checked or paused. The last
  result survives a restart. A second start for a folder that is being indexed joins the first one.
- **Part b, backup.** Coming back shows that it runs, or how it ended. A failed backup stays visible until the owner has
  seen it. A second backup cannot start beside it.
- **Part c, import.** Coming back shows the progress and **Stop**, and afterwards the result.
- The status is kept with the rebuildable index, never in the raw archive, and adding it must not throw away the text
  that is already indexed (today a new `SCHEMA_VERSION` in `documents.rs` empties that index).
- After a lock the page says that changes are not being checked, because the check stops at every lock. Whether it
  should start again after unlock belongs to WP13.
- Folder names only, as today: no paths, IDs or raw errors on the page. Nothing about folders, backups or imports is
  readable before unlock.

Three small PRs, in this order. Locks: `folder-authority` for part a, `backup` for part b.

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
- Show progress, with the status from WP50. Use the WP31 job kernel if it fits without a new design.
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
| **Portal** | To be read from its documentation first; the owner asked for this test on 2027-01-01 | A relay may be run by strangers. No download or start without the owner's OK |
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
- Both are saved on this device and apply without a restart, also on the lock screen. **The map has its own looks (WP46)**;
  an app palette does not recolour it.
- Every palette passes WCAG AA contrast in an automated test.

`UI-PRINCIPLES.md` section 7 fixes one palette. The owner's request changes that; update the section in the same
PR. Components still use tokens only.

### WP51: one Memory page

Owner decision, 2027-01-02. Archive, Constellation and Memory show the same thing from three sides: the saved chats and the notes
made from them. They become one page with three tabs. The sidebar goes from seven destinations to five: **Home, Memory, Sources,
Connections, Settings**.

Four small pull requests, in this order: **part a, one page frame**; **part b, one spacing system**; **part c, the Memory page**, which is
built with both; then **part d, trackpad control on the map**.

**Part a: one page frame** (owner, 2027-01-02: pages have different container sizes, which looks unprofessional)

What the code does today (`dev`, 2027-01-02):

| Page | Container |
| --- | --- |
| Home, Memory, Sources, Connections, Archive list | 880 px, centred |
| Settings, Memory detail | 720 px, placed at the left inside the 880 px, so the right side looks empty |
| Archive reader | 720 px, centred, so its left edge differs from the list it was opened from |
| Constellation | full width, with smaller padding and gaps than every other page |

- **One shared frame for every page**, in one place in the shell: the same outer width, the same left and right edge, the same padding, and the same
  distance between title, controls and content. A page sets no outer width, margin or padding of its own.
- The page title and its first row start at the same point on every page and every tab. Nothing jumps when the owner changes page, also not when a
  scrollbar appears.
- Long reading text may keep a shorter line **inside** the frame, starting at the frame's left edge. Cards, lists and setting rows fill the frame.
- **The map's drawing area is the only exception** and may use the full width (owner decision, 2026-12-25). Its title, tabs and controls follow the frame.
- The same kind of part looks the same everywhere: page head, section title, card, list row, empty state, loading and error. Only parts of the
  catalog in `ui-kit`; duplicates in page CSS are removed.
- Loading, empty, error and full states of one page keep the same frame. Dialogs, the side card and the lock screen keep their own sizes.
- `UI-PRINCIPLES.md` section "Page width" changes in the same PR. Existing tokens only, no new size. No change of function, text or data.

**Part b: one spacing system** (owner, 2027-01-02: the padding and margin of every component must follow solid UI/UX rules)

What the code does today: every value already comes from the scale (4, 8, 12, 16, 24, 32, 48), but each place picks its own. There are 22 different
padding combinations and 15 different margins. Nothing says which distance belongs to which part.

Rules:

1. **Related things are closer.** The space inside a group is always smaller than the space around it: label to field < field to field < group to group <
   section to section. A title is closer to its own content than to what stands above it.
2. **The parent sets the distance.** Components have no outer margin; the container spaces them with `gap`. Space inside a component is its `padding`.
3. **One role, one distance.** The table holds for every page. The same component never has two paddings because it stands on another page.
4. **Left edges line up.** Text in a card, a row and a banner of one list starts on one line.
5. **Easy to hit.** Controls are 36 px high, small ones 32 px, with at least 8 px between neighbours.
6. **Denser is a choice for the whole window**, not for one page: narrow windows use the narrow column of the table.

| Role | Wide and laptop | Narrow |
| --- | --- | --- |
| Page edge: top and bottom / sides | 32 / 24 | 16 / 16 |
| Section to section | 24 | 24 |
| Section title to its content | 12 | 12 |
| Title to the line of text under it | 4 | 4 |
| Card, side card: inside | 16 | 16 |
| Card to card, and the parts inside a card | 12 | 12 |
| List row, banner: top and bottom / sides | 12 / 16 | 12 / 16 |
| Label to field / field to field | 4 / 16 | 4 / 16 |
| Button, input: top and bottom / sides | 8 / 12 | 8 / 12 |
| Small button / chip: top and bottom / sides | 4 / 8 and 4 / 12 | the same |
| Button to button, icon to text | 8 | 8 |
| Dialog: inside / between its parts | 24 / 16 | 16 / 16 |
| Empty state: top and bottom / sides | 32 / 16 | 32 / 16 |

- The table starts from the values the shared components have today. The implementor first lists every padding, margin and gap with its role, and marks what
  differs. A role the table does not know goes into the PR ledger as a question, not as a new value.
- Each role becomes a named token that points to the existing scale. No new size.
- The map's drawing area, chat bubbles and code blocks in the reader keep their own inside spacing; everything around them follows the table.
- The table and rules go into `UI-PRINCIPLES.md` in the same PR. No change of function, text, colour or data.

**Part c: the Memory page**

| Tab | Content |
| --- | --- |
| **The map**, under the name the owner chose (Constellation by default) | The living map of WP43 and WP44, with Review |
| **Notes** (Catatan) | Today's Memory page. Topics, Projects and People become filters, so there are no tabs inside a tab |
| **Archive** (Arsip) | Today's Archive page with the original chats, import and the reader |

- **One search field and one topic filter** for the three tabs. They stay when the tab changes.
- **The selection comes along.** From a point on the map the owner opens its notes or its chat, and from a note or chat its point on the map.
- The last tab is remembered on this device. The first time, the map opens.
- **A saved chat and a note written by an AI stay clearly different** in words and labels, also in shared search results.
- Old addresses (`/archive`, `/archive/chat`, `/constellation`, `/memory/detail`), links from Home, global search, Connections and **Show full
  chat** open the right tab. Back returns to where the owner was. No content, title or search text in the address.
- Hidden tabs do no work: the map stops and frees its graphics memory. Everything is wiped on lock, as today.
- `UI-PRINCIPLES.md` (sections 2 to 7 and the word list), the placement matrix and the in-app texts change in the same PR. The HTML guide is not edited;
  the ledger names this decision as the reason for the difference.
- No change to stored data, commands or MCP tools. The full search with app, date and writer is WP41 and uses this search field.

**Part d: trackpad control on the map** (owner, 2027-01-02, after trying WP44 with their own archive: the map treats a trackpad as a mouse and pinching does
not zoom. Put in a package, not built now)

| Input | Result |
| --- | --- |
| Pinch on a trackpad | Zoom around the pointer, at a speed that follows the fingers |
| Two-finger swipe on a trackpad | Moves the map in both directions |
| Mouse wheel, also with Ctrl | Zoom, as today |
| Drag, click, keyboard | Unchanged |

- Cause in the code: `onWheel` in `living/engine.ts` turns every wheel event into a zoom and ignores `deltaX`, `ctrlKey` and `deltaMode`.
- The app tells a trackpad from a mouse wheel without a setting, in one small tested function. It decides once per gesture, so a swipe never turns into a zoom.
- **Check first:** the app shell turns WebView2's own pinch zoom off. Prove in the packaged app that the page still gets the pinch events. The page itself never zooms.

**Done when**

- [ ] Part d: tests cover a mouse wheel, a pinch, a swipe and a pause between gestures; a mouse wheel zooms exactly as before.
- [ ] Part d: the owner has tried pinch and swipe on their own trackpad in the packaged app.
- [ ] Part a: a browser test measures every page and both detail pages at wide, laptop and narrow: the left edge, right edge and title position are equal
  within 1 px, with and without a scrollbar. Only the map's drawing area is exempt.
- [ ] Part a: a repository check fails when page CSS sets its own outer width again.
- [ ] Part b: every padding, margin and gap in `src/ui2` uses a role token; a repository check fails otherwise. The list of exceptions is in the PR and short.
- [ ] Part b: a browser test measures every shared component on every page where it is used: the same inside space everywhere, and group spacing always larger than
  the spacing inside the group.
- [ ] Part b: with text at 200% and with the longest Indonesian texts nothing overlaps or is cut off.
- [ ] Parts a and b: one sheet with all pages side by side, before and after, light and dark. The owner has approved it.
- [ ] A test opens every old address and every link between the pages and lands on the right tab and item.
- [ ] Choose a topic on the map, open Notes, then Archive: the same filter in all three, and it can be cleared in one click.
- [ ] Every function of the three old pages is still there, listed one by one in the PR (import, export, forget, Review, private chats and so on).
- [ ] Switching tabs with 9,000 chats shows the tab within 300 ms, p95, and the map within 1 s (*target*), in the packaged app.
- [ ] Keyboard and screen reader: tabs follow the pattern of the catalog, and focus is not lost.
- [ ] Pictures in light and dark, English and Indonesian, wide, laptop and narrow. The owner has tried it.

**Waits for** WP44. **Review:** IR. **Lock:** `src/ui2/shell`, the CSS of every page (parts a and b), `src/ui2/memory`, `src/ui2/constellation`, `ui-archive`. While it runs, nobody else
edits the Archive page; WP19 P7 and WP50 part c merge before it or after it.

## 7. What can start

WP43, WP45, WP50, WP13 and the WP19 design note can start now; WP36 follows part a of WP50. WP39 can start with reading and a test plan;
running a tunnel program needs the owner's OK. Everything else follows the "Waits for" column.

WP18, WP20, WP26 to WP30 and WP32 to WP35 keep the specs named in section 4. They get a strict brief like the
others when they are next, because the packages before them will change the facts.
