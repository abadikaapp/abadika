# Antigravity session reader contract (WP19 P9)

Pure byte-level contract implemented in `antigravity.rs`. No file, database, network, or clock access. Every JSON field is treated as optional; raw lines are preserved byte-for-byte via `raw_start..raw_end` and `raw_sha256` (exact SHA-256 of the raw bytes before trailing `\n`).

Only `transcript_full.jsonl` is supported (`is_supported_transcript_file_name`). Shortened `transcript.jsonl` copies and SQLite files with undocumented binary content are never read.

## Known record types and classes

| Record `type` | Condition | Assigned `RecordClass` |
| --- | --- | --- |
| `USER_INPUT` | `content` starts with `<USER_REQUEST>...</USER_REQUEST>` | unwrap inner text as owner content (everything outside the wrapper is excluded; unclosed `<USER_REQUEST>` fails safe to `system`) |
| `USER_INPUT` | `is_meta: true`, or (after unwrapping) matches `mod.rs::is_program_text` (starting `<[A-Za-z][A-Za-z0-9_-]*(>\|whitespace)`, `[Request interrupted by user`, shared tags, `<SYSTEM_MESSAGE>`, or `<SUBAGENT_NOTIFICATION>` with or without attributes) | `system` (never `owner`) |
| `USER_INPUT` | `content` contains `<CONTEXT_SUMMARY>` (with or without attributes) | `summary` (never `owner`) |
| `USER_INPUT` | `tool_call_id` / `tool_use_id` present or `source: "TOOL"` | `tool` (never `owner`) |
| `USER_INPUT` | `ctx.is_subagent == true`, `is_sidechain: true`, `is_subagent: true`, `agent_id` present, or `source` is `"SUBAGENT"` / `"AGENT"` | `agent_brief` (never `owner`) |
| `USER_INPUT` | `source` absent, `"USER"`, or `"USER_EXPLICIT"`, non-empty `content`, none of the above | `owner` |
| `USER_INPUT` | `source: "SYSTEM"` | `system` (never `owner`) |
| `USER_INPUT` | `source` absent / `"USER"` / `"USER_EXPLICIT"`, empty / non-text content | `technical` (never `owner`) |
| `USER_INPUT` | any other unknown `source` | `unknown` (`USER_INPUT:<source>`, counted in `counts.unknown_types`, never dropped silently) |
| `PLANNER_RESPONSE` | `is_meta: true` or conflicting `source: "USER"` / `"USER_EXPLICIT"` | `system` (never `owner`) |
| `PLANNER_RESPONSE` | non-empty visible `content` | `assistant` (`thinking` omitted from `text`; `tool_calls` extracted to `tool_uses`) |
| `PLANNER_RESPONSE` | no visible `content`, non-empty `tool_calls` | `tool` (`tool_calls` extracted to `tool_uses`) |
| `PLANNER_RESPONSE` | empty / thinking-only | `technical` |
| `TOOL_CALL`, `TOOL_RESULT`, `TOOL_OUTPUT`, `TOOL_RESPONSE`, `RUN_COMMAND` | any | `tool` |
| `SYSTEM_MESSAGE`, `ERROR_MESSAGE`, `EPHEMERAL_MESSAGE` | any | `system` |
| `SUBAGENT_MESSAGE`, `AGENT_MESSAGE` | any | `agent_brief` |
| `CHECKPOINT`, `CONTEXT_SUMMARY`, `SUMMARY` | any | `summary` |
| anything else (or missing `type`) | `source` is `"SYSTEM"` / `"TOOL"` / `"SUBAGENT"` / `"AGENT"` | matching non-owner class |
| anything else (or missing `type`) | any other `source` | `unknown` (counted in `counts.unknown_types`, never dropped, never `owner`) |

## Bounds and malformed input

| Case | Limit / Behavior |
| --- | --- |
| Line length | `MAX_LINE_BYTES = 8 MiB`. Longer lines are NOT JSON-parsed; classified `technical` with `error: oversized_line`. |
| JSON nesting | `MAX_JSON_NESTING = 64`. Checked by a raw byte scanner before `serde_json`; deeper input is classified `technical` with `error: deep_nesting`. |
| Batch size | `MAX_LINES_PER_BATCH = 100,000`. Stops cleanly and sets `counts.hit_batch_limit = true` with `consumed_bytes` at the last consumed `\n`. |
| Invalid UTF-8 | Classified `technical` with `error: invalid_utf8`, counted in `counts.invalid_utf8`. |
| Invalid JSON / non-object JSON | Classified `technical` with `error: invalid_json`, counted in `counts.invalid_json`. |
| Half-written trailing line (no `\n`) | NOT consumed. `has_incomplete_tail = true`; caller resumes from `consumed_bytes`. |

## Assumptions (documented per BRIEF.md; no real `~/.gemini` files were inspected)

1. The base line schema follows the documented Antigravity transcript format: `step_index`, `source`, `type`, `status`, `created_at`, `content`, `thinking`, `tool_calls` (`[{ name, args, id? }]`).
2. `step_index` is mapped to `uuid: Some("step:<n>")` when no explicit `uuid` field is present.
3. `created_at` is mapped to `timestamp` (falling back to `timestamp` if present).
4. `conversation_id` (or `session_id`) is mapped to `session_id` when present inside the record; Antigravity typically carries the conversation id in the parent `brain/<id>/` directory name, which the future watcher supplies.
5. `source` comparisons are ASCII case-insensitive (`USER`, `USER_EXPLICIT`, `MODEL`, `SYSTEM`, `TOOL`, `SUBAGENT`, `AGENT`). Unlisted `source` values on `USER_INPUT` land in `unknown` (`USER_INPUT:<source>`) so nothing is lost silently.
6. Additional step types (`TOOL_CALL`, `TOOL_RESULT`, `TOOL_OUTPUT`, `TOOL_RESPONSE`, `RUN_COMMAND`, `SYSTEM_MESSAGE`, `ERROR_MESSAGE`, `EPHEMERAL_MESSAGE`, `SUBAGENT_MESSAGE`, `AGENT_MESSAGE`, `CHECKPOINT`, `CONTEXT_SUMMARY`, `SUMMARY`) are conservative fail-safe mappings; any real-world step type not listed lands in `unknown` and is counted without crashing or ever being treated as `owner`.
7. `thinking` is never copied into visible `text`.
8. `raw_sha256` hashes the exact line bytes up to `\n` (including `\r` if CRLF); callers slice `input[raw_start..raw_end]` to store verbatim.
9. An owner message that genuinely begins with an HTML/XML tag (such as `<div>...`) is intentionally NOT counted as `owner` (fail-safe rule from `mod.rs::is_program_text`).
10. **Not compared with a real file:** this contract and its fixtures were written from documentation and invented data only. The switch for each app (WP19 P7 to P9) may not open before the owner has compared this reader against a real file on their own computer.
