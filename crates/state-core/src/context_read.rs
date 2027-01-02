//! WP45: read-only curated context queries for `context_start` and `context_query`.
//!
//! Zero schema changes (only WP48 may raise `state-core`'s schema version).
//! Uses bulk queries (no N+1 per node) so 500+ notes across 20+ topics load in
//! a few milliseconds. Every count, topic list, node list, replacement
//! reference, and truncation flag is computed strictly AFTER filtering out
//! redacted/forgotten sources and sources outside the caller's `SourceScope`.
use crate::curated::{CuratedNodeKind, CuratedNodeStatus};
use crate::topics::{resolve_topic_by_id_or_slug, AssertionSource, Topic};
use crate::{Result, SourceScope, StateError, StateStore};
use rusqlite::Connection;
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
    /// True ONLY when a single visible active note contains ALL content words
    /// of a question with at least two content words (whole-word match,
    /// excluding the topic's name). Single-word questions always keep raw
    /// chat fallback enabled so a broad term is never cut off.
    pub strong_match: bool,
}

struct BulkNode {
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
    visible: bool,
}

struct BulkGraph {
    redacted: HashSet<String>,
    topic_sources: HashMap<String, Vec<String>>,
    nodes: HashMap<String, BulkNode>,
    topic_node_ids: HashMap<String, Vec<String>>,
    /// from_node_id -> visible `supersedes` target node IDs.
    edge_supersedes: HashMap<String, Vec<String>>,
}

