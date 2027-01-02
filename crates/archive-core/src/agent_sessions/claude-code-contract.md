# Claude Code session reader contract (WP19 P2)

Pure byte-level contract implemented in `claude_code.rs`. No file, database, network, or clock access. Every JSON field is treated as optional; raw lines are preserved byte-for-byte via `raw_start..raw_end` and `raw_sha256` (exact SHA-256 of the raw bytes before trailing `\n`).

## Known record types and classes

| Record `type` | Condition | Assigned `RecordClass` |
| --- | --- | --- |
| `user` | `isCompactSummary: true` | `summary` (never `owner`) |
| `user` | `isMeta: true` | `system` (never `owner`) |
| `user` | `ctx.is_subagent == true`, `isSidechain: true`, or `agentId` present (and `tool_result` present) | `tool` (never `owner`) |
| `user` | `ctx.is_subagent == true`, `isSidechain: true`, or `agentId` present (no `tool_result`) | `agent_brief` (never `owner`) |
| `user` | `toolUseResult` present or any `message.content[]` block has `type: "tool_result"` | `tool` (never `owner`) |
| `user` | after trimming, text starts with `<[A-Za-z][A-Za-z0-9_-]*(>\|whitespace)` or `[Request interrupted by user`, OR contains any known program tag (`system-reminder`, `command-name`, `command-message`, `local-command-stdout`, `local-command-stderr`, `task-notification`, `bash-input`, `bash-stdout`, `ci-monitor-event`, `teammate-message`) anywhere with or without attributes (even mixed with owner text) | `system` (never `owner`) |
| `user` | `message.role` present and not `"user"` | `system` (never `owner`) |
| `user` | plain non-empty text, none of the above | `owner` |
| `user` | empty / image-only / non-text with no `tool_result` | `technical` (never `owner`) |
| `assistant` | has visible `text` content | `assistant` (`thinking` omitted from `text`; `tool_use` refs extracted) |
| `assistant` | no visible `text`, only `tool_use` blocks | `tool` (`tool_use` refs extracted) |
| `system` | any | `system` |
| `summary` | any (may lack `uuid` and `sessionId`) | `summary` |
| `file-history-snapshot`, `queue-operation`, `progress`, `attachment`, `hook`, `pr-link`, `telemetry`, `metadata`, `result` | any | `technical` |
| anything else (or missing `type`) | any | `unknown` (counted in `counts.unknown_types`, never dropped) |

## Bounds and malformed input

| Case | Limit / Behavior |
| --- | --- |
| Line length | `MAX_LINE_BYTES = 8 MiB`. Longer lines are NOT JSON-parsed; classified `technical` with `error: oversized_line`. |
| JSON nesting | `MAX_JSON_NESTING = 64`. Checked by a raw byte scanner before `serde_json`; deeper input is classified `technical` with `error: deep_nesting`. |
| Batch size | `MAX_LINES_PER_BATCH = 100,000`. Stops cleanly and sets `counts.hit_batch_limit = true` with `consumed_bytes` at the last consumed `\n`. |
| Invalid UTF-8 | Classified `technical` with `error: invalid_utf8`, counted in `counts.invalid_utf8`. |
| Invalid JSON / non-object JSON | Classified `technical` with `error: invalid_json`, counted in `counts.invalid_json`. |
| Half-written trailing line (no `\n`) | NOT consumed. `has_incomplete_tail = true`; caller resumes from `consumed_bytes`. |

## Assumptions (documented per BRIEF.md)

1. `message.role` on `type: "user"` may be omitted; if present it must equal `"user"` to classify as `owner`.
2. Any line matching the shared program-text check (`mod.rs::is_program_text`) is classified `system` even if it also contains ordinary text (fail-safe: when unsure, never `owner`). An owner message that genuinely begins with an HTML/XML tag (such as `<div>...`) is therefore NOT counted as `owner`.
3. `message.content` for `assistant` may be split across multiple lines sharing `message.id`; each line is preserved separately with `message_id` populated so downstream readers can group them.
4. `summary` lines may omit `uuid` and `sessionId`.
5. `raw_sha256` hashes the exact line bytes up to `\n` (including `\r` if CRLF); callers slice `input[raw_start..raw_end]` to store verbatim.
6. **Not compared with a real file:** this contract and its fixtures were written from documentation and invented data only. The switch for each app (WP19 P7 to P9) may not open before the owner has compared this reader against a real file on their own computer.
