# WP19 design note: sessions from Claude Code, Codex and Antigravity

**Status: DRAFT, waiting for re-review.** Written by Claude Sonnet 5.6 on 2027-01-01 at the owner's request and revised
with the planner decisions posted on PR 335 (reviewed head `2ab5cb63`). It binds only after that re-review and merge.
No importer code starts before then.

Scope and "Done when" are in the WP19 brief (`2027-01-01-briefs-living-constellation.md`, PR 323). This note covers
what the brief asks for first: storage for growing sessions and its effect on backup, search, forget and size.

## 1. Facts that differ from the brief

| Brief says | Code on `dev` (`e7a66002`) | Effect |
| --- | --- | --- |
| "Abadika masks nothing today" (rule 10) | `integration-core/src/secret_shield.rs` (WP09) masks keys, tokens, private keys, secret assignments and private links, **for the cloud tier only** | 19a does not build masking. It applies the existing filter to **both tiers** for agent sessions, and tests the 30 planted secrets |
| Only WP48 raises the `state-core` schema | A private **project** needs a list somewhere | Keep the project list in the session store (section 2), not in `state-core` |

## 2. Storage

**Decided: a separate store, not new tables in the chat catalog.** WP27 (Workstation) reuses it.

- `sessions.sqlite3` beside the vault catalog, SQLCipher with a key derived from the vault key under
  `sessions/sqlcipher/v1`. Unlike `jobs.sqlite3` it is **authoritative**, not disposable.
- Tables: `session` (key, app, native id, project, generation, state), `session_root` (approved folder identity),
  `source_file` (file identity, read position, hash of the 4 KiB before it), `tail` (key, generation, line number,
  original line), `segment` (key, generation, first line, line count, object identity, SHA-256), `excluded_project`,
  `private_project`, `abadika_tool_use` (key, tool use id), `skipped` (type, count).
- **Segments:** when a session's tail reaches 4 MiB, those lines are gzipped (`flate2`, already a dependency) and
  written as one immutable encrypted object (new `ContentKind::AgentSegment`). The tail rows are removed in a
  transaction only after the object is on disk. A tail of at least 256 KiB that has been idle for 1 hour is sealed too.
  Smaller tails stay, encrypted and backed up, in the database, so thousands of small helper logs do not become
  thousands of objects.
- A line longer than one segment is split into parts and joined again on read. The original bytes are kept.
- The chat catalog, its schema version and the 32 MB chat limit do not change.

Why: appending never rewrites kept data; live writes do not compete for the catalog's writer lock; a fault here cannot
damage saved chats. The price: forget, search and backup work across two stores and need the ordering rules below.

Rejected: one chat revision per change (copies 100 MB per message), and one object per line (breaks the backup file
limit).

**Owner decision, 2027-01-01:** keep a copy of the original lines (not read-in-place, and not a conversion to our
own format). New sessions appear by themselves: live while unlocked, and caught up after the next unlock.

## 3. Measured with synthetic sessions

Invented random words, Python 3.13, SQLite 3.50.4 **without encryption**. Real text will compress and index
differently; treat these as orders of magnitude. 19a-1 measures 1, 20 and 120 MB again with real SQLCipher, `flate2`
and the object framing.

| Session | Lines | Gzip (4 MiB parts) | Ratio | Segments | Full-text index | Index time | Written for a 1 KB append |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 MB | 287 | 0.40 MB | 2.5 | 1 | 0.88 MB | 0.02 s | 16.5 KB |
| 20 MB | 6,319 | 7.86 MB | 2.5 | 5 | 18.4 MB | 0.23 s | 16.5 KB |
| 120 MB | 38,248 | 47.2 MB | 2.5 | 29 | 109.7 MB | 1.79 s | 16.5 KB |

- The write target (under 100 KB) has room.
- The owner's computer holds about 5.6 GB of sessions: about 1,400 segment files, far under the backup limit of 100,000.
- **Index size is the surprise:** about 0.9 bytes per byte of session here, because most lines are tool output and
  each keeps up to 4 KiB. For 5.6 GB that could be several GB. The switch shows the folder size and defaults to
  **From now on**. The 4 KiB cap from the brief stays unless the owner approves a smaller one.

## 4. Reading the files

- Turning a switch on approves that app's session folder with the same handle-relative NTFS safety as other folders
  (`state-core/src/ntfs.rs`): verified root volume and file id, no reparse points or hardlinks inside. The folder shown
  is the resolved one, so two account folders that point to one place are one root.
- Session roots are kept in `sessions.sqlite3`, **not** in Sources: `~/.claude/projects` never appears there and is not
  indexed a second time by the document scanner.
- **Polling, no new dependency:** stat files changed in the last day every 2 s; walk the folders every 60 s. The watcher
  keeps (file id, modified time, size) in memory and does not open or hash an unchanged file. This is what the target
  of under 1% of one core for 500 idle sessions depends on.
