//! MP-WP44: the accepted notes and relations behind the living Constellation
//! map, read in one transaction. Read-only and in its own module, so no query
//! that others use changes.
//!
//! The visibility rule is the one every curated reader follows: a note or a
//! relation whose evidence ever touched a forgotten source is left out before
//! anything is counted. Source ids leave this module only for the archive to
//! match them to saved chats; they never reach the page.
use crate::{curated::CuratedEdgeRel, Result, StateStore};
use rusqlite::params;
use std::collections::HashMap;

/// The most notes one card holds, and the most quotes one note shows.
pub const LIVING_CARD_MAX_NOTES: usize = 60;
const CARD_MAX_QUOTES: usize = 3;
const CARD_MAX_QUOTE_CHARS: usize = 240;

/// One accepted note as a card of the map shows it.
#[derive(Clone, Debug, serde::Serialize, PartialEq, Eq)]
pub struct LivingCardNote {
    pub kind: String,
    pub title: String,
    pub summary: String,
    /// The note's reason, or its longer text.
    pub why: Option<String>,
    pub superseded: bool,
    /// Title of the note that replaced it, when that one may be shown.
    pub replaced_by: Option<String>,
    /// Stored quotes of the note's own current text.
    pub quotes: Vec<String>,
}

/// Which notes a card asks for.
#[derive(Clone, Copy, Debug)]
pub enum LivingCardOf<'a> {
    /// The notes whose current text cites this source.
    Source(&'a str),
    /// The notes of this topic that still apply.
    Topic(&'a str),
}

/// The most topics one answer holds, oldest first.
pub const LIVING_MAP_MAX_TOPICS: usize = 1_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LivingTopicRow {
    pub slug: String,
    pub name: String,
    /// Place of the topic among all topics ever published, oldest first. It does
    /// not move when another topic is forgotten or retired.
    pub ordinal: usize,
    /// Index into [`LivingNotes::topics`] of the topic this one sits under.
    pub parent: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LivingNoteRow {
    /// Index into [`LivingNotes::topics`].
    pub topic: usize,
    pub superseded: bool,
    /// The sources the note's own current text cites, in citation order.
    pub sources: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LivingRelationRow {
    /// Index into [`LivingNotes::notes`].
    pub from: usize,
    pub rel: CuratedEdgeRel,
    pub to: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LivingNotes {
    /// Active topics with at least one visible note, oldest first.
    pub topics: Vec<LivingTopicRow>,
    pub notes: Vec<LivingNoteRow>,
    /// Stored relations, plus "superseded by" where no relation records it.
    pub relations: Vec<LivingRelationRow>,
    pub topics_total: usize,
}

fn clip(text: &str) -> String {
    match text.char_indices().nth(CARD_MAX_QUOTE_CHARS) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}

/// The revision whose evidence is the note's own (see `living_map_notes`).
const OWN_REVISION: &str = "COALESCE((SELECT MAX(r.rev) FROM curated_node_revisions r
    WHERE r.node_id = n.id AND r.status = 'active'), n.current_rev)";

fn visible_note(alias: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM curated_node_evidence_spans x
           WHERE x.node_id = {alias}.id
             AND x.source_ref IN (SELECT value FROM json_each(?1)))"
    )
}

