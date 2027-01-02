# Codex session reader contract (WP19 P8, `.jsonl` part)

Pure byte-level contract implemented in `codex.rs`. No file, database, network, or clock access; zero new dependencies. `.zst` decompression waits for dependency approval in `.task-work/QUESTION.md`.

Every JSON field is treated as optional; raw lines are preserved byte-for-byte via `raw_start..raw_end` and `raw_sha256` (exact SHA-256 of the raw bytes before trailing `\n`).

## Known record types and classes

| Top-level `type` | `payload` condition | Assigned `RecordClass` |
| --- | --- | --- |
| `session_meta` | any (`payload.id` -> `session_id`, `payload.cwd` -> `cwd`, `payload.git.branch` -> `git_branch`) | `technical` |
| `turn_context` | any | `technical` |
| `compacted` | any | `summary` (`is_compact_summary: true`, never `owner`) |
| `response_item` | `payload.type: "message"`, `role: "user"`, `is_meta: true` or text contains `<environment_context>`, `<user_instructions>`, `<system-reminder>`, `<INSTRUCTIONS>`, `<permissions instructions>`, `<collaboration_mode>`, `<task-notification>`, or `<turn_aborted>` | `system` (never `owner`) |
| `response_item` | `payload.type: "message"`, `role: "user"`, `ctx.is_subagent`, `is_sidechain`, or `agent_id` present | `agent_brief` (never `owner`) |
| `response_item` | `payload.type: "message"`, `role: "user"`, plain non-empty `input_text`/`text`, none of the above | `owner` |
| `response_item` | `payload.type: "message"`, `role: "user"`, empty / non-text | `technical` (never `owner`) |
| `response_item` | `payload.type: "message"`, `role: "assistant"`, non-empty visible `output_text`/`text` | `assistant` |
| `response_item` | `payload.type: "message"`, `role: "developer"` or `"system"` | `system` |
| `response_item` | `payload.type` in `function_call`, `custom_tool_call`, `local_shell_call`, `mcp_tool_call` | `tool` (`tool_uses` extracted) |
| `response_item` | `payload.type` in `function_call_output`, `custom_tool_call_output`, `local_shell_call_output`, `mcp_tool_call_output` | `tool` (`tool_result_ids` extracted, `has_tool_result: true`) |
| `response_item` | `payload.type` in `reasoning`, `ghost_snapshot` | `technical` |
| `response_item` | any other `payload.type` or `message.role` | `unknown` (`response_item:<subtype>`, counted in `counts.unknown_types`, never `owner`) |
| `event_msg` | `payload.type: "context_compacted"` | `summary` |
| `event_msg` | `payload.type` in `agent_reasoning`, `token_count`, `turn_started`, `turn_complete`, `turn_aborted`, `task_started`, `task_complete`, `user_message`, `agent_message` | `technical` (prevents double-counting with `response_item`) |
| `event_msg` | any other `payload.type` | `unknown` (`event_msg:<subtype>`, counted in `counts.unknown_types`, never `owner`) |
| anything else (or missing `type`) | any | `unknown` (counted in `counts.unknown_types`, never dropped, never `owner`) |

## Bounds and malformed input

| Case | Limit / Behavior |
| --- | --- |
| Line length | `MAX_LINE_BYTES = 8 MiB`. Longer lines are NOT JSON-parsed; classified `technical` with `error: oversized_line`. |
| JSON nesting | `MAX_JSON_NESTING = 64`. Checked by a raw byte scanner before `serde_json`; deeper input is classified `technical` with `error: deep_nesting`. |
| Batch size | `MAX_LINES_PER_BATCH = 100,000`. Stops cleanly and sets `counts.hit_batch_limit = true` with `consumed_bytes` at the last consumed `\n`. |
| Decompression cap (`.zst`) | `MAX_DECOMPRESSED_BYTES = 256 MiB` constant declared for the future `.zst` streaming decoder. |
| Invalid UTF-8 | Classified `technical` with `error: invalid_utf8`, counted in `counts.invalid_utf8`. |
| Invalid JSON / non-object JSON | Classified `technical` with `error: invalid_json`, counted in `counts.invalid_json`. |
| Half-written trailing line (no `\n`) | NOT consumed. `has_incomplete_tail = true`; caller resumes from `consumed_bytes`. |

## Deduplication helper

`canonical_session_stem` strips `.zst` and `.jsonl` so `rollout-abc.jsonl` and `rollout-abc.jsonl.zst` share one stem. The primary dedup key in WP19 remains `(app, session_id)` from `session_meta`.

## Assumptions (documented per BRIEF.md; no real `~/.codex` files were inspected)

1. Envelope format is `{ "timestamp", "type", "payload": { ... } }` with fallback to top-level fields if `payload` is absent.
2. `event_msg` `user_message` and `agent_message` are classified `technical` to avoid double-counting against `response_item` `message` records (flagged in `.task-work/QUESTION.md` for planner confirmation).
3. Injected system/environment wrappers inside `role: "user"` messages are classified `system` even when mixed with user text (fail-safe: when unsure, never `owner`).
4. `raw_sha256` hashes the exact line bytes up to `\n` (including `\r` if CRLF); callers slice `input[raw_start..raw_end]` to store verbatim.
