//! WP45: `context_start` and `context_query` read tools.
//!
//! Both tools serve the same contract on local and cloud tiers:
//! * `context_start` returns a compact starting context (at most 1,500 tokens):
//!   what still applies (active curated notes), active topics in one line each,
//!   and the last 15 to 20 chats across all apps with date, app, title, and
//!   the owner's own last words (shortened). Plain code; no AI required.
//! * `context_query` answers one question in one call: active curated notes
//!   first (with what they replaced and their cited sources), topic coverage
//!   counts, and raw chat hits ONLY when curated notes do not answer (clearly
//!   marked `origin: "raw_chat"`). Never stores the question.
//!
//! On the cloud tier every string is passed through `secret_shield::mask_text`
//! **before** any shortening or truncation, raw snippets are cut from masked
//! whole messages, and bm25/ranking score numbers are stripped. Every count,
//! topic, note, replacement link, date, title, and truncation flag is derived
//! strictly AFTER filtering out private and forgotten sources.
use crate::{
    output_boundary, secret_shield, Disclosure, IntegrationCore, IntegrationError, Result,
};
use abadika_index::{IndexError, QueryTerm, RetrievalFilters, RetrievalRequest, SourceVisibility};
use abadika_security::UnlockLease;
use abadika_state::{extract_query_terms, SourceScope, StateStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const MAX_START_BUDGET_TOKENS: usize = 1500;
pub const DEFAULT_START_BUDGET_TOKENS: usize = 1500;
pub const MIN_START_BUDGET_TOKENS: usize = 200;
pub const DEFAULT_START_RECENT_LIMIT: usize = 18;
pub const MAX_START_RECENT_LIMIT: usize = 20;

pub const MAX_QUERY_BUDGET_TOKENS: usize = 4000;
pub const DEFAULT_QUERY_BUDGET_TOKENS: usize = 1500;
pub const MIN_QUERY_BUDGET_TOKENS: usize = 200;
pub const MAX_QUESTION_BYTES: usize = 1024;
const MAX_START_TOPICS: usize = 10;
const MAX_START_NOTES: usize = 6;
const MAX_QUERY_NOTES: usize = 3;
const MAX_QUERY_RAW_HITS: usize = 3;

fn default_start_budget() -> usize {
    DEFAULT_START_BUDGET_TOKENS
}
fn default_recent_limit() -> usize {
    DEFAULT_START_RECENT_LIMIT
}
fn default_query_budget() -> usize {
    DEFAULT_QUERY_BUDGET_TOKENS
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ContextStartRequest {
    #[serde(default = "default_start_budget")]
    pub budget_tokens: usize,
    #[serde(default = "default_recent_limit")]
    pub recent_limit: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ContextQueryRequest {
    pub question: String,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default = "default_query_budget")]
    pub budget_tokens: usize,
}

fn est_tokens(bytes: usize) -> usize {
    bytes.div_ceil(4)
}

fn wrapped_len(tool: &str, payload: &Value) -> usize {
    output_boundary::wrap_untrusted_compact_dedup(
        tool,
        output_boundary::ORIGIN_ARCHIVED_CAPTURE,
        payload,
    )
    .map_or(usize::MAX, |(_, text)| text.len())
}

fn floor_char_boundary(text: &str, mut at: usize) -> usize {
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

/// Collapse runs of ASCII/Unicode whitespace into single spaces.
fn normalize_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last_space = true;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !last_space {
                out.push(' ');
                last_space = true;
            }
        } else {
            out.push(ch);
            last_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

/// Mask (when `remote` is true) BEFORE normalizing and shortening, never
/// cutting inside a Secret-Shield marker.
fn prepare_text(raw: &str, max_bytes: usize, remote: bool, masked_total: &mut usize) -> String {
    let cleaned = if remote {
        let (masked, count) = secret_shield::mask_text(raw);
        *masked_total += count;
        normalize_whitespace(&masked)
    } else {
        normalize_whitespace(raw)
    };
    if cleaned.len() <= max_bytes {
        return cleaned;
    }
    let target = max_bytes.saturating_sub("…".len());
    let mut cut = floor_char_boundary(&cleaned, target);
    // Avoid cutting inside an exact Secret-Shield marker.
    if let Some(open) = cleaned[..cut].rfind('[') {
        if let Some(marker) = secret_shield::MARKERS
            .iter()
            .find(|m| cleaned[open..].starts_with(*m))
        {
            let close = open + marker.len();
            if cut < close {
                // Step before the marker if anything precedes it; otherwise
                // keep the marker whole so it is never mangled.
                cut = if open > 0 { open } else { close };
            }
        }
    }
    let prefix = cleaned[..cut].trim_end();
    format!("{prefix}…")
}

/// Compact RFC3339 date (`YYYY-MM-DD`) for display inside tight starting context.
fn short_date(captured_at: &str) -> &str {
    captured_at.get(..10).unwrap_or(captured_at)
}

/// Build up to 8 focused FTS lexical queries from extracted EN/ID content terms:
/// bigrams first (high precision), then longest single terms (high recall so a
/// single missing/paraphrased verb does not drop the right chat).
fn build_raw_queries(terms: &[String]) -> Vec<QueryTerm> {
    let mut queries = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    // Consecutive pairs (up to 3 bigrams).
    for pair in terms.windows(2).take(3) {
        let joined = format!("{} {}", pair[0], pair[1]);
        if seen.insert(joined.clone()) {
            queries.push(QueryTerm::Text(joined));
        }
    }
    // Single distinctive terms (longest first).
    let mut singles: Vec<&String> = terms.iter().collect();
    singles.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    for term in singles {
        if queries.len() >= 8 {
            break;
        }
        if seen.insert(term.clone()) {
            queries.push(QueryTerm::Text(term.clone()));
        }
    }
    queries
}

impl IntegrationCore<'_> {
    pub(crate) fn execute_context_start(
        &self,
        state: &StateStore,
        request: &ContextStartRequest,
        disclosure: Disclosure,
        scope: SourceScope<'_>,
        visible: &mut (impl SourceVisibility + ?Sized),
    ) -> Result<Value> {
        if !(MIN_START_BUDGET_TOKENS..=MAX_START_BUDGET_TOKENS).contains(&request.budget_tokens)
            || request.recent_limit == 0
            || request.recent_limit > MAX_START_RECENT_LIMIT
        {
            return Err(IntegrationError::InvalidArguments);
        }
        let remote = disclosure == Disclosure::Remote;
        let mut masked_total = 0usize;

        let snapshot = state.active_context_snapshot(scope, MAX_START_TOPICS, MAX_START_NOTES)?;
        let recent =
            self.index
                .recent_conversations_scoped(request.recent_limit, visible, scope)?;

        let mut topics: Vec<Value> = snapshot
            .topics
            .iter()
            .map(|t| {
                let title = prepare_text(&t.topic_title, 28, remote, &mut masked_total);
                let pct = (t.coverage_ratio * 100.0).round() as u32;
                let line = format!(
                    "{title}: {}n ({}/{} {pct}%)",
                    t.active_nodes, t.covered_sources, t.total_sources
                );
                json!({
                    "topic_slug": t.topic_slug,
                    "line": line,
                    "total_sources": t.total_sources,
                    "coverage_ratio": t.coverage_ratio,
                })
            })
            .collect();

        let mut notes: Vec<Value> = snapshot
            .current_notes
            .iter()
            .map(|n| {
                let title = prepare_text(&n.title, 40, remote, &mut masked_total);
                let summary = prepare_text(&n.summary, 48, remote, &mut masked_total);
                let replaces: Vec<String> = n
                    .replaces
                    .iter()
                    .map(|r| prepare_text(&r.title, 28, remote, &mut masked_total))
                    .collect();
                let mut obj = json!({
                    "key": n.canonical_key,
                    "kind": n.kind.as_str(),
                    "title": title,
                    "summary": summary,
                    "asserted_by": n.asserted_by.as_str(),
                    "source_ids": n.source_ids,
                });
                if !replaces.is_empty() {
                    obj["replaces"] = json!(replaces);
                }
                obj
            })
            .collect();

        let mut recent_chats: Vec<Value> = recent
            .chats
            .iter()
            .map(|c| {
                let title = prepare_text(&c.title, 30, remote, &mut masked_total);
                let last_owner_words = c
                    .last_owner_text
                    .as_deref()
                    .map(|t| prepare_text(t, 28, remote, &mut masked_total));
                json!({
                    "source_id": c.source_id,
                    "provider": c.provider,
                    "saved_on": short_date(&c.captured_at),
                    "title": title,
                    "last_owner_words": last_owner_words,
                })
            })
            .collect();

        let base_truncated =
            snapshot.topics_truncated || snapshot.notes_truncated || recent.has_more;
        let max_bytes = request.budget_tokens.saturating_mul(4);

        let mut trimmed_by_budget = false;
        let build = |topics: &[Value],
                     notes: &[Value],
                     recent_chats: &[Value],
                     truncated: bool,
                     masked_total: usize,
                     estimated_tokens: usize| {
            let mut val = json!({
                "notice": "Not complete history. Curated first; recent chats.",
                "budget_tokens": request.budget_tokens,
                "estimated_tokens": estimated_tokens,
                "topics": topics,
                "current_notes": notes,
                "recent_chats": recent_chats,
                "counts": {
                    "topics": topics.len(),
                    "notes": notes.len(),
                    "recent_chats": recent_chats.len(),
                },
                "truncated": truncated,
            });
            if remote {
                val["secret_shield"] = json!({"masked": masked_total});
            }
            val
        };

        // Measure the FULL wrapped MCP text size (compact `_mp_boundary`
        // included) so the response genuinely fits within budget_tokens.
        // Keep >= 3 notes, up to 10 one-line topics, and >= 15 recent chats
        // before trimming below those minimums for tiny explicit budgets.
        loop {
            let truncated = base_truncated || trimmed_by_budget;
            let probe = build(&topics, &notes, &recent_chats, truncated, masked_total, 0);
            let bytes = wrapped_len("context_start", &probe);
            if bytes <= max_bytes {
                let est = est_tokens(bytes);
                return Ok(build(
                    &topics,
                    &notes,
                    &recent_chats,
                    truncated,
                    masked_total,
                    est,
                ));
            }
            if notes.len() > 3 {
                notes.pop();
                trimmed_by_budget = true;
            } else if recent_chats.len() > 15 {
                recent_chats.pop();
                trimmed_by_budget = true;
            } else if topics.len() > 10 {
                topics.pop();
                trimmed_by_budget = true;
            } else if notes.len() > 1 {
                notes.pop();
                trimmed_by_budget = true;
            } else if recent_chats.len() > 1 {
                recent_chats.pop();
                trimmed_by_budget = true;
            } else if topics.len() > 1 {
                topics.pop();
                trimmed_by_budget = true;
            } else {
                let est = est_tokens(bytes);
                return Ok(build(
                    &topics,
                    &notes,
                    &recent_chats,
                    truncated,
                    masked_total,
                    est,
                ));
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn execute_context_query(
        &self,
        state: &StateStore,
        request: &ContextQueryRequest,
        disclosure: Disclosure,
        scope: SourceScope<'_>,
        visible: &mut (impl SourceVisibility + ?Sized),
        lease: UnlockLease,
        authorize_read: &mut impl FnMut() -> Result<()>,
    ) -> Result<Value> {
        let question = request.question.trim();
        if question.is_empty()
            || question.len() > MAX_QUESTION_BYTES
            || question.chars().any(char::is_control)
            || !(MIN_QUERY_BUDGET_TOKENS..=MAX_QUERY_BUDGET_TOKENS).contains(&request.budget_tokens)
        {
            return Err(IntegrationError::InvalidArguments);
        }
        if let Some(topic) = request.topic.as_deref() {
            if topic.is_empty() || topic.len() > 256 || topic.chars().any(char::is_control) {
                return Err(IntegrationError::InvalidArguments);
            }
        }
        let remote = disclosure == Disclosure::Remote;
        let mut masked_total = 0usize;

        // 1. Search active curated notes FIRST. Never store the question.
        let curated = state.search_curated_context(
            question,
            request.topic.as_deref(),
            scope,
            MAX_QUERY_NOTES,
        )?;

        let mut notes: Vec<Value> = curated
            .notes
            .iter()
            .map(|n| {
                let title = prepare_text(&n.title, 96, remote, &mut masked_total);
                let summary = prepare_text(&n.summary, 240, remote, &mut masked_total);
                let quote = n
                    .evidence_quote
                    .as_deref()
                    .map(|q| prepare_text(q, 140, remote, &mut masked_total));
                let replaces: Vec<Value> = n
                    .replaces
                    .iter()
                    .map(|r| {
                        json!({
                            "canonical_key": r.canonical_key,
                            "title": prepare_text(&r.title, 72, remote, &mut masked_total),
                            "summary": prepare_text(&r.summary, 120, remote, &mut masked_total),
                            "status": r.status.as_str(),
                        })
                    })
                    .collect();
                let mut item = json!({
                    "origin": "curated_note",
                    "curated": true,
                    "topic_slug": n.topic_slug,
                    "canonical_key": n.canonical_key,
                    "kind": n.kind.as_str(),
                    "title": title,
                    "summary": summary,
                    "status": n.status.as_str(),
                    "asserted_by": n.asserted_by.as_str(),
                    "source_ids": n.source_ids,
                });
                if let Some(quote) = quote {
                    item["evidence_quote"] = json!(quote);
                }
                if !replaces.is_empty() {
                    item["replaces"] = json!(replaces);
                }
                item
            })
            .collect();

        let topic_coverage: Vec<Value> = curated
            .matched_topics
            .iter()
            .map(|t| {
                json!({
                    "topic_slug": t.topic_slug,
                    "covered_sources": t.covered_sources,
                    "total_sources": t.total_sources,
                    "active_nodes": t.active_nodes,
                    "coverage_ratio": t.coverage_ratio,
                })
            })
            .collect();

        // 2. Raw chat fallback ONLY when curated notes do not answer directly.
        let mut raw_hits: Vec<Value> = Vec::new();
        let mut raw_truncated = false;
        let used_raw_fallback = !curated.strong_match;
        if used_raw_fallback {
            let terms = extract_query_terms(question);
            let queries = build_raw_queries(&terms);
            if !queries.is_empty() {
                let retrieval_req = RetrievalRequest {
                    queries: queries.clone(),
                    filters: RetrievalFilters::default(),
                    limit: MAX_QUERY_RAW_HITS * 2,
                };
                let mut found =
                    match self
                        .index
                        .retrieve_scoped(&retrieval_req, &mut *visible, scope)
                    {
                        Ok(resp) => resp,
                        Err(IndexError::InvalidQuery) => abadika_index::RetrievalResponse {
                            hits: Vec::new(),
                            candidate_count: 0,
                            truncated: false,
                        },
                        Err(err) => return Err(err.into()),
                    };
                // Keep at most one hit per conversation so one long chat does
                // not crowd out other relevant conversations.
                let mut seen_sources = std::collections::BTreeSet::new();
                found
                    .hits
                    .retain(|h| seen_sources.insert(h.source_id.clone()));
                raw_truncated = found.truncated || found.hits.len() > MAX_QUERY_RAW_HITS;
                found.hits.truncate(MAX_QUERY_RAW_HITS);

                if remote && !found.hits.is_empty() {
                    let mut check = || self.check_index(lease, authorize_read);
                    masked_total +=
                        self.mask_remote_snippets(&mut found.hits, &queries, &mut check)?;
                }
                let revs: Vec<(String, String)> = found
                    .hits
                    .iter()
                    .map(|h| (h.source_id.clone(), h.snapshot_id.clone()))
                    .collect();
                let owner_texts = self.index.latest_owner_texts(&revs)?;

                for hit in found.hits {
                    let title = prepare_text(&hit.title, 72, remote, &mut masked_total);
                    let snippet = if remote {
                        hit.snippet
                    } else {
                        normalize_whitespace(&hit.snippet)
                    };
                    let last_owner_words = owner_texts
                        .get(&(hit.source_id.clone(), hit.snapshot_id.clone()))
                        .map(|t| prepare_text(t, 160, remote, &mut masked_total));
                    let mut item = json!({
                        "origin": "raw_chat",
                        "curated": false,
                        "source_id": hit.source_id,
                        "archive_id": hit.archive_id,
                        "snapshot_id": hit.snapshot_id,
                        "provider": hit.provider,
                        "captured_at": hit.captured_at,
                        "message_id": hit.message_id,
                        "role": hit.role,
                        "title": title,
                        "snippet": snippet,
                    });
                    if let Some(words) = last_owner_words {
                        item["last_owner_words"] = json!(words);
                    }
                    raw_hits.push(item);
                }
            }
        }

        let base_truncated = curated.notes_truncated || raw_truncated;
        let max_bytes = request.budget_tokens.saturating_mul(4);
        let mut trimmed_by_budget = false;

        let build = |notes: &[Value],
                     raw_hits: &[Value],
                     truncated: bool,
                     masked_total: usize,
                     estimated_tokens: usize| {
            let mut val = json!({
                "budget_tokens": request.budget_tokens,
                "estimated_tokens": estimated_tokens,
                "used_raw_fallback": used_raw_fallback,
                "topic_coverage": topic_coverage,
                "notes": notes,
                "raw_hits": raw_hits,
                "counts": {
                    "notes": notes.len(),
                    "raw_hits": raw_hits.len(),
                },
                "truncated": truncated,
            });
            if remote {
                val["secret_shield"] = json!({"masked": masked_total});
            }
            val
        };

        loop {
            let truncated = base_truncated || trimmed_by_budget;
            let probe = build(&notes, &raw_hits, truncated, masked_total, 0);
            let bytes = wrapped_len("context_query", &probe);
            if bytes <= max_bytes {
                let est = est_tokens(bytes);
                return Ok(build(&notes, &raw_hits, truncated, masked_total, est));
            }
            if raw_hits.len() > 2 {
                raw_hits.pop();
                trimmed_by_budget = true;
            } else if notes.len() > 2 {
                notes.pop();
                trimmed_by_budget = true;
            } else if raw_hits.len() > 1 {
                raw_hits.pop();
                trimmed_by_budget = true;
            } else if notes.len() > 1 {
                notes.pop();
                trimmed_by_budget = true;
            } else if !raw_hits.is_empty() {
                raw_hits.pop();
                trimmed_by_budget = true;
            } else {
                let est = est_tokens(bytes);
                return Ok(build(&notes, &raw_hits, truncated, masked_total, est));
            }
        }
    }
}
