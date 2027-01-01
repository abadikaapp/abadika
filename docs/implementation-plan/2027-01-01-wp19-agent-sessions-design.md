# WP19 design note: sessions from Claude Code, Codex and Antigravity

**Status: DRAFT.** Written by Claude Sonnet 5.6 on 2027-01-01 at the owner's request. Only a planner-class model may
write a plan, so this is not binding until a planner adopts it and it is reviewed. No importer code before that.

Scope and "Done when" are in the WP19 brief (`2027-01-01-briefs-living-constellation.md`, PR 323). This note covers
what the brief asks for first: storage for growing sessions and its effect on backup, search, forget and size.

## 1. Facts that differ from the brief

| Brief says | Code on `dev` (`e7a66002`) | Effect |
| --- | --- | --- |
| "Abadika masks nothing today" (rule 10) | `integration-core/src/secret_shield.rs` (WP09) masks keys, tokens, private keys, secret assignments and private links, **for the cloud tier only** | 19a does not build masking. It applies the existing filter to **both tiers** for agent sessions, and tests the 30 planted secrets |
| Only WP48 raises the `state-core` schema | A private **project** needs a list somewhere | Keep the project list in the session store (section 2), not in `state-core` |

## 2. Storage

**Decision proposed: a separate store, not new tables in the chat catalog.**

- `sessions.sqlite3` beside the vault catalog, SQLCipher with a key derived from the vault key (as the job file does).
- Tables: `session` (key, app, native id, project, generation, state), `source_file` (file identity, read position,
  hash of the 4 KiB before it), `tail` (key, generation, line number, original line), `segment` (key, generation, first
  line, line count, object identity, SHA-256), `private_project`, `skipped` (type, count).
- **Segments:** when a session's tail reaches 4 MiB, those lines are gzipped (`flate2`, already a dependency) and
  written as one immutable encrypted object (new `ContentKind::AgentSegment`). The tail rows are removed in a
  transaction only after the object is on disk. A tail idle for 24 hours is sealed too.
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
differently; treat these as orders of magnitude. The 19a tests must measure again with the real store.

| Session | Lines | Gzip (4 MiB parts) | Ratio | Segments | Full-text index | Index time | Written for a 1 KB append |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 MB | 287 | 0.40 MB | 2.5 | 1 | 0.88 MB | 0.02 s | 16.5 KB |
| 20 MB | 6,319 | 7.86 MB | 2.5 | 5 | 18.4 MB | 0.23 s | 16.5 KB |
| 120 MB | 38,248 | 47.2 MB | 2.5 | 29 | 109.7 MB | 1.79 s | 16.5 KB |

- The write target (under 100 KB) has room.
- The owner's computer holds about 5.6 GB of sessions: about 1,400 segment files, far under the backup limit of 100,000.
- **Index size is the surprise:** about 0.9 bytes per byte of session here, because most lines are tool output and
  each keeps up to 4 KiB. For 5.6 GB that could be several GB. Proposed: show the size on the switch (the brief asks
  for it), default to **from now on**, and measure on real structure before choosing a smaller tool-output cap.

## 4. Reading the files

- Turning a switch on approves that app's session folder through the existing approved-root flow: handle-relative
  reads, no reparse points, no hardlinks, root identity checked. The folder shown is the resolved one, so two account
  folders that point to one place are one root.
- **Polling, no new dependency:** stat files changed in the last day every 2 s; walk the folders every 60 s.
- Only complete lines (up to the last newline) are consumed. The read position moves in the same transaction as the
  lines, so a kill gives neither a gap nor a duplicate.
- Smaller file, or a different hash before the position: a **new generation**. Nothing kept is removed.
- A session is identified by app plus the id inside the records, never by path. A `.zst` copy of a kept `.jsonl`
  session therefore adds nothing.
- Reading runs only under the unlock lease, stops on Lock, and **must not count as use** (`note_use`), or a working
  agent would keep the idle lock open for ever.

## 5. Who said it

Each adapter gives every record one class: `owner`, `assistant`, `tool`, `system`, `summary`, `agent_brief`,
`technical`. Only `owner` counts as the owner's words. A type the adapter does not know is counted and reported, and is
never `owner`. Helpers carry their parent's session key.

## 6. Search, privacy, forget, backup

- **Search** stays in the existing derived index, rebuildable from the store. Source id from app and session id.
  A citation is (session, generation, line, part) plus the line's SHA-256, so it stays valid while the session grows.
  Answers that came from Abadika are stored and not indexed.
- **Masking** runs on the whole message before snippets or windows are cut, on both tiers. Until it is merged, session
  sources are left out of every AI answer.
- **Private project:** a new session of a private project is put on the private list **before** its first line is
  indexed.
- **Forget** uses the existing source redaction. The forgotten list is checked before every read of a file. Order:
  record the forget, remove index chunks, tail rows and segments; repeat after a crash until nothing is left.
- **Backup** includes a consistent snapshot of `sessions.sqlite3` and the segment objects. The backup check must know
  the new kind, or it may refuse the objects (to verify first in 19a). A backup from the public version restores
  unchanged. A backup that holds sessions is **not** expected to restore in the old version.

## 7. Parts

19a is too large for one review. Proposed:

| Part | Content | Waits for |
| --- | --- | --- |
| 19a-1 | Store, segments, backup, restore, forget. Synthetic input only | this note |
| 19a-2 | Claude Code adapter, folder approval, live reading, switch | 19a-1 |
| 19a-3 | Search, masking on both tiers, private sessions and projects | 19a-2 |
| 19b, 19c, 19d | As in the brief | 19a-3 |

19a-1 touches `security-core` and backup: independent review.

## 8. Open for the planner

1. Separate store (proposed) or a new schema version of the chat catalog, which the brief reserves for WP19.
2. The 4 MiB segment and 24 h idle numbers.
3. Whether the private list has a size limit that many sessions would reach (not checked).
4. The exact record types of the three apps. No session content was read for this note; 19a needs a synthetic
   fixture per app built from their documented or observed structure.
