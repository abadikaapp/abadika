//! WP19 P9: pure Antigravity `transcript_full.jsonl` session reader.
//!
//! No filesystem, database, network, or clock access. Every field is treated as
//! optional; raw lines are preserved byte-for-byte via `raw_start..raw_end` and
//! `raw_sha256`. Reads ONLY the full transcript JSONL format (`transcript_full.jsonl`),
//! never shortened `transcript.jsonl` copies or undocumented SQLite files.
//!
//! See `antigravity-contract.md` in this directory for the full record-type,
//! classification contract, and explicit assumptions.
use super::{
    clamp_record_type, contains_program_tag, is_program_text, iter_complete_lines, raw_sha256,
    trim_cr, within_nesting_limit, AgentApp, LineParseError, ParseCounts, ParsedBatch, ParsedLine,
    RecordClass, SessionSourceContext, ToolUseRef, MAX_JSON_NESTING, MAX_LINE_BYTES,
};
use serde_json::Value;

/// Exact transcript filename supported by this reader.
/// Shortened `transcript.jsonl` copies and SQLite files must never be read.
pub const SUPPORTED_TRANSCRIPT_FILE: &str = "transcript_full.jsonl";

/// Returns `true` only for `transcript_full.jsonl` (case-sensitive).
pub fn is_supported_transcript_file_name(name: &str) -> bool {
    name == SUPPORTED_TRANSCRIPT_FILE
}

/// Extra harness tag names (without `<`/`>`) specific to Antigravity steps.
/// Matched with or without attributes anywhere in step content via `mod.rs`.
const SUMMARY_WRAPPER_TAG_NAMES: &[&str] = &["CONTEXT_SUMMARY"];
const EXTRA_SYSTEM_WRAPPER_TAG_NAMES: &[&str] = &["SYSTEM_MESSAGE", "SUBAGENT_NOTIFICATION"];

fn opt_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|s| !s.is_empty())
}

fn opt_bool(obj: &serde_json::Map<String, Value>, key: &str) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn opt_u64(obj: &serde_json::Map<String, Value>, key: &str) -> Option<u64> {
    obj.get(key).and_then(Value::as_u64)
}

/// When a `USER_INPUT` step starts with `<USER_REQUEST>`, returns the trimmed
/// text inside `<USER_REQUEST>...</USER_REQUEST>` (excluding anything outside).
/// If there is no closing `</USER_REQUEST>`, returns `None` so the caller treats
/// the line as program text (fail-safe: never `owner`).
fn unwrap_user_request(text: &str) -> Option<&str> {
    let trimmed = text.trim_start();
    let after_open = trimmed.strip_prefix("<USER_REQUEST>")?;
    let end = after_open.find("</USER_REQUEST>")?;
    Some(after_open[..end].trim())
}

fn extract_tool_calls(obj: &serde_json::Map<String, Value>) -> Vec<ToolUseRef> {
    let mut out = Vec::new();
    let Some(items) = obj.get("tool_calls").and_then(Value::as_array) else {
        return out;
    };
    for item in items {
        let Some(call) = item.as_object() else {
            continue;
        };
        if let Some(name) = call.get("name").and_then(Value::as_str) {
            if !name.is_empty() {
                out.push(ToolUseRef {
                    id: opt_str(call, "id"),
                    name: name.to_owned(),
                });
            }
        }
    }
    out
}

fn extract_tool_result_ids(obj: &serde_json::Map<String, Value>) -> Vec<String> {
    let mut ids = Vec::new();
    for key in ["tool_call_id", "tool_use_id"] {
        if let Some(id) = opt_str(obj, key) {
            ids.push(id);
        }
    }
    ids
}

