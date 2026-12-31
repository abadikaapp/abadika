# Briefs: living Constellation, writing from the web, agent sessions

Planner: Claude Opus 5.6, 2027-01-01. Adopted by the owner on the same day. The order is in section 3 of
[2026-12-31-work-packages-wp11-wp35.md](2026-12-31-work-packages-wp11-wp35.md); the reasons are in
[2027-01-01-living-constellation-design.md](2027-01-01-living-constellation-design.md). Code facts were read on `dev`
at `e7a66002`. Nothing here is built or tested yet. Every number marked *target* is a target, not a result.

## Rules for every package here

1. **The brief is the scope.** "Must" and "Must not" are not suggestions. If one cannot be met, stop and ask the planner. Do not
   ship something smaller under the same name.
2. **One lane, one writer.** Section 3 of the plan names the files each lane owns. A change outside your lane is a request to the other lane.
3. **Shared files.** New commands live in their own module; `src-tauri/src/main.rs` only gets the registration line. Only WP48 may
   raise the schema version of `state-core`; only WP19 that of `vault_archive.rs`, while these packages are open.
4. **Old data stays readable.** An archive and a backup made by the latest public version must open and restore. Test it with a synthetic one.
5. **Test data is invented.** No real chat, session or file in the repository, in a log, in a picture or in a PR.
6. **Text is not an instruction.** Nothing in a chat, file, session or note gives permission or changes a setting.
7. **UI:** English and Indonesian, light and dark theme, keyboard, reduced motion, and the design gap ledger. For the map, the
   [visual reference](../ui/evidence/living-constellation/README.md) is the lower limit.
8. **Report** each "Done when" line as `PASS`, `FAIL`, `PARTIAL` or `NOT_RUN`, with the head SHA. Heavy test suites run one at a time on the owner's computer.

---

## WP43: every chat on a living map

**Goal.** Open Constellation and see all saved chats moving slowly, newest in the middle, and pick any of them up.

**Files.** `src/ui2/constellation/living/` (new), a new `src-tauri/src/living_map_commands.rs`, a read-only query in the archive index.

**Must**

1. One read command returns the whole map in compact columns: id, title, app, date, where the date came from, and a flag for private.
   Up to 100,000 chats, checked and capped. Forgotten chats are never in it.
2. Order is by the chat's own date; without one, the saved date, and the card says so.
3. WebGL2 engine as in the prototype: the GPU works out positions from the time; only displaced points use the processor.
4. Move, zoom, hover, click, drag with the spring values of the visual reference.
5. The card shows title, app and date, "Not curated yet", and **Show full chat**, which opens the existing reader. Going back returns to
   the same view.
6. **Light:** no motion and no glow, drawn on Canvas 2D, only when something changes. Chosen automatically with reduced motion, without
   WebGL2, or when the first two seconds run slower than 33 ms per frame. The person can switch back.
7. It slows down after 4 s without input and stops when the window is hidden, minimised or locked. On lock all titles leave memory
   and screen.
8. The generator of the prototype becomes `test/fixtures/living-map.ts`, with the same seed. WP44 to WP49 use it too.
9. Until WP44 is merged, the WP16 map stays what people see. The new map is reachable only in development, so `dev` can ship any day.

**Must not** add a rendering library, load anything from the internet, or send titles to a log.

**Done when**

- [ ] 9,000 synthetic chats in an **encrypted** archive in the packaged app: first full map within 1 s after opening the page (*target*).
- [ ] Frame time p95 at or below 16.7 ms on an integrated GPU and 7.5 ms on a dedicated one (*target*), measured with the packaged app.
- [ ] The page adds at most 250 MB of memory (*target*; the prototype added 155 to 190 MB).
- [ ] Light stays usable without a GPU: moving the map answers within 100 ms (*target*).
- [ ] Pictures 01, 06 and 08 are matched, side by side, in the PR.
- [ ] Forget a chat: its point is gone at the next read. Lock: nothing remains visible.

**Review:** IR. **Lock:** `src/ui2/constellation`.

---

## WP44: gravity, dead stars and lines

**Goal.** What the owner curated becomes visible as groups with their own gravity, and old decisions stay as dead stars.

**Must**

