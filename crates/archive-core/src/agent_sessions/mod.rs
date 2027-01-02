//! WP19: pure, side-effect-free readers for local agent session JSONL logs.
//!
//! Readers take bytes and return parsed records with exact byte offsets and
//! SHA-256 hashes of every raw line. They perform NO filesystem, database,
//! network, or clock operations.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub mod antigravity;
pub mod claude_code;

/// Maximum raw line length (excluding trailing `\n`) passed to JSON parsing.
/// Longer lines are counted as `OversizedLine` and never crash or stall parsing.
pub const MAX_LINE_BYTES: usize = 8 * 1024 * 1024;
/// Maximum JSON container nesting depth (`{`, `[`) allowed before parsing.
pub const MAX_JSON_NESTING: usize = 64;
/// Maximum complete lines parsed in a single batch call.
pub const MAX_LINES_PER_BATCH: usize = 100_000;
/// Maximum length retained for an observed `record_type` label.
pub const MAX_RECORD_TYPE_CHARS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentApp {
    ClaudeCode,
    Codex,
    Antigravity,
}

impl AgentApp {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude_code",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }
}

/// Speaker / role classification for one session line.
/// Only `RecordClass::Owner` counts as the owner's own words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordClass {
    Owner,
    Assistant,
    Tool,
    System,
    Summary,
    AgentBrief,
    Technical,
    Unknown,
}

impl RecordClass {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Assistant => "assistant",
            Self::Tool => "tool",
            Self::System => "system",
            Self::Summary => "summary",
            Self::AgentBrief => "agent_brief",
            Self::Technical => "technical",
            Self::Unknown => "unknown",
        }
    }

    pub fn is_owner(self) -> bool {
        self == Self::Owner
    }
}

/// Caller-supplied path context that is not always repeated inside each JSON line.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SessionSourceContext {
    /// True when the source file lives under a helper/subagent directory (e.g. `subagents/`).
    pub is_subagent: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolUseRef {
    pub id: Option<String>,
    pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineParseError {
    InvalidUtf8,
    InvalidJson,
    OversizedLine,
    DeepNesting,
}

/// One complete raw line parsed from a session stream.
/// Callers slice the original bytes using `[raw_start..raw_end]` to keep the
/// raw line byte-for-byte intact.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedLine {
    pub line_number: u64,
    /// Start byte offset in the input slice (inclusive).
    pub raw_start: usize,
    /// End byte offset in the input slice (exclusive, excluding trailing `\n`).
    pub raw_end: usize,
    /// `sha256:<hex>` digest of the exact raw bytes `[raw_start..raw_end]`.
    pub raw_sha256: String,
    pub class: RecordClass,
    pub record_type: String,
    pub session_id: Option<String>,
    pub uuid: Option<String>,
    pub parent_uuid: Option<String>,
    pub agent_id: Option<String>,
    pub timestamp: Option<String>,
    pub cwd: Option<String>,
    pub git_branch: Option<String>,
    pub model: Option<String>,
    pub message_id: Option<String>,
    pub text: Option<String>,
    pub tool_uses: Vec<ToolUseRef>,
    pub tool_result_ids: Vec<String>,
    pub is_sidechain: bool,
    pub is_meta: bool,
    pub is_compact_summary: bool,
    pub has_tool_result: bool,
    pub error: Option<LineParseError>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParseCounts {
    pub total_lines: u64,
    pub by_class: BTreeMap<String, u64>,
    pub unknown_types: BTreeMap<String, u64>,
    pub invalid_utf8: u64,
    pub invalid_json: u64,
    pub oversized: u64,
    pub deep_nesting: u64,
    pub hit_batch_limit: bool,
}

impl ParseCounts {
    pub(crate) fn record(&mut self, line: &ParsedLine) {
        self.total_lines += 1;
        *self
            .by_class
            .entry(line.class.as_str().to_owned())
            .or_insert(0) += 1;
        if line.class == RecordClass::Unknown {
            *self
                .unknown_types
                .entry(line.record_type.clone())
                .or_insert(0) += 1;
        }
        match line.error {
            Some(LineParseError::InvalidUtf8) => self.invalid_utf8 += 1,
            Some(LineParseError::InvalidJson) => self.invalid_json += 1,
            Some(LineParseError::OversizedLine) => self.oversized += 1,
            Some(LineParseError::DeepNesting) => self.deep_nesting += 1,
            None => {}
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedBatch {
    pub app: AgentApp,
    pub records: Vec<ParsedLine>,
    /// Byte offset up to and including the last consumed `\n`.
    /// Callers resume the next read from this offset.
    pub consumed_bytes: usize,
    /// True when trailing bytes exist after `consumed_bytes` without a `\n`.
    pub has_incomplete_tail: bool,
    pub counts: ParseCounts,
}

pub(crate) fn raw_sha256(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

pub(crate) fn clamp_record_type(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars().take(MAX_RECORD_TYPE_CHARS) {
        if !ch.is_control() {
            out.push(ch);
        }
    }
    if out.is_empty() {
        "empty".to_owned()
    } else {
        out
    }
}

/// Checks JSON container nesting depth (`{`, `[`) over raw UTF-8 bytes
/// *before* invoking `serde_json`, respecting JSON string literals and escapes.
/// Returns `true` if depth never exceeds `max_depth`.
pub(crate) fn within_nesting_limit(bytes: &[u8], max_depth: usize) -> bool {
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for &b in bytes {
        if in_string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' | b'[' => {
                depth += 1;
                if depth > max_depth {
                    return false;
                }
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
    }
    true
}

/// Strips a single trailing `\r` from a line slice so CRLF files keep exact
/// offsets up to `\n` without breaking JSON parsing.
pub(crate) fn trim_cr(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\r").unwrap_or(line)
}

/// Splits `input` into complete newline-terminated lines, stopping at
/// `MAX_LINES_PER_BATCH`. Never consumes a trailing line lacking `\n`.
pub(crate) fn iter_complete_lines(input: &[u8]) -> (Vec<(usize, usize)>, usize, bool, bool) {
    let mut spans = Vec::new();
    let mut start = 0usize;
    let mut hit_limit = false;
    for (idx, &b) in input.iter().enumerate() {
        if b == b'\n' {
            if spans.len() >= MAX_LINES_PER_BATCH {
                hit_limit = true;
                break;
            }
            spans.push((start, idx));
            start = idx + 1;
        }
    }
    let consumed_bytes = start;
    let has_incomplete_tail = consumed_bytes < input.len() && !hit_limit;
    (spans, consumed_bytes, has_incomplete_tail, hit_limit)
}