impl BulkGraph {
    fn load(db: &Connection, scope: SourceScope<'_>, only_topic_id: Option<&str>) -> Result<Self> {
        // 1. All redacted source IDs via existing validated tombstone helper (fail closed).
        let redacted: HashSet<String> =
            crate::source_redaction::redacted_source_ids_connection(db)?
                .into_iter()
                .collect();

        let is_visible_src = |sid: &str| scope.permits(sid) && !redacted.contains(sid);

        // 2. Active topic source memberships (one query).
        let mut topic_sources: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut stmt = db.prepare(
                "SELECT tm.topic_id, tm.source_ref
                 FROM topic_memberships tm
                 JOIN topics t ON t.id = tm.topic_id
                 WHERE t.lifecycle = 'active'
                   AND tm.member_kind = 'source'
                   AND tm.status = 'active'
                   AND tm.source_ref IS NOT NULL
                 ORDER BY tm.source_ref",
            )?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (tid, sid) = row?;
                if only_topic_id.is_some_and(|only| only != tid) {
                    continue;
                }
                if is_visible_src(&sid) {
                    topic_sources.entry(tid).or_default().push(sid);
                }
            }
        }

        // 3. All curated nodes (one query; we keep all so cross-topic
        // `replaces` references can be checked cleanly in memory!).
        let mut nodes: HashMap<String, BulkNode> = HashMap::new();
        let mut topic_node_ids: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut stmt = db.prepare(
                "SELECT id, topic_id, canonical_key, kind, current_rev, title, summary, body,
                        status, supersedes_node_id, asserted_by, updated_at_ms
                 FROM curated_nodes
                 ORDER BY updated_at_ms DESC, canonical_key ASC",
            )?;
            let rows = stmt.query_map([], |r| {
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
            })?;
            for row in rows {
                let row = row?;
                let id = row.0;
                let tid = row.1;
                topic_node_ids
                    .entry(tid.clone())
                    .or_default()
                    .push(id.clone());
                nodes.insert(
                    id.clone(),
                    BulkNode {
                        id,
                        canonical_key: row.2,
                        kind: CuratedNodeKind::parse(&row.3).map_err(|_| StateError::Corrupt)?,
                        current_rev: row.4,
                        title: row.5,
                        summary: row.6,
                        body: row.7,
                        status: CuratedNodeStatus::parse(&row.8)?,
                        supersedes_node_id: row.9,
                        asserted_by: AssertionSource::parse(&row.10)?,
                        updated_at_ms: row.11,
                        aliases: Vec::new(),
                        current_rev_sources: Vec::new(),
                        all_sources: Vec::new(),
                        evidence_quote: None,
                        visible: false,
                    },
                );
            }
        }

        // 4. All node evidence spans (one query).
        {
            let mut stmt = db.prepare(
                "SELECT node_id, rev, ordinal, source_ref, quote
                 FROM curated_node_evidence_spans
                 ORDER BY node_id, rev, ordinal",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            })?;
            for row in rows {
                let (node_id, rev, src, quote) = row?;
                if let Some(node) = nodes.get_mut(&node_id) {
                    node.all_sources.push(src.clone());
                    if rev == node.current_rev {
                        node.current_rev_sources.push(src);
                        if node.evidence_quote.is_none() {
                            node.evidence_quote = quote;
                        }
                    }
                }
            }
        }

        // Finalize deduplicated sources & visibility flag per node.
        for node in nodes.values_mut() {
            node.all_sources.sort();
            node.all_sources.dedup();
            node.current_rev_sources.sort();
            node.current_rev_sources.dedup();
            node.visible =
                !node.all_sources.is_empty() && node.all_sources.iter().all(|s| is_visible_src(s));
        }

        // 5. All node aliases (one query).
        {
            let mut stmt =
                db.prepare("SELECT node_id, alias FROM curated_node_aliases ORDER BY alias")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (nid, alias) = row?;
                if let Some(node) = nodes.get_mut(&nid) {
                    node.aliases.push(alias);
                }
            }
        }

        // 6. Active `supersedes` edges and their evidence (one query).
        let mut edge_supersedes: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut edge_sources: HashMap<String, Vec<String>> = HashMap::new();
            let mut stmt = db.prepare(
                "SELECT es.edge_id, es.source_ref
                 FROM curated_edge_evidence_spans es
                 JOIN curated_edges e ON e.id = es.edge_id
                 WHERE e.rel = 'supersedes' AND e.status = 'active'",
            )?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (eid, src) = row?;
                edge_sources.entry(eid).or_default().push(src);
            }
            drop(stmt);

            let mut stmt = db.prepare(
                "SELECT id, from_node_id, to_node_id
                 FROM curated_edges
                 WHERE rel = 'supersedes' AND status = 'active'",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            for row in rows {
                let (eid, from_id, to_id) = row?;
                let from_ok = nodes.get(&from_id).is_some_and(|n| n.visible);
                let to_ok = nodes.get(&to_id).is_some_and(|n| n.visible);
                let ev_ok = edge_sources
                    .get(&eid)
                    .is_some_and(|list| !list.is_empty() && list.iter().all(|s| is_visible_src(s)));
                if from_ok && to_ok && ev_ok {
                    edge_supersedes.entry(from_id).or_default().push(to_id);
                }
            }
        }

        Ok(Self {
            redacted,
            topic_sources,
            nodes,
            topic_node_ids,
            edge_supersedes,
        })
    }

    fn replaced_refs(&self, node: &BulkNode) -> Vec<ContextReplacedRef> {
        let mut seen = BTreeSet::new();
        let mut out = Vec::new();
        let mut push_id = |old_id: &str| {
            if !seen.insert(old_id.to_owned()) {
                return;
            }
            if let Some(old) = self.nodes.get(old_id) {
                if old.visible {
                    out.push(ContextReplacedRef {
                        node_id: old.id.clone(),
                        canonical_key: old.canonical_key.clone(),
                        title: old.title.clone(),
                        summary: old.summary.clone(),
                        status: old.status,
                    });
                }
            }
        };
        if let Some(old_id) = &node.supersedes_node_id {
            push_id(old_id);
        }
        if let Some(list) = self.edge_supersedes.get(&node.id) {
            for old_id in list {
                push_id(old_id);
            }
        }
        out
    }

    fn topic_summary(&self, topic: &Topic) -> Option<ContextTopicSummary> {
        let visible_sources = self
            .topic_sources
            .get(&topic.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let ids = self
            .topic_node_ids
            .get(&topic.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let mut covered_set: BTreeSet<&str> = BTreeSet::new();
        let mut active_nodes = 0usize;
        for id in ids {
            let Some(node) = self.nodes.get(id) else {
                continue;
            };
            if !node.visible {
                continue;
            }
            if node.status != CuratedNodeStatus::Retired {
                for sid in &node.all_sources {
                    if !self.redacted.contains(sid) {
                        covered_set.insert(sid.as_str());
                    }
                }
            }
            if node.status == CuratedNodeStatus::Active {
                active_nodes += 1;
            }
        }
        if visible_sources.is_empty() && active_nodes == 0 {
            return None;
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
        Some(ContextTopicSummary {
            topic_id: topic.id.clone(),
            topic_slug: topic.slug.clone(),
            topic_title: topic.name.clone(),
            total_sources,
            covered_sources,
            active_nodes,
            coverage_ratio,
        })
    }

    fn note_view(&self, topic: &Topic, node: &BulkNode) -> ContextNoteView {
        ContextNoteView {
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
            replaces: self.replaced_refs(node),
            evidence_quote: node.evidence_quote.clone(),
        }
    }
}

/// Generic EN + ID function/stop words only (no domain or test-question nouns).
fn is_stop_word(word: &str) -> bool {
    matches!(
        word,
        // English function words
        "the" | "and" | "for" | "are" | "but" | "not" | "you" | "all" | "can" | "had"
        | "her" | "was" | "one" | "our" | "out" | "has" | "have" | "been" | "were"
        | "they" | "this" | "that" | "with" | "from" | "what" | "when" | "where" | "which"
        | "who" | "whom" | "whose" | "why" | "how" | "does" | "did" | "will" | "would"
        | "should" | "could" | "about" | "into" | "onto" | "upon" | "during" | "after"
        | "before" | "between" | "now" | "then" | "than" | "also" | "just" | "very"
        | "more" | "most" | "some" | "any" | "each" | "many" | "much" | "like" | "make"
        | "use" | "using" | "used" | "is" | "in" | "on" | "at" | "to" | "of" | "by"
        | "we" | "do" | "it" | "my" | "be" | "an" | "as" | "or"
        // Indonesian function words
        | "dan" | "yang" | "untuk" | "dari" | "ini" | "itu" | "dengan" | "pada" | "adalah"
        | "atau" | "juga" | "akan" | "bisa" | "ada" | "tidak" | "bukan" | "sudah" | "belum"
        | "kita" | "kami" | "saya" | "aku" | "kamu" | "anda" | "mereka" | "dia" | "nya"
        | "apa" | "berapa" | "kapan" | "siapa" | "mana" | "dimana" | "bagaimana" | "mengapa"
        | "kenapa" | "sekarang" | "saat" | "ketika" | "setiap" | "supaya" | "agar" | "karena"
        | "kalau" | "jika" | "harus" | "perlu" | "mau" | "ingin" | "lagi" | "saja" | "dulu"
        | "lebih" | "kurang" | "paling" | "di" | "ke" | "soal" | "tentang" | "lanjutkan"
        | "continue"
    )
}

/// Extract deterministic, deduplicated whole-word content terms from text.
pub fn extract_query_terms(text: &str) -> Vec<String> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut terms = Vec::new();
    for raw in text.split(|c: char| !c.is_alphanumeric()) {
        let lower = raw.to_ascii_lowercase();
        if lower.chars().count() < 2 || is_stop_word(&lower) {
            continue;
        }
        if seen.insert(lower.clone()) {
            terms.push(lower);
        }
    }
    terms
}

/// Tokenize text into a set of lowercased whole alphanumeric words.
fn word_set(text: &str) -> HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| w.to_ascii_lowercase())
        .collect()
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
        let graph = BulkGraph::load(&db, scope, None)?;

        let mut visible_topics: Vec<(ContextTopicSummary, i64)> = Vec::new();
        let mut all_active_notes: Vec<(i64, ContextNoteView)> = Vec::new();

        for topic in &all_topics {
            let Some(summary) = graph.topic_summary(topic) else {
                continue;
            };
            let mut latest_update = 0i64;
            if let Some(ids) = graph.topic_node_ids.get(&topic.id) {
                for id in ids {
                    let Some(node) = graph.nodes.get(id) else {
                        continue;
                    };
                    if !node.visible || node.status != CuratedNodeStatus::Active {
                        continue;
                    }
                    if node.updated_at_ms > latest_update {
                        latest_update = node.updated_at_ms;
                    }
                    all_active_notes.push((node.updated_at_ms, graph.note_view(topic, node)));
                }
            }
            visible_topics.push((summary, latest_update));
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
    /// question using whole-word matching on the note's own fields (NOT the
    /// topic's name). `strong_match` is true ONLY when a question has at least
    /// two content words AND one single active note contains ALL of them.
    pub fn search_curated_context(
        &self,
        question: &str,
        topic_filter: Option<&str>,
        scope: SourceScope<'_>,
        max_notes: usize,
    ) -> Result<CuratedContextSearch> {
        let terms = extract_query_terms(question);
        let db = self.read_connection()?;
        let (topics, only_topic_id): (Vec<Topic>, Option<String>) =
            if let Some(filter) = topic_filter {
                match resolve_topic_by_id_or_slug(&db, filter)? {
                    Some(topic) => {
                        let id = topic.id.clone();
                        (vec![topic], Some(id))
                    }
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
                (
                    self.list_topics(None, false, crate::topics::MAX_TOPICS_PAGE)?,
                    None,
                )
            };

        let graph = BulkGraph::load(&db, scope, only_topic_id.as_deref())?;
        let mut scored: Vec<(bool, usize, usize, ContextNoteView)> = Vec::new();
        let mut topic_summaries: BTreeMap<String, ContextTopicSummary> = BTreeMap::new();
        let mut matched_topic_ids: BTreeSet<String> = BTreeSet::new();

        for topic in &topics {
            let Some(t_summary) = graph.topic_summary(topic) else {
                continue;
            };
            if topic_filter.is_some() {
                matched_topic_ids.insert(topic.id.clone());
            }
            if let Some(ids) = graph.topic_node_ids.get(&topic.id) {
                for id in ids {
                    let Some(node) = graph.nodes.get(id) else {
                        continue;
                    };
                    if !node.visible || node.status != CuratedNodeStatus::Active {
                        continue;
                    }
                    let title_w = word_set(&node.title);
                    let aliases_w = word_set(&node.aliases.join(" "));
                    let summary_w = word_set(&node.summary);
                    let body_w = word_set(node.body.as_deref().unwrap_or(""));
                    let quote_w = word_set(node.evidence_quote.as_deref().unwrap_or(""));

                    let mut score = 0usize;
                    let mut distinct_hits = 0usize;
                    for term in &terms {
                        let mut hit = false;
                        if title_w.contains(term) {
                            score += 4;
                            hit = true;
                        }
                        if aliases_w.contains(term) {
                            score += 3;
                            hit = true;
                        }
                        if summary_w.contains(term) {
                            score += 2;
                            hit = true;
                        }
                        if body_w.contains(term) {
                            score += 1;
                            hit = true;
                        }
                        if quote_w.contains(term) {
                            score += 1;
                            hit = true;
                        }
                        if hit {
                            distinct_hits += 1;
                        }
                    }
                    if distinct_hits == 0 {
                        continue;
                    }
                    let has_all_terms = terms.len() >= 2 && distinct_hits == terms.len();
                    matched_topic_ids.insert(topic.id.clone());
                    scored.push((
                        has_all_terms,
                        distinct_hits,
                        score,
                        graph.note_view(topic, node),
                    ));
                }
            }
            topic_summaries.insert(topic.id.clone(), t_summary);
        }

        scored.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| b.3.updated_at_ms.cmp(&a.3.updated_at_ms))
                .then_with(|| a.3.canonical_key.cmp(&b.3.canonical_key))
        });

        let strong_match = scored.first().is_some_and(|s| s.0);
        let notes_truncated = scored.len() > max_notes;
        let notes = scored
            .into_iter()
            .take(max_notes)
            .map(|(_, _, _, view)| view)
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