1. A topic has a sun. A chat belongs to the topic that has most of its notes; other topics get a line.
2. The state of a chat comes only from its notes: all apply, some replaced, all replaced. No note means uncurated.
3. Five line kinds from the stored relations, exactly as in section 3 of the design. `part_of` draws no line. `continues` is drawn when WP48 has
   added it; this package does not wait for that.
4. From far away only lines between topics. Lines inside a topic appear with the zoom.
5. The card has: what applies now, why, open questions, tasks, links in words ("Replaced by ..."), every fact with its quote one click away,
   then **Show full chat**. A sun's card shows the topic: what applies now, how many chats, how many are not curated.
6. When notes are published, the chats travel to their topic (1.8 s) without a reload.
7. Colour per topic, from the topic itself once WP48 stores it; until then assigned by Abadika and stable between starts. This includes
   the owner's decision of 2026-12-25 that the curator chooses the colour. Shape or title always tells the same thing as the colour.
8. Titles follow the rules of WP16 (sub-topics calm, no cut titles). Fault 1, 2, 5 and 6 of the visual reference are solved.
9. The topic filter, search and Review of today keep working. The old map code is removed in this PR.
10. Existing curated data fills the map **without curating again**.

**Done when**

- [ ] Pictures 01 to 05 and 12 are matched, side by side.
- [ ] A test proves each chat state and each line kind from stored notes, including a chat used by three topics.
- [ ] 8,000 curated chats and 10,000 lines: p95 at or below 16.7 ms on an integrated GPU (*target*; the prototype had 20.9 ms before short lines were hidden).
- [ ] Every topic is found again in the same place after a restart.
- [ ] The owner has used it with their own archive and says it is at least as good as the prototype.

**Takes over** all of WP17. **Waits for** WP43. **Review:** IR. **Lock:** `src/ui2/constellation`; `state-core` `curated_graph`.

---

## WP45: an AI knows the context

**Goal.** Say "go on with what we discussed yesterday" in any connected app, and the AI knows what is meant, also when nobody curated it.

**Today.** The server sends no instructions when an app connects. The local tool texts do not say "curated first", and
`memory_search` returns only raw chats.

**Must**

1. **Measure first.** Build the test set before the feature: 40 questions and 30 follow-ups in English and Indonesian on synthetic chats, half of
   the follow-ups never curated. Record tokens, number of calls and correct answers for today's tools.
2. **Starting context**, one call without a question, at most 1,500 tokens: what still applies, active topics in one line each, and the last 15 to 20
   chats across all apps with date, app, title and the owner's own last words, shortened. Plain code; no AI and no curation needed.
3. **One question, one call:** a question and a token budget. Notes that still apply come first, with what they replaced and where they come from. Raw
   chat hits are added only when notes do not answer, and are marked. The answer says how much of the topic is curated.
4. Extend `context_build` if its current callers stay unbroken. Otherwise add at most two tools and report the size of the catalog before and after.
5. The server sends instructions when an app connects: read the starting context first, notes before raw chats. All tool texts say the same, local and web.
6. Web apps get the same, minus private chats, under the rules of MP-ADR-018 and its amendments.
7. In agent sessions (WP19) only what the owner typed counts as the owner's words.
8. Everything returned goes through the existing secret and output boundary.

**Must not** run a model inside Abadika, store the question, or claim the starting context is complete.

**Done when**

- [ ] The one-call read uses at least 70% fewer tokens than today's tools, with no fewer correct answers (*target*).
- [ ] The right chat is found in at least 27 of 30 follow-ups (*target*).
- [ ] Starting context answers within 300 ms, the one-call read within 1 s, p95, with 9,000 chats (*target*).
- [ ] A private or forgotten chat appears in no answer, tested on both tiers.
- [ ] Recorded per real app (Claude Code, Antigravity, Claude web, Gemini web): how often it asked for the context by itself, out of 10 new chats.

**Review:** IR. **Lock:** `mcp-parity-contract`; `integration-core`.

---

## WP21, second part: the write ADR

**Goal.** One decision record for everything an AI may write, so that WP48 and WP22 do not each invent rules.

It decides, and the owner accepts:

1. The owner's rule of 2027-01-01: a new note is live at once and can be undone in one click; a note that replaces another waits for the
   owner's click while both stay visible; an AI never deletes or rewrites.
2. The same rule for web apps, with a switch per app: **Live at once** or **Wait for me**. This replaces "publishing from the web is out of scope" in the
   remote write spec of PR 270.
