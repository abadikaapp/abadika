//! WP45: read-only curated context queries for `context_start` and `context_query`.
//!
//! Zero schema changes (only WP48 may raise `state-core`'s schema version).
//! Every count, topic list, node list, replacement reference, and truncation
//! flag is computed strictly AFTER filtering out redacted/forgotten sources and
//! sources outside the caller's `SourceScope`.
use crate::curated::{
    load_node_aliases, load_node_all_evidence, load_node_rev_evidence, CuratedNodeKind,
    CuratedNodeStatus,
};
use crate::source_redaction::source_is_redacted;
use crate::topics::{resolve_topic_by_id_or_slug, AssertionSource, Topic};
use crate::{Result, SourceScope, StateError, StateStore};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ContextTopicSummary {
    pub topic_id: String,
    pub topic_slug: String,
    pub topic_title: String,
    pub total_sources: usize,
    pub covered_sources: usize,
    pub active_nodes: usize,
    pub coverage_ratio: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ContextReplacedRef {
    pub node_id: String,
    pub canonical_key: String,
    pub title: String,
    pub summary: String,
    pub status: CuratedNodeStatus,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ContextNoteView {
    pub node_id: String,
    pub canonical_key: String,
    pub topic_id: String,
    pub topic_slug: String,
    pub topic_title: String,
    pub kind: CuratedNodeKind,
    pub title: String,
    pub summary: String,
    pub status: CuratedNodeStatus,
    pub rev: i64,
    pub asserted_by: AssertionSource,
    pub source_ids: Vec<String>,
    pub updated_at_ms: i64,
    /// Only visible, non-redacted replaced nodes appear here.
    pub replaces: Vec<ContextReplacedRef>,
    /// Short evidence quote from the current revision, if stored.
    /// Remote callers MUST mask secrets before truncating.
    pub evidence_quote: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ActiveContextSnapshot {
    pub topics: Vec<ContextTopicSummary>,
    pub topics_truncated: bool,
    pub current_notes: Vec<ContextNoteView>,
    pub notes_truncated: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CuratedContextSearch {
    pub notes: Vec<ContextNoteView>,
    pub notes_truncated: bool,
    pub matched_topics: Vec<ContextTopicSummary>,
    /// True when curated active notes appear to directly answer the question,
    /// so callers may omit raw chat fallback hits.
    pub strong_match: bool,
}

struct RawNodeRow {
    id: String,
    canonical_key: String,
    kind: CuratedNodeKind,
    current_rev: i64,
    title: String,
    summary: String,
    body: Option<String>,
    status: CuratedNodeStatus,
    supersedes_node_id: Option<String>,
    asserted_by: AssertionSource,
    updated_at_ms: i64,
    aliases: Vec<String>,
    current_rev_sources: Vec<String>,
    all_sources: Vec<String>,
    evidence_quote: Option<String>,
}

fn sources_visible(db: &Connection, sources: &[String], scope: SourceScope<'_>) -> Result<bool> {
    for source in sources {
        if !scope.permits(source) || source_is_redacted(db, source)? {
            return Ok(false);
        }
    }
    Ok(true)
}

fn load_visible_topic_sources(
    db: &Connection,
    topic_id: &str,
    scope: SourceScope<'_>,
) -> Result<Vec<String>> {
    let mut stmt = db.prepare(
        "SELECT tm.source_ref
         FROM topic_memberships tm
         JOIN topics t ON t.id = tm.topic_id
         WHERE tm.topic_id = ?1
           AND t.lifecycle = 'active'
           AND tm.member_kind = 'source'
           AND tm.status = 'active'
           AND tm.source_ref IS NOT NULL
         ORDER BY tm.source_ref",
    )?;
    let candidates = stmt
        .query_map([topic_id], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut visible = Vec::with_capacity(candidates.len());
    for sid in candidates {
        if scope.permits(&sid) && !source_is_redacted(db, &sid)? {
            visible.push(sid);
        }
    }
    Ok(visible)
}

fn load_visible_nodes_for_topic(
    db: &Connection,
    topic_id: &str,
    scope: SourceScope<'_>,
) -> Result<Vec<RawNodeRow>> {
    let mut stmt = db.prepare(
        "SELECT id, topic_id, canonical_key, kind, current_rev, title, summary, body,
                status, supersedes_node_id, asserted_by, updated_at_ms
         FROM curated_nodes
         WHERE topic_id = ?1
         ORDER BY updated_at_ms DESC, canonical_key ASC",
    )?;
    let rows = stmt
        .query_map([topic_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, i64>(11)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut out = Vec::new();
    for row in rows {
        let id = row.0;
        let current_rev = row.4;
        let all_evidence = load_node_all_evidence(db, &id)?;
        let all_sources: Vec<String> = all_evidence
            .into_iter()
            .map(|(_, span)| span.src)
            .collect::<BTreeSet<String>>()
            .into_iter()
            .collect();
        if all_sources.is_empty() || !sources_visible(db, &all_sources, scope)? {
            continue;
        }
        let rev_evidence = load_node_rev_evidence(db, &id, current_rev)?;
        let evidence_quote = rev_evidence.iter().find_map(|s| s.quote.clone());
        let current_rev_sources: Vec<String> = rev_evidence
            .into_iter()
            .map(|span| span.src)
            .collect::<BTreeSet<String>>()
            .into_iter()
            .collect();
        let aliases = load_node_aliases(db, &id)?;
        out.push(RawNodeRow {
            id,
            canonical_key: row.2,
            kind: CuratedNodeKind::parse(&row.3).map_err(|_| StateError::Corrupt)?,
            current_rev,
            title: row.5,
            summary: row.6,
            body: row.7,
            status: CuratedNodeStatus::parse(&row.8)?,
            supersedes_node_id: row.9,
            asserted_by: AssertionSource::parse(&row.10)?,
            updated_at_ms: row.11,
            aliases,
            current_rev_sources,
            all_sources,
            evidence_quote,
        });
    }
    Ok(out)
}

fn load_supersedes_edges(
    db: &Connection,
    topic_id: &str,
    visible_node_ids: &HashSet<String>,
    scope: SourceScope<'_>,
) -> Result<HashMap<String, Vec<String>>> {
    let mut stmt = db.prepare(
        "SELECT id, from_node_id, to_node_id
         FROM curated_edges
         WHERE topic_id = ?1 AND rel = 'supersedes' AND status = 'active'",
    )?;
    let rows = stmt
        .query_map([topic_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for (edge_id, from_id, to_id) in rows {
        if !visible_node_ids.contains(&from_id) || !visible_node_ids.contains(&to_id) {
            continue;
        }
        let sources: Vec<String> = crate::curated::load_edge_evidence(db, &edge_id)?
            .into_iter()
            .map(|s| s.src)
            .collect();
        if sources.is_empty() || !sources_visible(db, &sources, scope)? {
            continue;
        }
        map.entry(from_id).or_default().push(to_id);
    }
    Ok(map)
}

fn build_topic_summary(
    topic: &Topic,
    visible_sources: &[String],
    visible_nodes: &[RawNodeRow],
) -> ContextTopicSummary {
    let mut covered_set: BTreeSet<&str> = BTreeSet::new();
    let mut active_nodes = 0usize;
    for node in visible_nodes {
        if node.status != CuratedNodeStatus::Retired {
            for sid in &node.all_sources {
                covered_set.insert(sid.as_str());
            }
        }
        if node.status == CuratedNodeStatus::Active {
            active_nodes += 1;
        }
    }
    let total_sources = visible_sources.len();
    let covered_sources = visible_sources
        .iter()
        .filter(|sid| covered_set.contains(sid.as_str()))
        .count();
    let coverage_ratio = if total_sources > 0 {
        ((covered_sources as f64 / total_sources as f64) * 100.0).round() / 100.0
    } else {
        0.0
    };
    ContextTopicSummary {
        topic_id: topic.id.clone(),
        topic_slug: topic.slug.clone(),
        topic_title: topic.name.clone(),
        total_sources,
        covered_sources,
        active_nodes,
        coverage_ratio,
    }
}

fn load_replaced_refs(
    db: &Connection,
    node: &RawNodeRow,
    nodes_by_id: &HashMap<&str, &RawNodeRow>,
    edge_supersedes: &HashMap<String, Vec<String>>,
    scope: SourceScope<'_>,
) -> Result<Vec<ContextReplacedRef>> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut target_ids: Vec<String> = Vec::new();
    if let Some(old_id) = &node.supersedes_node_id {
        if seen.insert(old_id.clone()) {
            target_ids.push(old_id.clone());
        }
    }
    if let Some(list) = edge_supersedes.get(&node.id) {
        for old_id in list {
            if seen.insert(old_id.clone()) {
                target_ids.push(old_id.clone());
            }
        }
    }
    let mut refs = Vec::new();
    for old_id in target_ids {
        if let Some(old) = nodes_by_id.get(old_id.as_str()) {
            refs.push(ContextReplacedRef {
                node_id: old.id.clone(),
                canonical_key: old.canonical_key.clone(),
                title: old.title.clone(),
                summary: old.summary.clone(),
                status: old.status,
            });
            continue;
        }
        // Cross-topic superseded node: check its visibility strictly before emitting.
        let cross: Option<(String, String, String, String, String)> = db
            .query_row(
                "SELECT id, canonical_key, title, summary, status FROM curated_nodes WHERE id = ?1",
                params![old_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        if let Some((cid, ckey, ctitle, csummary, cstatus)) = cross {
            let all_sources: Vec<String> = load_node_all_evidence(db, &cid)?
                .into_iter()
                .map(|(_, s)| s.src)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            if !all_sources.is_empty() && sources_visible(db, &all_sources, scope)? {
                refs.push(ContextReplacedRef {
                    node_id: cid,
                    canonical_key: ckey,
                    title: ctitle,
                    summary: csummary,
                    status: CuratedNodeStatus::parse(&cstatus)?,
                });
            }
        }
    }
    Ok(refs)
}

fn to_note_view(
    db: &Connection,
    topic: &Topic,
    node: &RawNodeRow,
    nodes_by_id: &HashMap<&str, &RawNodeRow>,
    edge_supersedes: &HashMap<String, Vec<String>>,
    scope: SourceScope<'_>,
) -> Result<ContextNoteView> {
    let replaces = load_replaced_refs(db, node, nodes_by_id, edge_supersedes, scope)?;
    Ok(ContextNoteView {
        node_id: node.id.clone(),
        canonical_key: node.canonical_key.clone(),
        topic_id: topic.id.clone(),
        topic_slug: topic.slug.clone(),
        topic_title: topic.name.clone(),
        kind: node.kind,
        title: node.title.clone(),
        summary: node.summary.clone(),
        status: node.status,
        rev: node.current_rev,
        asserted_by: node.asserted_by,
        source_ids: node.current_rev_sources.clone(),
        updated_at_ms: node.updated_at_ms,
        replaces,
        evidence_quote: node.evidence_quote.clone(),
    })
}

/// Generic EN + ID stop words removed when tokenizing natural-language queries
/// for deterministic lexical matching.
fn is_stop_word(word: &str) -> bool {
    matches!(
        word,
        // English
        "the" | "and" | "for" | "are" | "but" | "not" | "you" | "all" | "can" | "had"
        | "her" | "was" | "one" | "our" | "out" | "has" | "have" | "been" | "were"
        | "they" | "this" | "that" | "with" | "from" | "what" | "when" | "where" | "which"
        | "who" | "whom" | "whose" | "why" | "how" | "does" | "did" | "will" | "would"
        | "should" | "could" | "about" | "into" | "onto" | "upon" | "during" | "after"
        | "before" | "between" | "now" | "then" | "than" | "also" | "just" | "very"
        | "more" | "most" | "some" | "any" | "each" | "many" | "much" | "like" | "make"
        | "use" | "using" | "used" | "work" | "worked" | "felt" | "best" | "big" | "often"
        | "long" | "continue" | "discussed" | "discuss" | "pick" | "chat" | "notes"
        | "conversation" | "remember" | "said" | "know" | "need" | "want"
        // Indonesian
        | "dan" | "yang" | "untuk" | "dari" | "ini" | "itu" | "dengan" | "pada" | "adalah"
        | "atau" | "juga" | "akan" | "bisa" | "ada" | "tidak" | "bukan" | "sudah" | "belum"
        | "kita" | "kami" | "saya" | "aku" | "kamu" | "anda" | "mereka" | "dia" | "nya"
        | "apa" | "berapa" | "kapan" | "siapa" | "mana" | "dimana" | "bagaimana" | "mengapa"
        | "kenapa" | "sekarang" | "kemarin" | "tadi" | "lalu" | "nanti" | "saat" | "ketika"
        | "setiap" | "supaya" | "agar" | "karena" | "kalau" | "jika" | "harus" | "perlu"
        | "mau" | "ingin" | "lagi" | "saja" | "dulu" | "lebih" | "kurang" | "paling"
        | "lanjut" | "lanjutkan" | "teruskan" | "obrolan" | "pembahasan" | "soal" | "tentang"
        | "hari" | "jam" | "tanggal" | "jenis" | "area" | "cara" | "bagian" | "minimal"
    )
}

/// Extract deterministic, deduplicated content terms from a natural-language
/// question (EN or ID), preserving numbers and short technical tokens >= 2 chars.
pub fn extract_query_terms(text: &str) -> Vec<String> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut terms = Vec::new();
    for raw in text.split(|c: char| !c.is_alphanumeric() && c != '.' && c != '-') {
        let trimmed = raw.trim_matches(|c: char| c == '.' || c == '-');
        let lower = trimmed.to_ascii_lowercase();
        let len = lower.chars().count();
        if len < 2 || is_stop_word(&lower) {
            continue;
        }
        if seen.insert(lower.clone()) {
            terms.push(lower);
        }
    }
    terms
}

impl StateStore {
    /// Returns active topics (one summary per topic) and the most recently
    /// updated active curated notes, all strictly scoped and redaction-filtered.
    pub fn active_context_snapshot(
        &self,
        scope: SourceScope<'_>,
        max_topics: usize,
        max_notes: usize,
    ) -> Result<ActiveContextSnapshot> {
        let all_topics = self.list_topics(None, false, crate::topics::MAX_TOPICS_PAGE)?;
        let db = self.read_connection()?;

        let mut visible_topics: Vec<(ContextTopicSummary, usize)> = Vec::new();
        let mut all_active_notes: Vec<(i64, ContextNoteView)> = Vec::new();

        for topic in &all_topics {
            let visible_sources = load_visible_topic_sources(&db, &topic.id, scope)?;
            let visible_nodes = load_visible_nodes_for_topic(&db, &topic.id, scope)?;
            if visible_sources.is_empty()
                && !visible_nodes
                    .iter()
                    .any(|n| n.status == CuratedNodeStatus::Active)
            {
                continue;
            }
            let summary = build_topic_summary(topic, &visible_sources, &visible_nodes);
            let latest_update = visible_nodes
                .iter()
                .filter(|n| n.status == CuratedNodeStatus::Active)
                .map(|n| n.updated_at_ms)
                .max()
                .unwrap_or(0);
            visible_topics.push((summary, latest_update as usize));

            let visible_ids: HashSet<String> = visible_nodes.iter().map(|n| n.id.clone()).collect();
            let nodes_by_id: HashMap<&str, &RawNodeRow> =
                visible_nodes.iter().map(|n| (n.id.as_str(), n)).collect();
            let edge_supersedes = load_supersedes_edges(&db, &topic.id, &visible_ids, scope)?;

            for node in visible_nodes
                .iter()
                .filter(|n| n.status == CuratedNodeStatus::Active)
            {
                let view = to_note_view(&db, topic, node, &nodes_by_id, &edge_supersedes, scope)?;
                all_active_notes.push((node.updated_at_ms, view));
            }
        }

        visible_topics.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| a.0.topic_slug.cmp(&b.0.topic_slug))
        });
        let topics_truncated = visible_topics.len() > max_topics;
        let topics = visible_topics
            .into_iter()
            .take(max_topics)
            .map(|(s, _)| s)
            .collect();

        all_active_notes.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.canonical_key.cmp(&b.1.canonical_key))
        });
        let notes_truncated = all_active_notes.len() > max_notes;
        let current_notes = all_active_notes
            .into_iter()
            .take(max_notes)
            .map(|(_, n)| n)
            .collect();

        Ok(ActiveContextSnapshot {
            topics,
            topics_truncated,
            current_notes,
            notes_truncated,
        })
    }

    /// Searches active curated notes deterministically for a natural-language
    /// question. Only active notes are returned, each carrying visible `replaces`
    /// references to any superseded node it replaced.
    pub fn search_curated_context(
        &self,
        question: &str,
        topic_filter: Option<&str>,
        scope: SourceScope<'_>,
        max_notes: usize,
    ) -> Result<CuratedContextSearch> {
        let terms = extract_query_terms(question);
        let db = self.read_connection()?;
        let topics: Vec<Topic> = if let Some(filter) = topic_filter {
            match resolve_topic_by_id_or_slug(&db, filter)? {
                Some(topic) => vec![topic],
                None => {
                    return Ok(CuratedContextSearch {
                        notes: Vec::new(),
                        notes_truncated: false,
                        matched_topics: Vec::new(),
                        strong_match: false,
                    });
                }
            }
        } else {
            self.list_topics(None, false, crate::topics::MAX_TOPICS_PAGE)?
        };

        let mut scored: Vec<(usize, usize, ContextNoteView)> = Vec::new();
        let mut topic_summaries: BTreeMap<String, ContextTopicSummary> = BTreeMap::new();
        let mut matched_topic_ids: BTreeSet<String> = BTreeSet::new();

        for topic in &topics {
            let visible_sources = load_visible_topic_sources(&db, &topic.id, scope)?;
            let visible_nodes = load_visible_nodes_for_topic(&db, &topic.id, scope)?;
            if visible_sources.is_empty()
                && !visible_nodes
                    .iter()
                    .any(|n| n.status == CuratedNodeStatus::Active)
            {
                continue;
            }
            let t_summary = build_topic_summary(topic, &visible_sources, &visible_nodes);
            if topic_filter.is_some() {
                matched_topic_ids.insert(topic.id.clone());
            }
            let topic_haystack = format!("{} {}", topic.slug, topic.name).to_ascii_lowercase();
            let visible_ids: HashSet<String> = visible_nodes.iter().map(|n| n.id.clone()).collect();
            let nodes_by_id: HashMap<&str, &RawNodeRow> =
                visible_nodes.iter().map(|n| (n.id.as_str(), n)).collect();
            let edge_supersedes = load_supersedes_edges(&db, &topic.id, &visible_ids, scope)?;

            for node in visible_nodes
                .iter()
                .filter(|n| n.status == CuratedNodeStatus::Active)
            {
                let title_l = node.title.to_ascii_lowercase();
                let aliases_l = node.aliases.join(" ").to_ascii_lowercase();
                let summary_l = node.summary.to_ascii_lowercase();
                let body_l = node.body.as_deref().unwrap_or("").to_ascii_lowercase();
                let quote_l = node
                    .evidence_quote
                    .as_deref()
                    .unwrap_or("")
                    .to_ascii_lowercase();

                let mut score = 0usize;
                let mut distinct_hits = 0usize;
                for term in &terms {
                    let mut hit = false;
                    if title_l.contains(term.as_str()) {
                        score += 4;
                        hit = true;
                    }
                    if aliases_l.contains(term.as_str()) {
                        score += 3;
                        hit = true;
                    }
                    if summary_l.contains(term.as_str()) {
                        score += 2;
                        hit = true;
                    }
                    if body_l.contains(term.as_str()) {
                        score += 1;
                        hit = true;
                    }
                    if quote_l.contains(term.as_str()) {
                        score += 1;
                        hit = true;
                    }
                    if topic_haystack.contains(term.as_str()) {
                        score += 1;
                        hit = true;
                    }
                    if hit {
                        distinct_hits += 1;
                    }
                }
                if distinct_hits == 0 || score == 0 {
                    continue;
                }
                // Ignore a lone accidental topic-title match (score == 1) when
                // the query has multiple content terms.
                if terms.len() >= 2 && score == 1 {
                    continue;
                }
                matched_topic_ids.insert(topic.id.clone());
                let view = to_note_view(&db, topic, node, &nodes_by_id, &edge_supersedes, scope)?;
                scored.push((distinct_hits, score, view));
            }
            topic_summaries.insert(topic.id.clone(), t_summary);
        }

        scored.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| b.2.updated_at_ms.cmp(&a.2.updated_at_ms))
                .then_with(|| a.2.canonical_key.cmp(&b.2.canonical_key))
        });

        let best_distinct = scored.first().map(|s| s.0).unwrap_or(0);
        let best_score = scored.first().map(|s| s.1).unwrap_or(0);
        let coverage = if terms.is_empty() {
            0.0
        } else {
            best_distinct as f64 / terms.len() as f64
        };
        let strong_match = !scored.is_empty()
            && best_score >= 4
            && ((best_distinct >= 2 && coverage >= 0.4)
                || (terms.len() <= 2 && best_distinct >= 1 && best_score >= 4));

        let notes_truncated = scored.len() > max_notes;
        let notes = scored
            .into_iter()
            .take(max_notes)
            .map(|(_, _, view)| view)
            .collect();
        let matched_topics = matched_topic_ids
            .into_iter()
            .filter_map(|id| topic_summaries.remove(&id))
            .collect();

        Ok(CuratedContextSearch {
            notes,
            notes_truncated,
            matched_topics,
            strong_match,
        })
    }
}