- Only complete lines (up to the last newline) are consumed. The read position moves in the same transaction as the
  lines, so a kill gives neither a gap nor a duplicate.
- Smaller file, or a different hash before the position: a **new generation**. Nothing kept is removed.
- A session is identified by app plus the id inside the records, never by path. A `.zst` copy of a kept `.jsonl`
  session therefore adds nothing.
- Reading runs only under the unlock lease, stops on Lock, and **never calls `note_use`**, or a working agent would
  keep the idle lock open for ever.
- An **excluded** project is neither read nor stored. It uses no disk and no private-list entry.

## 5. Who said it

Each adapter gives every record one class: `owner`, `assistant`, `tool`, `system`, `summary`, `agent_brief`,
`technical`. Only `owner` counts as the owner's words. A type the adapter does not know is kept as its original line,
counted in `skipped`, shown in the counts and never `owner`. Helpers carry their parent's session key.

- Claude Code: a `type: "user"` record that carries `tool_result`, has `isMeta: true` or belongs to a helper
  (`subagents/`, `isSidechain: true`) is **never** `owner`.
- Each adapter has its own contract and synthetic fixtures (19a-3, 19b, 19c), with no real content.

**Abadika's own answers:** when a tool call's name is an Abadika tool, its id is kept in `abadika_tool_use`, so the
matching result is recognised even in a later segment. That result is stored as it is and left out of the search index.

## 6. Search, privacy, forget, backup

- **Source identity**, fixed in 19a-1: provider `claude_code`, `codex` or `antigravity`; namespace
  `abadika-agent-session-v1`; kind `agent_session`; key `SourceKey::External(native session id)`.
- **Search** stays in the existing derived index, rebuildable from the store. A citation is (session, generation, line,
  part) plus the line's SHA-256, so it stays valid while the session grows. `technical`, `system`, Abadika's own
  answers and base64 or binary blobs in tool output are not indexed; tool output is indexed for its first 4 KiB.
- **Masking** runs on the whole message before snippets or windows are cut, on both tiers. Until it is merged, session
  sources are left out of every AI answer.
- **Private session or project:** it is stored and searchable by the owner. Its source is added to the private list
  **before** its first line is indexed. The list is limited to `MAX_PRIVATE_SOURCES` (10,000,
  `state-core/src/private_chats.rs`). When adding hits the limit, the session is **not indexed** and the UI says so in
  plain words; it never falls back to public. History import and project switches add in batches.
- **Reading a large session:** paged reads (`offset`, `limit`) for Archive, so 120 MB never crosses the app boundary
  in one piece; streaming Markdown export; read-only queries for the summaries of Archive and WP43 and for the recent
  `owner` lines of WP45.
- **Forget** uses the existing source redaction. The forgotten list is checked before every read of a file. Order:
  record the forget, remove index chunks, tail rows and segments, remove the session's private-list row; repeat after a
  crash until nothing is left.
- **Lock order:** `VaultWriterFence::privacy`, then `VaultWriterFence::writer`, then `sessions.sqlite3` /
  `state.sqlite3` / `index.sqlite3`.
- **Backup** includes a consistent snapshot of `sessions.sqlite3` (added to `DB_DOMAINS` in
  `vault_online_backup.rs` and to the allowlist in `vault_backup.rs`) and the segment objects. The file is **optional on
  restore**, so a 1.0.0 backup restores unchanged. A backup that holds sessions is **not** expected to restore in the
  old version.

## 7. Parts

Masking, privacy and search come **before** live reading and the switch, so "no AI reads a session until secrets are
masked" holds by construction and `dev` can ship after every part.

| Part | Content | Waits for | Independent review |
| --- | --- | --- | --- |
| 19a-1 | `AgentSegment`, `sessions.sqlite3`, sealing, backup and restore, crash-safe forget with private-list cleanup, encrypted 1/20/120 MB measurements | this note | `security-core`, backup |
| 19a-2 | Masking on both tiers, index (4 KiB tool cap, own answers left out), private sessions and projects, paged read and export, WP43/WP45 queries | 19a-1 | `integration-core`, `index-core`, `mcp-parity-contract` |
| 19a-3 | Claude Code adapter with helpers, folder approval, live watcher, switch (EN/ID, light/dark, excluded and private projects, pictures) | 19a-2 | `archive-core`, `folder-authority`, `ui-archive` |
| 19b | Codex, including `.zst` (licence and supply-chain check, bounded streaming unpack) | 19a-3 | yes |
| 19c | Antigravity: `transcript_full.jsonl` only, never `transcript.jsonl` or the SQLite files | 19a-3 | yes |
| 19d | Skill **Learn from my sessions**: proposes `rule` and `decision` notes under WP48, never edits `CLAUDE.md` or `AGENTS.md` | 19a-3, WP48 | yes |
