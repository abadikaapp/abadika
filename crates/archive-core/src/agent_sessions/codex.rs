//! WP19 P8: pure Codex `.jsonl` and `.zst` session reader.
//!
//! No filesystem, database, network, or clock access. Every field is treated as
//! optional; raw lines are preserved byte-for-byte via `raw_start..raw_end` and
//! `raw_sha256`. `.zst` decoding streams through `ruzstd` (>=0.9.1, <0.10; MIT)
//! with strict unpacked-byte and window-size limits and never trusts header sizes.
//!
//! See `codex-contract.md` in this directory for the full record-type,
//! classification contract, and explicit assumptions.
use super::{
    clamp_record_type, is_program_text, iter_complete_lines, raw_sha256, trim_cr,
    within_nesting_limit, AgentApp, LineParseError, ParseCounts, ParsedBatch, ParsedLine,
    RecordClass, SessionSourceContext, ToolUseRef, MAX_JSON_NESTING, MAX_LINE_BYTES,
};
use ruzstd::decoding::errors::FrameDecoderError;
use ruzstd::decoding::{BlockDecodingStrategy, FrameDecoder};
use serde_json::Value;
use std::io::{Cursor, Read};

/// Maximum unpacked byte limit enforced while streaming `.zst` input.
pub const MAX_DECOMPRESSED_BYTES: u64 = 256 * 1024 * 1024;
/// Maximum zstd window size accepted per frame before allocation.
pub const MAX_ZST_WINDOW_BYTES: u64 = 16 * 1024 * 1024;
/// Read buffer size used when draining decoded zstd blocks.
const ZST_READ_CHUNK_BYTES: usize = 64 * 1024;

/// Errors returned by the bounded pure `.zst` decoder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ZstDecodeError {
    /// Unpacked stream exceeded `max_bytes`.
    LimitExceeded,
    /// Frame declared a window larger than `max_window_bytes`.
    WindowTooLarge,
    /// Corrupt, truncated, empty, or trailing non-frame garbage input.
    InvalidData(String),
}

/// Extra Codex-specific program tag names (without `<`/`>`), matched anywhere
/// in text with or without attributes via `mod.rs::is_program_text`.
const CODEX_EXTRA_SYSTEM_TAG_NAMES: &[&str] = &[
    "environment_context",
    "user_instructions",
    "INSTRUCTIONS",
    "permissions instructions",
    "collaboration_mode",
    "turn_aborted",
];
/// Extra Codex-specific leading prefixes that mark program-injected user text.
const CODEX_SYSTEM_PREFIXES: &[&str] = &["# AGENTS.md instructions"];

/// Returns `true` for plain `.jsonl` or archived `.zst` / `.jsonl.zst` Codex filenames.
pub fn is_codex_session_file_name(name: &str) -> bool {
    name.ends_with(".jsonl") || name.ends_with(".zst")
}

/// Returns the canonical stem with `.zst` and `.jsonl` stripped so a `.jsonl`
/// file and its packed `.jsonl.zst` counterpart map to the same stem.
/// Primary deduplication in WP19 still uses `(app, session_id)` inside `session_meta`.
pub fn canonical_session_stem(name: &str) -> Option<&str> {
    let without_zst = name.strip_suffix(".zst").unwrap_or(name);
    let stem = without_zst.strip_suffix(".jsonl")?;
    (!stem.is_empty()).then_some(stem)
}

fn opt_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|s| !s.is_empty())
}

fn opt_bool(obj: &serde_json::Map<String, Value>, key: &str) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn has_system_wrapper(text: &str) -> bool {
    is_program_text(text, CODEX_EXTRA_SYSTEM_TAG_NAMES, CODEX_SYSTEM_PREFIXES)
}

fn extract_content_text(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        let Some(value) = obj.get(*key) else {
            continue;
        };
        match value {
            Value::String(s) if !s.trim().is_empty() => return Some(s.clone()),
            Value::Array(blocks) => {
                let mut texts = Vec::new();
                for block in blocks {
                    let Some(map) = block.as_object() else {
                        continue;
                    };
                    match map.get("type").and_then(Value::as_str) {
                        Some("input_text") | Some("output_text") | Some("text") => {
                            if let Some(t) = map.get("text").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    texts.push(t.to_owned());
                                }
                            }
                        }
                        // Never promote `reasoning` / `thinking` blocks into visible text.
                        _ => {}
                    }
                }
                if !texts.is_empty() {
                    return Some(texts.join("\n"));
                }
            }
            _ => {}
        }
    }
    None
}