impl StateStore {
    /// The notes of one card, those that still apply first, newest first, and
    /// how many there are before the limit.
    pub fn living_card_notes(&self, of: LivingCardOf<'_>) -> Result<(Vec<LivingCardNote>, usize)> {
        let forgotten = serde_json::to_string(&self.redacted_source_ids()?)
            .map_err(|_| crate::StateError::InvalidValue)?;
        let db = self.read_connection()?;
        let tx = db.unchecked_transaction()?;
        let (filter, value, source) = match of {
            LivingCardOf::Source(source) => (
                format!(
                    "n.status IN ('active','superseded') AND EXISTS (
                       SELECT 1 FROM curated_node_evidence_spans e
                        WHERE e.node_id = n.id AND e.rev = {OWN_REVISION}
                          AND e.source_ref = ?2)"
                ),
                source,
                Some(source),
            ),
            LivingCardOf::Topic(slug) => ("n.status = 'active' AND t.slug = ?2".into(), slug, None),
        };
        let mut notes = Vec::new();
        let mut total = 0;
        {
            let replaced = visible_note("b");
            let mut statement = tx.prepare(&format!(
                "SELECT n.id, n.kind, n.title, n.summary, n.body, n.attrs_json, n.status,
                        (SELECT b.title FROM curated_nodes b
                          WHERE b.id = n.superseded_by_node_id AND {replaced}),
                        {OWN_REVISION}
                 FROM curated_nodes n
                 JOIN topics t ON t.id = n.topic_id AND t.lifecycle = 'active'
                 WHERE {filter} AND {visible}
                 ORDER BY n.status = 'superseded', n.updated_at_ms DESC, n.id",
                visible = visible_note("n"),
            ))?;
            let mut quotes = tx.prepare(
                "SELECT quote FROM curated_node_evidence_spans
                 WHERE node_id = ?1 AND rev = ?2 AND quote IS NOT NULL
                   AND (?3 IS NULL OR source_ref = ?3)
                 ORDER BY ordinal",
            )?;
            let mut rows = statement.query(params![forgotten, value])?;
            while let Some(row) = rows.next()? {
                total += 1;
                if notes.len() >= LIVING_CARD_MAX_NOTES {
                    continue;
                }
                let id: String = row.get(0)?;
                let rev: i64 = row.get(8)?;
                let body: Option<String> = row.get(4)?;
                let attrs: String = row.get(5)?;
                let attrs: serde_json::Value =
                    serde_json::from_str(&attrs).map_err(|_| crate::StateError::InvalidValue)?;
                let why = ["why", "reason"]
                    .iter()
                    .find_map(|key| attrs.get(*key).and_then(|v| v.as_str()))
                    .map(str::to_owned)
                    .or(body);
                let mut found = Vec::new();
                let mut spans = quotes.query(params![id, rev, source])?;
                while let Some(span) = spans.next()? {
                    let quote = clip(&span.get::<_, String>(0)?);
                    if found.len() < CARD_MAX_QUOTES && !found.contains(&quote) {
                        found.push(quote);
                    }
                }
                let status: String = row.get(6)?;
                notes.push(LivingCardNote {
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    summary: row.get(3)?,
                    why,
                    superseded: status == "superseded",
                    replaced_by: row.get(7)?,
                    quotes: found,
                });
            }
        }
        tx.commit()?;
        Ok((notes, total))
    }

    /// The saved-chat sources that are members of a topic, and those any visible
    /// note cites: a member without a note is "not curated".
    pub fn living_topic_sources(&self, slug: &str) -> Result<(Vec<String>, Vec<String>)> {
        let forgotten = serde_json::to_string(&self.redacted_source_ids()?)
            .map_err(|_| crate::StateError::InvalidValue)?;
        let db = self.read_connection()?;
        let tx = db.unchecked_transaction()?;
        let members = tx
            .prepare(
                "SELECT DISTINCT tm.source_ref FROM topic_memberships tm
                 JOIN topics t ON t.id = tm.topic_id AND t.lifecycle = 'active'
                 WHERE t.slug = ?2 AND tm.member_kind = 'source' AND tm.status = 'active'
                   AND tm.source_ref IS NOT NULL
                   AND tm.source_ref NOT IN (SELECT value FROM json_each(?1))",
            )?
            .query_map(params![forgotten, slug], |row| row.get(0))?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        let cited = tx
            .prepare(&format!(
                "SELECT DISTINCT e.source_ref FROM curated_node_evidence_spans e
                 JOIN curated_nodes n ON n.id = e.node_id AND e.rev = {OWN_REVISION}
                 WHERE n.status IN ('active','superseded') AND {visible}",
                visible = visible_note("n"),
            ))?
            .query_map(params![forgotten], |row| row.get(0))?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        tx.commit()?;
        Ok((members, cited))
    }

    /// Every accepted note the map draws from (see the module note).
    pub fn living_map_notes(&self) -> Result<LivingNotes> {
        let forgotten = serde_json::to_string(&self.redacted_source_ids()?)
            .map_err(|_| crate::StateError::InvalidValue)?;
        let db = self.read_connection()?;
        let tx = db.unchecked_transaction()?;

        struct Note {
            topic_id: String,
            superseded_by: Option<String>,
            superseded: bool,
            sources: Vec<String>,
        }
        let mut ids: Vec<String> = Vec::new();
        let mut found: HashMap<String, usize> = HashMap::new();
        let mut notes: Vec<Note> = Vec::new();
        {
            // A later "superseded" revision carries the newer note's evidence,
            // so the note's own chats are those of its last active revision.
            let mut statement = tx.prepare(
                "SELECT n.id, n.topic_id, n.status, n.superseded_by_node_id, e.source_ref
                 FROM curated_nodes n
                 JOIN topics t ON t.id = n.topic_id AND t.lifecycle = 'active'
                 LEFT JOIN curated_node_evidence_spans e
                   ON e.node_id = n.id
                  AND e.rev = COALESCE(
                    (SELECT MAX(r.rev) FROM curated_node_revisions r
                      WHERE r.node_id = n.id AND r.status = 'active'),
                    n.current_rev)
                 WHERE n.status IN ('active','superseded')
                   AND NOT EXISTS (
                     SELECT 1 FROM curated_node_evidence_spans x
                      WHERE x.node_id = n.id
                        AND x.source_ref IN (SELECT value FROM json_each(?1)))
                 ORDER BY n.id, e.ordinal",
            )?;
            let mut rows = statement.query(params![forgotten])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let index = match found.get(&id) {
                    Some(index) => *index,
                    None => {
                        let status: String = row.get(2)?;
                        notes.push(Note {
                            topic_id: row.get(1)?,
                            superseded: status == "superseded",
                            superseded_by: row.get(3)?,
                            sources: Vec::new(),
                        });
                        found.insert(id.clone(), notes.len() - 1);
                        ids.push(id);
                        notes.len() - 1
                    }
                };
                if let Some(source) = row.get::<_, Option<String>>(4)? {
                    if !notes[index].sources.contains(&source) {
                        notes[index].sources.push(source);
                    }
                }
            }
        }

        let with_notes: std::collections::HashSet<&str> =
            notes.iter().map(|note| note.topic_id.as_str()).collect();
        let mut topics: Vec<LivingTopicRow> = Vec::new();
        let mut topic_index: HashMap<String, usize> = HashMap::new();
        let mut parents: Vec<Option<String>> = Vec::new();
        let mut topics_total = 0;
        {
            let mut statement = tx.prepare(
                "SELECT t.id, t.slug, t.name, t.parent_topic_id
                 FROM topics t
                 ORDER BY COALESCE(
                   (SELECT MIN(g.published_at_ms) FROM curation_generations g
                     WHERE g.topic_id = t.id AND g.status = 'published'),
                   9223372036854775807), t.slug",
            )?;
            let mut rows = statement.query([])?;
            let mut ordinal = 0;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                if with_notes.contains(id.as_str()) {
                    topics_total += 1;
                    if topics.len() < LIVING_MAP_MAX_TOPICS {
                        topic_index.insert(id, topics.len());
                        parents.push(row.get(3)?);
                        topics.push(LivingTopicRow {
                            slug: row.get(1)?,
                            name: row.get(2)?,
                            ordinal,
                            parent: None,
                        });
                    }
                }
                ordinal += 1;
            }
        }
        for (topic, parent) in topics.iter_mut().zip(&parents) {
            topic.parent = parent.as_ref().and_then(|id| topic_index.get(id).copied());
        }

        // Notes of topics beyond the limit are dropped; `kept` maps old to new.
        let mut kept: Vec<Option<usize>> = Vec::with_capacity(notes.len());
        let mut out: Vec<LivingNoteRow> = Vec::with_capacity(notes.len());
        let mut newer: Vec<(usize, String)> = Vec::new();
        for note in notes {
            let Some(&topic) = topic_index.get(&note.topic_id) else {
                kept.push(None);
                continue;
            };
            if let Some(by) = note.superseded_by {
                newer.push((out.len(), by));
            }
            kept.push(Some(out.len()));
            out.push(LivingNoteRow {
                topic,
                superseded: note.superseded,
                sources: note.sources,
            });
        }
        let note_of = |id: &str| found.get(id).and_then(|index| kept[*index]);

        let mut relations: Vec<LivingRelationRow> = Vec::new();
        {
            let mut statement = tx.prepare(
                "SELECT e.from_node_id, e.rel, e.to_node_id
                 FROM curated_edges e
                 WHERE e.status = 'active'
                   AND NOT EXISTS (
                     SELECT 1 FROM curated_edge_evidence_spans x
                      WHERE x.edge_id = e.id
                        AND x.source_ref IN (SELECT value FROM json_each(?1)))
                 ORDER BY e.id",
            )?;
            let mut rows = statement.query(params![forgotten])?;
            while let Some(row) = rows.next()? {
                let (from, rel, to): (String, String, String) =
                    (row.get(0)?, row.get(1)?, row.get(2)?);
                if let (Some(from), Some(to)) = (note_of(&from), note_of(&to)) {
                    relations.push(LivingRelationRow {
                        from,
                        rel: CuratedEdgeRel::parse(&rel)?,
                        to,
                    });
                }
            }
        }
        for (old, by) in newer {
            if let Some(new) = note_of(&by) {
                let implied = LivingRelationRow {
                    from: new,
                    rel: CuratedEdgeRel::Supersedes,
                    to: old,
                };
                if !relations.contains(&implied) {
                    relations.push(implied);
                }
            }
        }
        tx.commit()?;
        Ok(LivingNotes {
            topics,
            notes: out,
            relations,
            topics_total,
        })
    }
}