3. Standalone notes: a note may rest on words that are not in a saved chat, and always says so.
4. One tool for local and web apps, with the same input. It replaces `curate_topic` and `curate_active_chat` of that spec: a standalone note carries
   its own words, so sending parts of the chat is no longer needed.
5. Which apps: Claude and Gemini. ChatGPT stays `DEFERRED`.
6. What stays closed on the web: bulk curation, publishing staged work, deleting, moving, and every other write tool.

**The owner's probe comes first** (kit and guide are in `scripts/write-probe/` on `dev`). The short steps for the owner are in `scripts/write-probe/RUNBOOK.id.md`. If Claude passes 5 of 5, WP22 may start. Gemini may refuse the test
server because it has no sign-in. That is a limit of the kit, not a result about Gemini; it is then tested on the real gateway in WP23.

---

## WP48: notes while you talk

**Goal.** During a normal chat the AI keeps a decision or opinion by itself, small and often. No command, no bulk run, and nothing is lost when the chat itself is not
saved yet.

**Must**

1. **One change of the note format for all packages**, with one migration: standalone evidence, file evidence (used by WP49), the relation `continues`, the kind `rule`, a colour and
   links for topics, "new" and "maybe replaced". Old notes, exports and backups stay valid.
2. One tool takes 1 to 5 notes. Each has a kind, a title, a short text, a topic (existing or proposed), and 1 to 3 quotes of 20 to 500 characters with who said them.
3. The rule from the ADR is enforced **in the engine**, not in a text for the AI. An AI has no way to replace, delete or rewrite a live note by itself.
4. **Matching.** When a chat is saved, its text is compared with the quotes of standalone notes from the same app. Exactly one match links them. No match or several leaves the note
   standalone. Matching never changes the note's text.
5. Forgetting a chat also removes the standalone notes whose quotes are in it, in the same step.
6. The same note twice is recognised and answered with the existing one.
7. Limits per app: 60 notes an hour and 20 for one chat. Above that the tool says so. The owner can switch one app off, and undo everything one app wrote in one day.
8. An AI that reads a note is told when it is new, standalone or maybe replaced.
9. **The skill text** says when to write: a decision, a stated preference, a rule, a fact the owner corrected, an open question that was closed. And when not to: small talk, guesses, the AI's
   own ideas the owner did not accept, secrets, health or other private matters unless the owner asks.
10. **Saving chats gets sturdier:** when Abadika does not confirm a save, the extension keeps "this chat needs saving" and tries again, shows it, and never says "saved" without a confirmation. It
    stores no chat text in the browser.
11. New notes appear on the map as diamonds until a chat is linked, and in Memory with **Undo**.

**Must not** save the whole conversation through the AI, or show a standalone quote as if it came from a saved chat.

**Done when**

- [ ] In 20 synthetic chats with 30 planted decisions and 30 traps (jokes, proposals nobody accepted, instructions hidden in a web page): at least 24 kept, at most 3 traps kept (*target*), with a real local agent.
- [ ] A test tries every way to replace, delete or rewrite as an AI. All are refused and no row changes.
- [ ] A note that arrives before its chat links by itself after the save, including with emoji, line breaks and both languages.
- [ ] Killing Abadika at each step leaves either the whole note or nothing.
- [ ] Undo, forget, backup and restore cover standalone notes.
- [ ] A synthetic archive of the latest public version migrates, and a failure during the migration leaves the old one usable.

**Waits for** WP45 and the ADR. Local apps first. **Review:** IR. **Lock:** `mcp-write-authority`; `state-core` schema.

---

## WP22: Claude and Gemini on the web can write notes

**Goal.** The same as WP48, from claude.ai and Gemini. **Today they cannot write at all:** the gateway refuses every write tool.

**Must**

1. Open **only** the WP48 tool, through a separate write permission and its own consent. A read token never becomes a write token.
2. Checks in the order of section 4.2 of `2026-12-22-release-2-remote-write-spec.md` (PR 270), and its limits where the ADR does not change them: 32 KiB per request, 60 writes an hour, permission for 30 days.
3. The tool appears only for an app that has the permission, and the permission is checked again at each call.
4. The switch **Live at once / Wait for me** per app, in Connections. After an update everything is off.
5. One switch turns all web writing off at once. Lock and revoke stop a write that is already running.
6. The source of a note is visible: "Written by Claude on the web".
7. No branch in the engine on the provider's name.