fn error_line(
    line_number: u64,
    raw_start: usize,
    raw_end: usize,
    raw: &[u8],
    error: LineParseError,
    label: &str,
) -> ParsedLine {
    ParsedLine {
        line_number,
        raw_start,
        raw_end,
        raw_sha256: raw_sha256(raw),
        class: RecordClass::Technical,
        record_type: label.to_owned(),
        session_id: None,
        uuid: None,
        parent_uuid: None,
        agent_id: None,
        timestamp: None,
        cwd: None,
        git_branch: None,
        model: None,
        message_id: None,
        text: None,
        tool_uses: Vec::new(),
        tool_result_ids: Vec::new(),
        is_sidechain: false,
        is_meta: false,
        is_compact_summary: false,
        has_tool_result: false,
        error: Some(error),
    }
}

/// Parses one complete raw Codex `.jsonl` session line (without trailing `\n`).
pub fn parse_line(
    line_number: u64,
    raw_start: usize,
    raw_end: usize,
    raw_with_cr: &[u8],
    ctx: SessionSourceContext,
) -> ParsedLine {
    let raw = trim_cr(raw_with_cr);
    if raw.len() > MAX_LINE_BYTES {
        return error_line(
            line_number,
            raw_start,
            raw_end,
            raw_with_cr,
            LineParseError::OversizedLine,
            "oversized",
        );
    }
    if std::str::from_utf8(raw).is_err() {
        return error_line(
            line_number,
            raw_start,
            raw_end,
            raw_with_cr,
            LineParseError::InvalidUtf8,
            "invalid_utf8",
        );
    }
    if !within_nesting_limit(raw, MAX_JSON_NESTING) {
        return error_line(
            line_number,
            raw_start,
            raw_end,
            raw_with_cr,
            LineParseError::DeepNesting,
            "deep_nesting",
        );
    }
    let value: Value = match serde_json::from_slice(raw) {
        Ok(v) => v,
        Err(_) => {
            return error_line(
                line_number,
                raw_start,
                raw_end,
                raw_with_cr,
                LineParseError::InvalidJson,
                "invalid_json",
            );
        }
    };
    let Some(obj) = value.as_object() else {
        return error_line(
            line_number,
            raw_start,
            raw_end,
            raw_with_cr,
            LineParseError::InvalidJson,
            "invalid_json",
        );
    };

    let top_type = obj
        .get("type")
        .and_then(Value::as_str)
        .map(clamp_record_type)
        .unwrap_or_else(|| "missing_type".to_owned());
    let payload = obj.get("payload").and_then(Value::as_object).unwrap_or(obj);
    let timestamp = opt_str(obj, "timestamp").or_else(|| opt_str(payload, "timestamp"));

    let mut record_type = top_type.clone();
    let mut session_id = opt_str(obj, "session_id").or_else(|| opt_str(payload, "session_id"));
    let uuid = opt_str(obj, "uuid").or_else(|| opt_str(payload, "id"));
    let parent_uuid = opt_str(obj, "parent_uuid").or_else(|| opt_str(payload, "parent_uuid"));
    let agent_id = opt_str(obj, "agent_id").or_else(|| opt_str(payload, "agent_id"));
    let mut cwd = opt_str(payload, "cwd").or_else(|| opt_str(obj, "cwd"));
    let mut git_branch = payload
        .get("git")
        .and_then(Value::as_object)
        .and_then(|g| opt_str(g, "branch"))
        .or_else(|| opt_str(obj, "git_branch"));
    let model = opt_str(payload, "model").or_else(|| opt_str(obj, "model"));
    let message_id = opt_str(payload, "message_id").or_else(|| opt_str(payload, "id"));
    let is_sidechain = opt_bool(obj, "is_sidechain") || opt_bool(payload, "is_sidechain");
    let is_meta = opt_bool(obj, "is_meta") || opt_bool(payload, "is_meta");
    let mut is_compact_summary = false;
    let mut has_tool_result = false;
    let mut text = None;
    let mut tool_uses = Vec::new();
    let mut tool_result_ids = Vec::new();
    let is_helper = ctx.is_subagent || is_sidechain || agent_id.is_some();

    let class = match top_type.as_str() {
        "session_meta" => {
            if session_id.is_none() {
                session_id = opt_str(payload, "id");
            }
            if cwd.is_none() {
                cwd = opt_str(payload, "cwd");
            }
            if git_branch.is_none() {
                git_branch = payload
                    .get("git")
                    .and_then(Value::as_object)
                    .and_then(|g| opt_str(g, "branch"));
            }
            RecordClass::Technical
        }
        "turn_context" => RecordClass::Technical,
        "compacted" => {
            is_compact_summary = true;
            text = extract_content_text(payload, &["summary", "message"]);
            RecordClass::Summary
        }
        "response_item" => {
            let sub = payload
                .get("type")
                .and_then(Value::as_str)
                .map(clamp_record_type)
                .unwrap_or_else(|| "missing_subtype".to_owned());
            match sub.as_str() {
                "message" => {
                    let role = payload.get("role").and_then(Value::as_str);
                    text = extract_content_text(payload, &["content"]);
                    match role {
                        Some("user") => {
                            let has_tag = text.as_deref().is_some_and(has_system_wrapper);
                            if is_meta || has_tag {
                                RecordClass::System
                            } else if is_helper {
                                RecordClass::AgentBrief
                            } else if text.is_some() {
                                RecordClass::Owner
                            } else {
                                RecordClass::Technical
                            }
                        }
                        Some("assistant") => {
                            if text.is_some() {
                                RecordClass::Assistant
                            } else {
                                RecordClass::Technical
                            }
                        }
                        Some("developer") | Some("system") => RecordClass::System,
                        other => {
                            record_type = clamp_record_type(&format!(
                                "response_item:message:{}",
                                other.unwrap_or("missing")
                            ));
                            RecordClass::Unknown
                        }
                    }
                }
                "function_call" | "custom_tool_call" | "local_shell_call" | "mcp_tool_call" => {
                    if let Some(name) = opt_str(payload, "name") {
                        tool_uses.push(ToolUseRef {
                            id: opt_str(payload, "call_id").or_else(|| opt_str(payload, "id")),
                            name,
                        });
                    }
                    RecordClass::Tool
                }
                "function_call_output"
                | "custom_tool_call_output"
                | "local_shell_call_output"
                | "mcp_tool_call_output" => {
                    has_tool_result = true;
                    if let Some(id) = opt_str(payload, "call_id").or_else(|| opt_str(payload, "id"))
                    {
                        tool_result_ids.push(id);
                    }
                    text = extract_content_text(payload, &["output", "content"]);
                    RecordClass::Tool
                }
                "reasoning" | "ghost_snapshot" => RecordClass::Technical,
                other => {
                    record_type = clamp_record_type(&format!("response_item:{other}"));
                    RecordClass::Unknown
                }
            }
        }
        "event_msg" => {
            let sub = payload
                .get("type")
                .and_then(Value::as_str)
                .map(clamp_record_type)
                .unwrap_or_else(|| "missing_subtype".to_owned());
            match sub.as_str() {
                "context_compacted" => {
                    is_compact_summary = true;
                    RecordClass::Summary
                }
                "agent_reasoning" | "token_count" | "turn_started" | "turn_complete"
                | "turn_aborted" | "task_started" | "task_complete" | "user_message"
                | "agent_message" => RecordClass::Technical,
                other => {
                    record_type = clamp_record_type(&format!("event_msg:{other}"));
                    RecordClass::Unknown
                }
            }
        }
        _ => RecordClass::Unknown,
    };

    ParsedLine {
        line_number,
        raw_start,
        raw_end,
        raw_sha256: raw_sha256(raw_with_cr),
        class,
        record_type,
        session_id,
        uuid,
        parent_uuid,
        agent_id,
        timestamp,
        cwd,
        git_branch,
        model,
        message_id,
        text,
        tool_uses,
        tool_result_ids,
        is_sidechain,
        is_meta,
        is_compact_summary,
        has_tool_result,
        error: None,
    }
}