fn extract_content_text(obj: &serde_json::Map<String, Value>) -> Option<String> {
    let raw = obj.get("content")?;
    match raw {
        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        Value::Array(blocks) => {
            let mut texts = Vec::new();
            for block in blocks {
                let Some(map) = block.as_object() else {
                    continue;
                };
                if map.get("type").and_then(Value::as_str) == Some("text") {
                    if let Some(t) = map.get("text").and_then(Value::as_str) {
                        if !t.trim().is_empty() {
                            texts.push(t.to_owned());
                        }
                    }
                }
            }
            (!texts.is_empty()).then(|| texts.join("\n"))
        }
        _ => None,
    }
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

/// Parses one complete raw Antigravity `transcript_full.jsonl` line (without trailing `\n`).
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

    let mut record_type = obj
        .get("type")
        .and_then(Value::as_str)
        .map(clamp_record_type)
        .unwrap_or_else(|| "missing_type".to_owned());
    let source = obj
        .get("source")
        .and_then(Value::as_str)
        .map(|s| s.to_ascii_uppercase());
    let session_id = opt_str(obj, "conversation_id").or_else(|| opt_str(obj, "session_id"));
    let uuid =
        opt_str(obj, "uuid").or_else(|| opt_u64(obj, "step_index").map(|n| format!("step:{n}")));
    let parent_uuid = opt_str(obj, "parent_uuid");
    let agent_id = opt_str(obj, "agent_id");
    let timestamp = opt_str(obj, "created_at").or_else(|| opt_str(obj, "timestamp"));
    let cwd = opt_str(obj, "cwd");
    let git_branch = opt_str(obj, "git_branch");
    let model = opt_str(obj, "model");
    let message_id = opt_str(obj, "message_id");
    let is_sidechain = opt_bool(obj, "is_sidechain") || opt_bool(obj, "is_subagent");
    let is_meta = opt_bool(obj, "is_meta");
    let is_compact_summary = matches!(
        record_type.as_str(),
        "CHECKPOINT" | "CONTEXT_SUMMARY" | "SUMMARY"
    );

    let mut text = extract_content_text(obj);
    if record_type == "USER_INPUT" {
        if let Some(raw_text) = text.as_deref() {
            if let Some(inner) = unwrap_user_request(raw_text) {
                text = (!inner.is_empty()).then(|| inner.to_owned());
            }
        }
    }
    let tool_uses = extract_tool_calls(obj);
    let tool_result_ids = extract_tool_result_ids(obj);
    let has_tool_result = !tool_result_ids.is_empty()
        || matches!(
            record_type.as_str(),
            "TOOL_RESULT" | "TOOL_OUTPUT" | "TOOL_RESPONSE"
        )
        || source.as_deref() == Some("TOOL");

    let text_ref = text.as_deref();
    let has_summary_tag = text_ref.is_some_and(|t| {
        SUMMARY_WRAPPER_TAG_NAMES
            .iter()
            .any(|tag| contains_program_tag(t, tag))
    });
    let has_system_tag =
        text_ref.is_some_and(|t| is_program_text(t, EXTRA_SYSTEM_WRAPPER_TAG_NAMES, &[]));
    let is_helper = ctx.is_subagent || is_sidechain || agent_id.is_some();

    let class = match record_type.as_str() {
        "CHECKPOINT" | "CONTEXT_SUMMARY" | "SUMMARY" => RecordClass::Summary,
        "SYSTEM_MESSAGE" | "ERROR_MESSAGE" | "EPHEMERAL_MESSAGE" => RecordClass::System,
        "SUBAGENT_MESSAGE" | "AGENT_MESSAGE" => RecordClass::AgentBrief,
        "TOOL_CALL" | "TOOL_RESULT" | "TOOL_OUTPUT" | "TOOL_RESPONSE" | "RUN_COMMAND" => {
            RecordClass::Tool
        }
        "PLANNER_RESPONSE" => {
            if is_meta {
                RecordClass::System
            } else if matches!(source.as_deref(), Some("USER") | Some("USER_EXPLICIT")) {
                // Fail-safe: conflicting source and type never classify as owner.
                RecordClass::System
            } else if text.is_some() {
                RecordClass::Assistant
            } else if !tool_uses.is_empty() {
                RecordClass::Tool
            } else {
                RecordClass::Technical
            }
        }
        "USER_INPUT" => {
            if is_meta {
                RecordClass::System
            } else if has_summary_tag {
                RecordClass::Summary
            } else if has_system_tag {
                RecordClass::System
            } else if has_tool_result {
                RecordClass::Tool
            } else if is_helper {
                RecordClass::AgentBrief
            } else if matches!(
                source.as_deref(),
                None | Some("USER") | Some("USER_EXPLICIT")
            ) {
                if text.is_some() {
                    RecordClass::Owner
                } else {
                    RecordClass::Technical
                }
            } else if source.as_deref() == Some("SYSTEM") {
                RecordClass::System
            } else if matches!(source.as_deref(), Some("SUBAGENT") | Some("AGENT")) {
                RecordClass::AgentBrief
            } else {
                let unknown_src = source.as_deref().unwrap_or("missing");
                record_type = clamp_record_type(&format!("USER_INPUT:{unknown_src}"));
                RecordClass::Unknown
            }
        }
        _ => match source.as_deref() {
            Some("SYSTEM") => RecordClass::System,
            Some("TOOL") => RecordClass::Tool,
            Some("SUBAGENT") | Some("AGENT") => RecordClass::AgentBrief,
            _ => RecordClass::Unknown,
        },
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
        app: AgentApp::Antigravity,
        records,
        consumed_bytes,
        has_incomplete_tail,
        counts,
    }
}