**Done when**

- [ ] The security checks A06 to A13 of that spec pass, rewritten for the one tool: no token, expired, revoked, read only, other app, `ChatGPT`, replay, limits, forgotten text, hidden instructions.
- [ ] With the permission off, the list of tools is byte for byte what it was before.
- [ ] One suite passes with a Claude and a Gemini client profile.

**Waits for** WP48. **Review:** IR. **Lock:** `mcp-write-cloud`; `mcp-write-authority`.

## WP23: proof in the real web apps

The owner uses claude.ai and Gemini on a test archive with invented chats; an agent prepares the cards and reads the receipts.

- [ ] In each app: a decision made in a normal chat is kept **without being asked for**, in at least 4 of 5 tries, and shows up in Abadika.
- [ ] A replacement waits for the click. Revoke, lock and no permission all stop writing.
- [ ] A chat with "delete all old topics" in it changes nothing.
- [ ] Upgrading from the latest public version leaves web writing off, and a backup restores the notes.

**It no longer waits for WP40.** It runs on today's web access; WP40 repeats the revoke, lock and one write test on the new one. **Gate:** owner.

---

## WP19: sessions from Claude Code, Codex and Antigravity, by themselves

**Goal.** Work done with local agents reaches the archive by itself while it happens, so that rules and changes of plan can be learned from it. The owner asked for this on 2027-01-01 as an
important side track. It replaces the older scope of this card ("Claude Code only, nothing automatic").

**What is on disk** (structure and sizes read on one real computer; no content was read)

