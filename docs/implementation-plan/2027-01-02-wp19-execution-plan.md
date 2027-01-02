# WP19 execution plan: who builds what, in which order

Planner: Claude Opus 5.6, 2027-01-02, at the owner's request. Nothing here is built.

Scope and "Done when" stay in the [WP19 brief](2027-01-01-briefs-living-constellation.md#wp19-sessions-from-claude-code-codex-and-antigravity-by-themselves).
Storage, identity and lock order stay in the [adopted design note](2027-01-01-wp19-agent-sessions-design.md). This file replaces
only the table in section 7 of that note: the same work in smaller pull requests, so that two agents can work without waiting for
each other. Code facts were read on `dev` at `690b6ce3`.

## 1. What is fixed

1. **No AI can read a session before masking is merged**, and no real file is read before the switch (P7). Every part may ship in `dev`.
2. The readers of the three formats are **pure**: bytes in, records out. They open no file, know no vault and write nothing. That makes
   them safe to build early and side by side.
3. `sessions.sqlite3` and its segments are authoritative. Losing one acknowledged line is a P0.
4. All fixtures are invented. An implementer never opens `~/.claude`, `~/.codex` or `~/.gemini` to look at real content.

## 2. Corrections and gaps found in the code

| Found | Where | Decision |
| --- | --- | --- |
| Masking exists, but only for web apps. A local read has no masking | `secret_shield.rs`; `lib.rs` masks only when `Disclosure::Remote` | P4 masks agent sessions on both tiers. Ordinary chats on the local tier stay as they are |
| The brief names `.env` style lines. Whether today's rules cover them all is not proven | `secret_shield.rs` | P4 starts with the 30 planted secrets and 30 look-alikes as a failing test, then adds only missing rules |
| **Every addition to the private list counts as a revocation** (`bump_policy`, `bump_web_apps`) | `state-core/src/private_chats.rs` | A private project with live sessions would do that for each new session. P4 first shows by test what a running web app notices. If it is cut off, adding a session that **no app could read before** must not count as a revocation. That change needs the reviewer's explicit approval |
| Backup knows its files from two separate lists | `DB_DOMAINS` in `index-core/src/vault_online_backup.rs`; `allowed` in `security-core/src/vault_backup.rs` | P1 changes both, with a test that fails when one list has a name the other lacks |
| Backup counts all objects together, at most 100,000 files and five levels | `vault_backup.rs` | P1 refuses to seal a new segment when that would pass the limit, keeps the lines in the tail and reports it. It never makes a backup fail |
| There is no `.zst` reader in the project | `Cargo.lock` | P8 compares a pure Rust decoder with the C library on licence, size and safety, and asks before adding either |
| The owner's disks were nearly full on 2027-01-02 | measured | The switch shows the needed space, starts with **From now on**, and pauses with a plain message below 5 GB free |

## 3. Pull requests

Complexity is the planner's estimate from 1 to 10. "IR" is an independent review of the exact head.

| PR | Content | Waits for | Files it owns | Complexity |
| --- | --- | --- | --- | :---: |
| **P1** | `ContentKind::AgentSegment`, `sessions.sqlite3`, append, sealing, recovery after a crash, both backup lists, restore | WP50 part b merged (same backup files) | `security-core` vault and backup, new `index-core/src/agent_sessions/` | 8 |
| **P2** | Claude Code reader: records, classes, helpers, unknown types, split lines | nothing | new `archive-core/src/agent_sessions/claude_code.rs` and the shared record type | 5 |
| **P3** | Forget across stores, generations, measurements with 1, 20 and 120 MB | P1 | `agent_sessions/`, `state-core` forget | 7 |
| **P4** | Index, masking on both tiers, private sessions and projects, Abadika's own answers left out | P2, P3, **WP45 merged** (same tools) | `integration-core`, `index-core` retrieval | 8 |
| **P5** | Paged read, streaming export, queries for Archive, the map (WP43) and recent owner lines (WP45) | P4, WP43 merged | `agent_sessions/` read side | 5 |
| **P6** | Folder approval and the watcher, tested against invented folders | P2, P3 | new `src-tauri/src/agent_sessions/`, `state-core/src/ntfs.rs` only if needed | 7 |
| **P7** | The switch, sizes, left-out and private projects, sessions in Archive. First part people can use | P4, P5, P6 | Connections and Archive pages, i18n | 6 |
| **P8** | Codex reader with `.zst`, then its switch | reader: P2. Switch: P7 | `codex.rs` | 5 |
| **P9** | Antigravity reader, then its switch | reader: P2. Switch: P7 | `antigravity.rs` | 4 |
| **P10** | Skill **Learn from my sessions** | P7, WP48 | the skill files | 5 |

P1, P3, P4 and P6 are the risky ones. They go one at a time through review, and nothing is stacked on an unreviewed P1.

## 4. Who can start when

| Step | Agent 1, storage and safety | Agent 2, readers and screens |
| --- | --- | --- |
| 1 | P1, after WP50 part b | P2, **can start now** |
| 2 | P3 | P8 reader, P9 reader |
| 3 | P4, after WP45 | P6 |
| 4 | P5 | P7 |
| 5 | fixes from the owner's test | switches of P8 and P9 |
| 6 | P10, after WP48 | |

The stronger agent takes the first column. The planner reviews every PR; no agent reviews its own or the other's work for the record.

## 5. Tests that decide

**P1**

- Kill the process after every step of append and seal (at least: before the object, after the object, before and after the
  database commit). Afterwards every acknowledged line exists exactly once.
- The object is on disk and synced before its tail rows disappear. A segment without a row is found and cleaned up, never the other way round.
- A 1.0.0 and a 1.0.1 backup restore unchanged. A backup with sessions restores with the same hash for every line.
- A 120 MB session that grows by 1 KB writes less than 100 KB, with real encryption (*target*).

**P2, P8, P9**

- Each reader has a contract file that lists the record types it knows and the class of each.
- For Claude Code, `tool_result`, `isMeta`, `isSidechain` and everything under `subagents/` is never `owner`.
- Broken JSON, a half line, invalid UTF-8, a 20 MB line, deep nesting and an unknown type give a count and never a crash.
- `.zst`: a small file that unpacks to gigabytes stops at the limit. The same session as `.jsonl` and `.zst` adds nothing twice.

**P3, P4**

- Forget, killed at each step and started again, leaves no line, segment, index row, title or count. The next read of the same file does not bring it back.
- 30 planted invented secrets are masked in search, snippet, fetch and every WP45 answer, local and web. At least 27 of 30 look-alikes stay readable (*target*).
- A secret that lies across a page, a snippet edge or two segments is masked too.
- A private session never appears to a web app, also not between its first line and its entry in the private list.

**P6**

- The file shrinks, is replaced, renamed, locked by its writer or appears through a second folder that points to the same place.
- Lock in the middle of a read: nothing more is read, and after unlock it continues without a gap or a duplicate.
- Reading never opens a file in a way that blocks the agent that writes it, and never keeps the idle lock open.
- 500 idle sessions use less than 1% of one core over 10 minutes (*target*).

**P7:** everything is off after an update. The owner turns on Claude Code with **From now on** and finds today's session in Archive.

## 6. Stop and ask

An implementer stops and writes to the planner when: a raw line cannot be kept byte for byte, a change to the chat catalog or the `state-core`
schema seems necessary, the private list needs another meaning, a new dependency is needed, or a target is missed by more than half.

## 7. Questions for the owner, before P7

1. May projects be private by default, with each one opened by the owner? The brief says web apps read sessions like any other chat; this plan follows the brief.
2. Is **From now on** the right default? Everything that was measured on the owner's computer was about 5.6 GB, and the search index could add several GB.