/// Parses all complete newline-terminated lines from `input`.
/// A trailing half-written line (no `\n`) is NOT consumed; resume reading at
/// `batch.consumed_bytes` once more bytes arrive.
pub fn parse_batch(input: &[u8], first_line_number: u64, ctx: SessionSourceContext) -> ParsedBatch {
    let (spans, consumed_bytes, has_incomplete_tail, hit_batch_limit) = iter_complete_lines(input);
    let mut records = Vec::with_capacity(spans.len());
    let mut counts = ParseCounts {
        hit_batch_limit,
        ..Default::default()
    };
    for (idx, (start, end)) in spans.into_iter().enumerate() {
        let raw = &input[start..end];
        let parsed = parse_line(first_line_number + idx as u64, start, end, raw, ctx);
        counts.record(&parsed);
        records.push(parsed);
    }
    ParsedBatch {
        app: AgentApp::Codex,
        records,
        consumed_bytes,
        has_incomplete_tail,
        counts,
    }
}

/// Decodes one or more concatenated Zstandard frames from `input` while
/// strictly bounding both the per-frame window size (before allocation) and
/// the total unpacked byte count (while streaming; header sizes are ignored).
/// Rejects empty input, truncated frames, and trailing non-frame garbage.
pub fn decode_zst_bounded(
    input: &[u8],
    max_bytes: u64,
    max_window_bytes: u64,
) -> Result<Vec<u8>, ZstDecodeError> {
    if input.is_empty() {
        return Err(ZstDecodeError::InvalidData("empty zst input".to_owned()));
    }
    let mut decoder = FrameDecoder::new();
    decoder.set_max_window_size(max_window_bytes);
    let mut out = Vec::new();
    let mut chunk = vec![0u8; ZST_READ_CHUNK_BYTES];
    let mut offset = 0usize;

    while offset < input.len() {
        let mut cursor = Cursor::new(&input[offset..]);
        if let Err(err) = decoder.reset(&mut cursor) {
            return Err(match err {
                FrameDecoderError::WindowSizeTooBig { .. } => ZstDecodeError::WindowTooLarge,
                other => ZstDecodeError::InvalidData(other.to_string()),
            });
        }
        while !decoder.is_finished() || decoder.can_collect() > 0 {
            if !decoder.is_finished() && decoder.can_collect() == 0 {
                let before = cursor.position();
                if let Err(err) =
                    decoder.decode_blocks(&mut cursor, BlockDecodingStrategy::UptoBlocks(1))
                {
                    return Err(ZstDecodeError::InvalidData(err.to_string()));
                }
                if cursor.position() == before
                    && !decoder.is_finished()
                    && decoder.can_collect() == 0
                {
                    return Err(ZstDecodeError::InvalidData(
                        "truncated zst frame".to_owned(),
                    ));
                }
            }
            while decoder.can_collect() > 0 {
                let n = decoder
                    .read(&mut chunk)
                    .map_err(|err| ZstDecodeError::InvalidData(err.to_string()))?;
                if n == 0 {
                    break;
                }
                let next_len = (out.len() as u64)
                    .checked_add(n as u64)
                    .ok_or(ZstDecodeError::LimitExceeded)?;
                if next_len > max_bytes {
                    return Err(ZstDecodeError::LimitExceeded);
                }
                out.extend_from_slice(&chunk[..n]);
            }
        }
        let consumed = cursor.position() as usize;
        if consumed == 0 {
            return Err(ZstDecodeError::InvalidData(
                "zst frame consumed zero bytes".to_owned(),
            ));
        }
        offset += consumed;
    }

    Ok(out)
}

/// Decodes a `.zst` Codex rollout stream with `MAX_DECOMPRESSED_BYTES` and
/// `MAX_ZST_WINDOW_BYTES`, then parses it identically to `parse_batch`.
pub fn parse_zst_batch(
    input: &[u8],
    first_line_number: u64,
    ctx: SessionSourceContext,
) -> Result<ParsedBatch, ZstDecodeError> {
    let decoded = decode_zst_bounded(input, MAX_DECOMPRESSED_BYTES, MAX_ZST_WINDOW_BYTES)?;
    Ok(parse_batch(&decoded, first_line_number, ctx))
}