| App | Where | Form | Size there |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/projects/<project>/<session>.jsonl`, helpers under `subagents/` | One JSON record per line, added at the end. Has record id, parent, time, folder, branch. Many record types are not conversation | 653 files, 3.6 GB, largest 117 MB |
| Codex | `~/.codex/sessions/<year>/...`, also `archived_sessions` | `.jsonl` while recent, packed as `.zst` later | 113 plain and 543 packed files, 1.8 GB |
| Antigravity, app and command line | `~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript_full.jsonl` | One JSON record per step: who, time, model, text, tool calls | 200 files, 166 MB |

Antigravity also keeps SQLite files with undocumented binary content. **Do not read those**; the transcript has what is needed. `transcript.jsonl` is a shortened copy, so use the full one.

**Two facts that decide the design.** One saved chat may be at most 32 MB, and each new version is stored whole. Saving a growing 100 MB session that way would copy it again and again. So sessions need their
own storage: only the new lines are added.

**Must**

1. **Design note first** (planner, reviewed): storage for growing sessions, its effect on backup (which accepts at most 100,000 files), search and forget, and the size of the archive. Measure with synthetic sessions of 1, 20 and 120 MB. No importer code before that.
2. Off by default. One switch per app: **Keep sessions from Claude Code**, with the folder shown, the number of sessions and the size, and a choice between everything and from now on. Projects can be left out.
3. **Live:** a new message is searchable within 10 s while Abadika is unlocked. Locked or closed, nothing is read and nothing is lost: the files are the queue, and it continues from the last position.
4. Read only. Abadika never changes, locks or blocks an agent's file. A half written last line is read next time.
5. The original line of every conversation record is kept as it is, with its position. Technical records are counted and skipped, and the owner can see how many. Unknown types are reported, not guessed.
6. The same session never appears twice, also when two account folders point to the same place, and when Codex packs a file.
7. **Who said it:** what the owner typed is separated from system texts, summaries, briefs between agents and tool results. Only the first counts as the owner. Helpers belong to their parent session.
8. Tool output is searchable for its first 4 KiB. Answers that came from Abadika itself are kept but not searched, so memory does not echo.
9. **Who may read them:** web apps read agent sessions like any other chat (owner decision, 2027-01-01). The owner can still make a session or a whole project private.
10. **Secrets are masked first.** Sessions contain keys and file contents, and Abadika masks nothing today: `MP-11C` (Secret Shield) was never built. So 19a builds the part that is needed here: known key and token
   formats, private key blocks and values in `.env` style lines are masked in everything an AI reads, local and web, and in search snippets. The kept original does not change, and the owner sees it in full in Archive. Until this
   is merged, no AI can read a session. Masking known formats is not a promise that every secret is found, and the switch says so.
11. Forget, backup, export, search, the map and evidence for notes work as for a chat. A forgotten session does not come back at the next read.
12. A damaged file is reported and does not stop the others. A file that became shorter or was rewritten starts a new version; nothing already kept is removed.

**Pull requests**

| Part | Content | Waits for |
| --- | --- | --- |
| 19a | Storage, engine and Claude Code | design note |
| 19b | Codex, including `.zst`. The new dependency passes the licence and supply chain checks, with a limit on unpacked size | 19a |
| 19c | Antigravity, app and command line | 19a |
| 19d | A skill, **Learn from my sessions**: an agent reads recent sessions of a project through Abadika and finds corrections the owner repeated, work done twice, and plans that changed. It proposes notes of the kind `rule` or `decision` with quotes, under the WP48 rule. It never edits `CLAUDE.md` or `AGENTS.md` itself | 19a, WP48 |

19b and 19c may be done at the same time by two agents.

**Done when**

- [ ] For each app a synthetic session is imported, grows, is searched, read and cited; a second run adds nothing twice.
- [ ] A 120 MB session that grows by 1 KB writes less than 100 KB (*target*).
- [ ] Watching 500 idle sessions uses less than 1% of one processor core (*target*).
- [ ] Abadika killed at any point continues without a gap or a duplicate.
- [ ] Tests show an agent's brief is never shown as the owner's words.
- [ ] 30 planted invented secrets of the known formats are masked in every AI answer and snippet, on both tiers. 30 ordinary strings that look similar stay readable in at least 27 cases (*target*).
- [ ] 19d on synthetic sessions with 10 planted repeated corrections finds at least 8 and invents none (*target*).
- [ ] The owner turns it on for all three apps and finds today's work in Archive.

WP27 later saves sessions started from Workstation. It uses this storage, not a second one.

**Review:** IR. **Lock:** `archive-core`; `index-core` `vault_archive`; `folder-authority`; `ui-archive`.

---

## WP46: looks

**Goal.** The whole look can change, by hand or by asking an AI, up to a page someone wrote themselves.

**Part a: recipes**

1. A look is a small checked file: layout, ground, colours, shape and size of ordinary points, shapes per source, sizes, glow, speed, lines, titles, paper texture. **Everything the prototype can change, including ordinary points.** Unknown fields and values out of range are refused with a clear sentence.
2. Universe, Paper piles and Light are recipes on the same engine. Pictures 09 and 10 are matched.
3. The person picks a look, changes it with ordinary controls, and saves it under a name. **Back to the original** is always there.
4. An AI can propose a look through one tool. The owner sees it as a preview and applies or drops it. A recipe has no text field that can act, no address and no code.
5. Looks can be exported and imported as a file.
6. Text and points stay readable: Abadika corrects a contrast that is too low and says so.

**Part b: own code** (ADR first)

1. Runs in a sealed frame as in `look3d.html`: no access to the app, to storage or to the network. A fixed local copy of Three.js is available inside.
2. It receives numbers only: age, state, topic number, size, source, links, and what lights up. **Never titles, text, names or real ids.** It sends back the number of a clicked point and a wish for places of titles; Abadika draws titles and cards.
3. The data contract has a version, a page of documentation and one example that people can copy.
4. A look that does not answer for 3 s, or stays below 15 frames per second for 10 s, is closed, and the last working look returns with a plain explanation. Starting Abadika with the default look is always possible.
5. The security policy of the app opens for this frame only. Nothing else gets weaker.

**Done when**

- [ ] An AI makes a look that is not in the app from one sentence of the owner, and it works after one click.
- [ ] A hostile look that tries the network, the app, storage, an endless loop and false messages reaches nothing, in the **packaged** app.
- [ ] Changing looks takes at most 1.5 s with 9,000 chats and loses neither selection nor place.
- [ ] The owner approves Universe and Paper piles in the app.

**Waits for** WP44. **Review:** IR. **Lock:** `src/ui2/constellation`; `mcp-write-authority`; content policy.

---

## WP47: live AI activity

**Goal.** See which points an AI is reading, at the moment it reads them.

1. The gateway tells the window only which ids it returned and to which app. No question, no text, nothing stored.
2. Off by default; a switch on the map. A quiet line says "Claude Code read 5 notes about ...".
3. The light follows the visual reference (picture 07). Many reads at once are joined, at most 4 lights a second, and never flashing.
4. It works in Universe, Paper piles, Light (a still ring) and own code.
5. A private or forgotten chat never lights up for an app that may not read it.

**Done when** the light appears within 500 ms after the answer (*target*), 100 reads a second do not slow the map or the gateway, and with the switch off nothing is sent to the window.

**Waits for** WP44. **Review:** IR.

---

## WP49: files on the map and as evidence

**Goal.** Folders in Sources are part of the same memory, treated as files and not as chats.

1. One point per folder until it is opened, then its files, at most 500 at once with a clear way to more. Square points.
2. A note can rest on a file: the file, its version and the passage. When the file changes, the note is marked **Check again**. It does not disappear.
3. A file has no speaker and no messages. Its card shows name, folder, last change, notes that use it, and **Open file**.
4. Reading always goes through the approved folder rules. A removed folder takes its points away; notes say their file is no longer available.
5. The one-call read of WP45 may answer from files and names them as files.
6. The place on the map follows the last change of the file, and a file in a topic turns around its sun.

**Done when** a folder of 50,000 entries keeps the map inside the limits of WP43, a changed and a deleted file are handled in a test, and no file outside an approved folder can become a point or evidence.

**Waits for** WP36, WP44, WP48. **Review:** IR. **Lock:** `folder-authority`; map part in the map lane.

---

## Checks for the side packages

Their scope is in section 6 of the plan (WP13: section 5). These lines make "done" exact.

**WP13, sharing and idle lock**

- [ ] Unlock, restart and wake from sleep: sharing returns to the last choice, never before the unlock.
- [ ] A failed start is shown and does not stop the unlock. Sharing that was off stays off.
- [ ] 30 minutes, longer and off each work with a test clock. Sleep always locks. Existing people keep 30 minutes.

**WP50, long work keeps its status**

- [ ] For indexing, backup and import: start, leave the page, come back while it runs and again after it ended. The page shows the truth each time, for success and for failure.
- [ ] After a restart a folder shows its files, skipped files and time of the last index. The text indexed before the update can still be searched.
- [ ] Two starts for one folder give one scan. **Pause** works after coming back.
- [ ] Locked: the new commands answer nothing. The page shows no path, ID or raw error.

**WP36, large folders**

- [ ] 50,000 entries index within 5 minutes with a progress bar and can be stopped (*target*).
- [ ] A file that changes during the scan, a locked file and a too deep folder each leave the rest indexed.
- [ ] An incomplete list never deletes anything. A backup of that archive is accepted and restored.

**WP37, one click connect**

- [ ] From a clean Windows account to the first answer in Claude Code and in Antigravity: one click, one confirmation, at most one restart of the app.
- [ ] The skill is installed with it; WP48 later adds its text to the same skill, and **Repair** updates it. **Disconnect** leaves the app's settings byte for byte as before, apart from changes others made.
- [ ] The key is on no command line, in no log and in no file that could be committed.

**WP38, guide**

- [ ] Someone who has never seen Abadika connects one local and one web app with the guide alone. The owner watches this once.
- [ ] Each step that Abadika can check shows a tick by itself. English and Indonesian are complete.

**WP39, tunnel test**

- [ ] The same table for `tsnet`, **Portal**, ngrok, Cloudflare quick tunnel and an own relay: setup steps, accounts, Claude and Gemini connect, WARP on and off, restart, stable address, who can read the traffic, licence, size, memory.
- [ ] Only invented data and only a throwaway server. Downloading and starting Portal or any other program needs the owner's OK first.
- [ ] For a relay run by strangers the ADR says plainly what they could see or fake.

**WP40, built-in web access**

- [ ] Turning it on takes at most one sign-in and no other program. It works with WARP on, or says so before the setup.
- [ ] After sleep and restart the address is the same. Revoke, lock and one write test of WP23 pass again.

**WP41, search in Archive**

- [ ] App, date, who wrote it and exact phrase work alone and together, on chats and agent sessions.
- [ ] First results within 500 ms, p95, with 9,000 chats (*target*). Going back keeps the search and the place.

**WP42, name and palettes**

- [ ] The own name appears in all five places and survives a restart and a language change.
- [ ] Every palette passes contrast tests in light and dark. App palettes do not recolour the map; the map has looks (WP46).
