//! WP19 P2: pure Claude Code `.jsonl` session reader.
//!
//! No filesystem, database, network, or clock access. Every field is treated as
//! optional; unknown record types are kept byte-for-byte via `raw_start..raw_end`
//! and classified as `RecordClass::Unknown`.
//!
//! See `claude-code-contract.md` in this directory for the full record-type
//! and classification contract.
use super::{
    clamp_record_type, iter_complete_lines, raw_sha256, trim_cr, within_nesting_limit, AgentApp,
    LineParseError, ParseCounts, ParsedBatch, ParsedLine, RecordClass, SessionSourceContext,
    ToolUseRef, MAX_JSON_NESTING, MAX_LINE_BYTES,
};
use serde_json::Value;

/// Program-injected XML-like wrapper tags that appear inside Claude Code `user`
/// lines. If any appears anywhere in the text — even mixed with owner text —
/// the line is NOT classified as `RecordClass::Owner`.
const PROGRAM_WRAPPER_TAGS: &[&str] = &[
    "<system-reminder>",
    "<command-name>",
    "<local-command-stdout>",
    "<task-notification>",
];

/// Known non-conversation technical record types observed in Claude Code logs.
fn is_technical_type(record_type: &str) -> bool {
    matches!(
        record_type,
        "file-history-snapshot"
            | "queue-operation"
            | "progress"
            | "attachment"
            | "hook"
            | "pr-link"
            | "telemetry"
            | "metadata"
            | "result"
    )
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

fn has_program_wrapper(text: &str) -> bool {
    PROGRAM_WRAPPER_TAGS.iter().any(|tag| text.contains(tag))
}

fn extract_user_content(
    message: Option<&serde_json::Map<String, Value>>,
    has_tool_use_result_field: bool,
) -> (Option<String>, bool, Vec<String>, bool) {
    let mut texts: Vec<String> = Vec::new();
    let mut has_tool_result = has_tool_use_result_field;
    let mut tool_result_ids: Vec<String> = Vec::new();
    let mut has_program_tag = false;

    if let Some(content) = message.and_then(|m| m.get("content")) {
        match content {
            Value::String(s) => {
                if has_program_wrapper(s) {
                    has_program_tag = true;
                }
                if !s.trim().is_empty() {
                    texts.push(s.clone());
                }
            }
            Value::Array(blocks) => {
                for block in blocks {
                    let Some(obj) = block.as_object() else {
                        continue;
                    };
                    match obj.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(t) = obj.get("text").and_then(Value::as_str) {
                                if has_program_wrapper(t) {
                                    has_program_tag = true;
                                }
                                if !t.trim().is_empty() {
                                    texts.push(t.to_owned());
                                }
                            }
                        }
                        Some("tool_result") => {
                            has_tool_result = true;
                            if let Some(id) = obj.get("tool_use_id").and_then(Value::as_str) {
                                tool_result_ids.push(id.to_owned());
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    let joined = (!texts.is_empty()).then(|| texts.join("\n"));
    (joined, has_tool_result, tool_result_ids, has_program_tag)
}

fn extract_assistant_content(
    message: Option<&serde_json::Map<String, Value>>,
) -> (Option<String>, Vec<ToolUseRef>) {
    let mut texts: Vec<String> = Vec::new();
    let mut tool_uses: Vec<ToolUseRef> = Vec::new();

    if let Some(content) = message.and_then(|m| m.get("content")) {
        match content {
            Value::String(s) => {
                if !s.trim().is_empty() {
                    texts.push(s.clone());
                }
            }
            Value::Array(blocks) => {
                for block in blocks {
                    let Some(obj) = block.as_object() else {
                        continue;
                    };
                    match obj.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(t) = obj.get("text").and_then(Value::as_str) {
                                if !t.trim().is_empty() {
                                    texts.push(t.to_owned());
                                }
                            }
                        }
                        Some("tool_use") => {
                            if let Some(name) = obj.get("name").and_then(Value::as_str) {
                                tool_uses.push(ToolUseRef {
                                    id: obj.get("id").and_then(Value::as_str).map(str::to_owned),
                                    name: name.to_owned(),
                                });
                            }
                        }
                        // `thinking` blocks are never treated as ordinary visible answer text.
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    let joined = (!texts.is_empty()).then(|| texts.join("\n"));
    (joined, tool_uses)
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

/// Parses one complete raw Claude Code session line (without trailing `\n`).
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

    let record_type = obj
        .get("type")
        .and_then(Value::as_str)
        .map(clamp_record_type)
        .unwrap_or_else(|| "missing_type".to_owned());
    let session_id = opt_str(obj, "sessionId");
    let uuid = opt_str(obj, "uuid");
    let parent_uuid = opt_str(obj, "parentUuid");
    let agent_id = opt_str(obj, "agentId");
    let timestamp = opt_str(obj, "timestamp");
    let cwd = opt_str(obj, "cwd");
    let git_branch = opt_str(obj, "gitBranch");
    let is_sidechain = opt_bool(obj, "isSidechain");
    let is_meta = opt_bool(obj, "isMeta");
    let is_compact_summary = opt_bool(obj, "isCompactSummary");
    let has_tool_use_result_field = obj.contains_key("toolUseResult");
    let message = obj.get("message").and_then(Value::as_object);

    let mut model = None;
    let mut message_id = None;
    let mut text = None;
    let mut tool_uses = Vec::new();
    let mut tool_result_ids = Vec::new();
    let mut has_tool_result = has_tool_use_result_field;

    let class = match record_type.as_str() {
        "user" => {
            let role_ok = message
                .and_then(|m| m.get("role"))
                .and_then(Value::as_str)
                .is_none_or(|r| r == "user");
            let (extracted, saw_tr, tr_ids, has_tag) =
                extract_user_content(message, has_tool_use_result_field);
            text = extracted;
            has_tool_result = saw_tr;
            tool_result_ids = tr_ids;

            if is_compact_summary {
                RecordClass::Summary
            } else if is_meta {
                RecordClass::System
            } else if ctx.is_subagent || is_sidechain || agent_id.is_some() {
                if has_tool_result {
                    RecordClass::Tool
                } else {
                    RecordClass::AgentBrief
                }
            } else if has_tool_result {
                RecordClass::Tool
            } else if has_tag || !role_ok {
                RecordClass::System
            } else if text.is_some() {
                RecordClass::Owner
            } else {
                RecordClass::Technical
            }
        }
        "assistant" => {
            model = message.and_then(|m| opt_str(m, "model"));
            message_id = message.and_then(|m| opt_str(m, "id"));
            let (extracted, uses) = extract_assistant_content(message);
            text = extracted;
            tool_uses = uses;
            if text.is_none() && !tool_uses.is_empty() {
                RecordClass::Tool
            } else {
                RecordClass::Assistant
            }
        }
        "system" => {
            text = opt_str(obj, "content");
            RecordClass::System
        }
        "summary" => {
            text = opt_str(obj, "summary");
            RecordClass::Summary
        }
        other if is_technical_type(other) => RecordClass::Technical,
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
        app: AgentApp::ClaudeCode,
        records,
        consumed_bytes,
        has_incomplete_tail,
        counts,
    }
}
