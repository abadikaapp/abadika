//! MP-WP43 and WP44: one read-only query that returns every visible chat for the
//! living map, and the topics, chat states and links the curated notes give them,
//! in compact columns. A child of `vault_archive` so it can reuse the
//! catalogue's own title, date and visibility rules without changing them.
//!
//! Forgotten chats are excluded inside the catalogue query, so their titles are
//! never read from it. Nothing else is written except the derived chat-date
//! cache that the Archive list already keeps.
use super::*;
use abadika_archive::{parse_rfc3339, ConversationSummary};
use abadika_state::{CuratedEdgeRel, LivingCardNote, LivingCardOf, LivingNotes};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

/// The most chats one answer holds. The newest by date are kept.
pub const LIVING_MAP_MAX_CHATS: usize = 100_000;
/// The most links between points one answer holds.
pub const LIVING_MAP_MAX_LINKS: usize = 100_000;
/// Longest title one answer holds, in characters.
const LIVING_MAP_TITLE_CHARS: usize = 200;

/// Where a point's date came from. The order is part of the wire format.
const DATE_SAVED: u8 = 0;
const DATE_PROVIDER_UPDATED: u8 = 1;
const DATE_MESSAGE: u8 = 2;
const DATE_PROVIDER_CREATED: u8 = 3;

/// What a chat's notes say about it. The order is part of the wire format.
const STATE_UNCURATED: u8 = 0;
/// Every note from the chat still applies.
const STATE_LIVE: u8 = 1;
/// Some of its notes have been replaced.
const STATE_PARTLY_REPLACED: u8 = 2;
/// All of its notes have been replaced.
const STATE_REPLACED: u8 = 3;

/// The kinds of line. The order is part of the wire format; 1 ("continues") is
/// kept for the relation that does not exist in the store yet.
const LINK_RELATED: u8 = 0;
const LINK_REPLACED: u8 = 2;
const LINK_SUPPORTS: u8 = 3;
const LINK_CONFLICTS: u8 = 4;

/// Column `i` of every vector is one chat. Newest first.
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct LivingMap {
    /// Visible chats before the cap.
    pub total: usize,
    /// Provider names that `app` points into.
    pub apps: Vec<String>,
    pub ids: Vec<String>,
    pub titles: Vec<String>,
    pub app: Vec<u16>,
    /// Milliseconds since 1970; 0 when not even the save time can be read.
    pub date_ms: Vec<i64>,
    /// 0 saved, 1 provider update time, 2 newest message, 3 provider creation time.
    pub date_source: Vec<u8>,
    /// 1 when the chat is hidden from every web app.
    pub private: Vec<u8>,
    /// Per chat: the topic that has most of its notes, or -1 without notes.
    pub topic: Vec<i32>,
    /// Per chat: 0 no notes, 1 all apply, 2 some replaced, 3 all replaced.
    pub state: Vec<u8>,
    /// Per topic, oldest first: a stable key the page hashes and never shows.
    pub topic_keys: Vec<String>,
    pub topic_names: Vec<String>,
    /// Per topic: its place among all topics ever published (drives its colour).
    pub topic_order: Vec<u32>,
    /// Per topic: the topic it sits under, or -1.
    pub topic_parent: Vec<i32>,
    /// Lines. An end below `ids.len()` is a chat; above it, topic
    /// `end - ids.len()`. A "replaced" line runs from the old chat to the new.
    pub link_from: Vec<u32>,
    pub link_to: Vec<u32>,
    /// 0 related, 1 continues, 2 replaced by, 3 supports, 4 conflicts.
    pub link_kind: Vec<u8>,
}

fn millis(time: &str) -> Option<i64> {
    parse_rfc3339(time).map(|value| (value.unix_timestamp_nanos() / 1_000_000) as i64)
}

/// The chat's own date when it has one, else the day it was saved.
fn point_date(row: &ConversationSummary) -> (i64, u8) {
    if let Some(date) = row.conversation_date.as_deref().and_then(millis) {
        let source = match row.date_source.as_deref() {
            Some("provider-updated") => DATE_PROVIDER_UPDATED,
            Some("message-authored") => DATE_MESSAGE,
            Some("provider-created") => DATE_PROVIDER_CREATED,
            _ => DATE_SAVED,
        };
        if source != DATE_SAVED {
            return (date, source);
        }
    }
    (millis(&row.captured_at).unwrap_or(0), DATE_SAVED)
}

/// What a card of the map shows from the curated notes. No ids and no source ids.
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct LivingCard {
    pub notes: Vec<LivingCardNote>,
    /// Notes before the limit.
    pub total: usize,
    /// For a topic: its saved chats that no note cites yet.
    pub not_curated: usize,
}

/// Gives each point its topic and state, and draws the lines, from the notes.
/// `sources[i]` is the source of chat `i`.
fn curate(map: &mut LivingMap, sources: &[String], notes: &LivingNotes, max_links: usize) {
    let chats = map.ids.len();
    let mut point: HashMap<&str, usize> = HashMap::new();
    for (index, source) in sources.iter().enumerate() {
        // Two saved copies of one chat share a source: the newest stands for it.
        point.entry(source.as_str()).or_insert(index);
    }
    let cited: Vec<Vec<usize>> = notes
        .notes
        .iter()
        .map(|note| {
            let mut found: Vec<usize> = Vec::new();
            for source in &note.sources {
                if let Some(&index) = point.get(source.as_str()) {
                    if !found.contains(&index) {
                        found.push(index);
                    }
                }
            }
            found
        })
        .collect();

    // Per chat: how many notes each topic has from it, and how many are replaced.
    let mut votes: Vec<BTreeMap<usize, usize>> = vec![BTreeMap::new(); chats];
    let mut applying = vec![0_usize; chats];
    let mut replaced = vec![0_usize; chats];
    for (note, found) in notes.notes.iter().zip(&cited) {
        for &index in found {
            *votes[index].entry(note.topic).or_default() += 1;
            if note.superseded {
                replaced[index] += 1;
            } else {
                applying[index] += 1;
            }
        }
    }
    map.state = applying
        .iter()
        .zip(&replaced)
        .map(|(&applying, &replaced)| match (applying, replaced) {
            (0, 0) => STATE_UNCURATED,
            (_, 0) => STATE_LIVE,
            (0, _) => STATE_REPLACED,
            _ => STATE_PARTLY_REPLACED,
        })
        .collect();
    // The topic with the most notes; the older topic wins a tie.
    map.topic = votes
        .iter()
        .map(|topics| {
            topics
                .iter()
                .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
                .map_or(-1, |(&topic, _)| topic as i32)
        })
        .collect();

    for (index, topic) in notes.topics.iter().enumerate() {
        map.topic_keys.push(topic.slug.clone());
        map.topic_names.push(topic.name.clone());
        map.topic_order.push(topic.ordinal as u32);
        debug_assert!(topic.parent != Some(index));
        map.topic_parent
            .push(topic.parent.map_or(-1, |parent| parent as i32));
    }

    let mut lines: BTreeSet<(usize, usize, u8)> = BTreeSet::new();
    // A chat used by other topics gets a line to each of their suns.
    for (index, topics) in votes.iter().enumerate() {
        for &topic in topics.keys() {
            if topic as i32 != map.topic[index] {
                lines.insert((index, chats + topic, LINK_RELATED));
            }
        }
    }
    for relation in &notes.relations {
        // A note stands on the first chat it cites.
        let (Some(&from), Some(&to)) = (cited[relation.from].first(), cited[relation.to].first())
        else {
            continue;
        };
        if from == to {
            continue;
        }
        let either = (from.min(to), from.max(to));
        let line = match relation.rel {
            CuratedEdgeRel::PartOf => continue,
            CuratedEdgeRel::About | CuratedEdgeRel::Mentions | CuratedEdgeRel::RelatedTo => {
                (either.0, either.1, LINK_RELATED)
            }
            // Stored as new supersedes old; drawn from the old chat to the new.
            CuratedEdgeRel::Supersedes => (to, from, LINK_REPLACED),
            CuratedEdgeRel::DependsOn | CuratedEdgeRel::Supports | CuratedEdgeRel::DecidedIn => {
                (from, to, LINK_SUPPORTS)
            }
            CuratedEdgeRel::Contradicts => (either.0, either.1, LINK_CONFLICTS),
        };
        lines.insert(line);
    }
    // Over the cap the plain "related" lines give way first.
    let mut lines: Vec<(usize, usize, u8)> = lines.into_iter().collect();
    if lines.len() > max_links {
        lines.sort_by_key(|line| (line.2 == LINK_RELATED, line.0, line.1));
        lines.truncate(max_links);
        lines.sort_unstable();
    }
    for (from, to, kind) in lines {
        map.link_from.push(from as u32);
        map.link_to.push(to as u32);
        map.link_kind.push(kind);
    }
}

/// Orders newest first, caps, and turns rows into columns.
pub(super) fn columns(
    rows: Vec<ConversationSummary>,
    private: &HashSet<String>,
    max: usize,
) -> LivingMap {
    let total = rows.len();
    let mut dated: Vec<(i64, u8, ConversationSummary)> = rows
        .into_iter()
        .map(|row| {
            let (date, source) = point_date(&row);
            (date, source, row)
        })
        .collect();
    dated.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.id.cmp(&b.2.id)));
    dated.truncate(max);
    let mut map = LivingMap {
        total,
        ..LivingMap::default()
    };
    for (date, source, row) in dated {
        let app = match map.apps.iter().position(|name| *name == row.provider) {
            Some(index) => index,
            None => {
                map.apps.push(row.provider.clone());
                map.apps.len() - 1
            }
        };
        map.private.push(u8::from(private.contains(&row.id)));
        map.app.push(app as u16);
        map.date_ms.push(date);
        map.date_source.push(source);
        map.titles
            .push(match row.title.char_indices().nth(LIVING_MAP_TITLE_CHARS) {
                Some((end, _)) => row.title[..end].to_owned(),
                None => row.title,
            });
        map.ids.push(row.id);
    }
    map
}

impl VaultCaptureStore {
    /// Every visible chat for the living map (see the module note).
    pub fn living_map(&self) -> Result<LivingMap> {
        self.living_map_capped(LIVING_MAP_MAX_CHATS)
    }

    /// The card of one saved chat. A forgotten chat is refused.
    pub fn living_chat_card(&self, archive_id: &str) -> Result<LivingCard> {
        let _interactive = crate::jobs::interactive();
        crate::vault_import::refuse_reentrant_call()?;
        let _privacy = VaultWriterFence::privacy_reader(&self.root)
            .map_err(|_| IndexError::InvalidEvidence)?;
        let authority = self.open_state_store()?;
        let (provider, conversation_id): (String, String) = self.connection()?.query_row(
            "SELECT provider,conversation_id FROM vault_captures WHERE archive_id=?1 LIMIT 1",
            [archive_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        self.require_visible(&authority, &provider, &conversation_id)?;
        let source = Self::source_id(&provider, &conversation_id)?;
        let (notes, total) = authority.living_card_notes(LivingCardOf::Source(&source))?;
        self.gate
            .validate_lease(self.lease)
            .map_err(|_| IndexError::Revoked)?;
        Ok(LivingCard {
            notes,
            total,
            not_curated: 0,
        })
    }

    /// The card of one topic: what applies now and what is still not curated.
    pub fn living_topic_card(&self, slug: &str) -> Result<LivingCard> {
        let _interactive = crate::jobs::interactive();
        crate::vault_import::refuse_reentrant_call()?;
        let _privacy = VaultWriterFence::privacy_reader(&self.root)
            .map_err(|_| IndexError::InvalidEvidence)?;
        let authority = self.open_state_store()?;
        let (notes, total) = authority.living_card_notes(LivingCardOf::Topic(slug))?;
        let (members, cited) = authority.living_topic_sources(slug)?;
        let cited: HashSet<String> = cited.into_iter().collect();
        let mut waiting: HashSet<String> = members
            .into_iter()
            .filter(|source| !cited.contains(source))
            .collect();
        // Only chats that are saved here count.
        let mut saved = HashSet::new();
        {
            let db = self.connection()?;
            let mut statement = db.prepare(
                "SELECT c.provider,c.conversation_id FROM vault_captures c
                 JOIN vault_current_snapshots current
                   ON current.archive_id=c.archive_id AND current.snapshot_id=c.snapshot_id",
            )?;
            let mut rows = statement.query([])?;
            while let Some(row) = rows.next()? {
                let (provider, conversation_id): (String, String) = (row.get(0)?, row.get(1)?);
                saved.insert(Self::source_id(&provider, &conversation_id)?);
            }
        }
        waiting.retain(|source| saved.contains(source));
        self.gate
            .validate_lease(self.lease)
            .map_err(|_| IndexError::Revoked)?;
        Ok(LivingCard {
            notes,
            total,
            not_curated: waiting.len(),
        })
    }

    fn living_map_capped(&self, max: usize) -> Result<LivingMap> {
        let _interactive = crate::jobs::interactive();
        crate::vault_import::refuse_reentrant_call()?;
        let _privacy = VaultWriterFence::privacy_reader(&self.root)
            .map_err(|_| IndexError::InvalidEvidence)?;
        let authority = self.open_state_store()?;
        let forgotten = Self::redacted_sources(&authority)?;
        let private_sources = authority.private_sources()?;
        let notes = authority.living_map_notes()?;
        let _writer =
            VaultWriterFence::writer(&self.root).map_err(|_| IndexError::InvalidEvidence)?;
        let mut db = self.connection()?;
        let tx = db.transaction()?;

        // Identities only: which chats are forgotten, and which are private.
        let mut hidden: Vec<String> = Vec::new();
        let mut private: HashSet<String> = HashSet::new();
        let mut source_of: HashMap<String, String> = HashMap::new();
        {
            let mut statement = tx.prepare(
                "SELECT c.archive_id,c.provider,c.conversation_id
                 FROM vault_captures c
                 JOIN vault_current_snapshots current
                   ON current.archive_id=c.archive_id
                  AND current.snapshot_id=c.snapshot_id",
            )?;
            let mut found = statement.query([])?;
            while let Some(row) = found.next()? {
                let archive_id: String = row.get(0)?;
                let (provider, conversation_id): (String, String) = (row.get(1)?, row.get(2)?);
                let source = Self::source_id(&provider, &conversation_id)?;
                if private_sources.contains(&source) {
                    private.insert(archive_id.clone());
                }
                if forgotten.contains(&source) {
                    hidden.push(archive_id);
                } else {
                    source_of.insert(archive_id, source);
                }
            }
        }
        let hidden = serde_json::to_string(&hidden).map_err(|_| IndexError::InvalidEvidence)?;

        let mut rows: Vec<ConversationSummary> = Vec::new();
        {
            let mut statement = tx.prepare(
                "SELECT c.archive_id,c.provider,c.conversation_id,c.title,c.captured_at
                 FROM vault_captures c
                 JOIN vault_current_snapshots current
                   ON current.archive_id=c.archive_id
                  AND current.snapshot_id=c.snapshot_id
                 WHERE c.archive_id NOT IN (SELECT value FROM json_each(?1))
                   AND NOT EXISTS (
                       SELECT 1 FROM import_superseded s WHERE s.archive_id=c.archive_id)",
            )?;
            let mut found = statement.query([&hidden])?;
            while let Some(row) = found.next()? {
                let id: String = row.get(0)?;
                let (provider, conversation_id, own): (String, String, String) =
                    (row.get(1)?, row.get(2)?, row.get(3)?);
                rows.push(ConversationSummary {
                    id,
                    conversation_id,
                    provider,
                    title: own,
                    source_url: String::new(),
                    captured_at: row.get(4)?,
                    message_count: 0,
                    snapshot_count: 0,
                    completeness: String::new(),
                    warnings: Vec::new(),
                    conversation_date: None,
                    date_source: None,
                });
            }
        }
        // A forgotten chat's title history is not read. With nothing forgotten,
        // every chat is visible and the one full pass is clearly quicker.
        let visible: Option<Vec<String>> =
            (hidden != "[]").then(|| rows.iter().map(|row| row.id.clone()).collect());
        let titles = Self::title_histories(&tx, visible.as_deref())?;
        for row in &mut rows {
            if let Some(history) = titles.get(&row.id) {
                row.title = history.shown(&row.provider, &row.conversation_id, &row.title);
            }
        }
        tx.commit()?;
        let pending = self.pending_chat_dates(&db, &mut rows)?;
        // Captures must not wait while older copies are decrypted. The privacy
        // reader stays held, so nothing here can be forgotten meanwhile.
        drop(db);
        drop(_writer);
        self.read_chat_dates(pending, &mut rows)?;
        let mut map = columns(rows, &private, max);
        let sources: Vec<String> = map
            .ids
            .iter()
            .map(|id| source_of.get(id).cloned().unwrap_or_default())
            .collect();
        curate(&mut map, &sources, &notes, LIVING_MAP_MAX_LINKS);
        self.gate
            .validate_lease(self.lease)
            .map_err(|_| IndexError::Revoked)?;
        Ok(map)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use abadika_security::vault::CryptoVault;
    use abadika_state::{
        AssertionSource, ClientCapability, CnfRecord, CuratedNodeKind, CurationProfile,
        EvidenceSpan, NewCurationGeneration, NewTopic,
    };
    use std::sync::Arc;

    fn capture(id: u32, title: &str, authored: Option<&str>, saved: &str) -> Capture {
        let conversation = format!("123e4567-e89b-12d3-a456-{id:012}");
        let mut value = serde_json::json!({
            "schema_version": 1,
            "provider": "chatgpt",
            "conversation_id": conversation,
            "source_url": format!("https://chatgpt.com/c/{conversation}"),
            "title": title,
            "captured_at": saved,
            "capture_method": "manual-dom",
            "completeness": "partial",
            "warnings": [],
            "messages": [{"id": "m", "role": "user", "text": "synthetic",
                          "format": "plain", "attachments": []}]
        });
        if let Some(at) = authored {
            value["messages"][0]["authored_at"] = at.into();
        }
        serde_json::from_value(value).unwrap()
    }

    fn fixture() -> (
        tempfile::TempDir,
        SecurityGate,
        Arc<VaultCaptureStore>,
        String,
    ) {
        let home = tempfile::tempdir().unwrap();
        let gate = SecurityGate::open(home.path().join("security.json")).unwrap();
        gate.initialize(b"synthetic-living-map-password").unwrap();
        let lease = gate.require_unlocked().unwrap();
        let (vault, _recovery, manifest) = CryptoVault::provision(&gate, lease).unwrap();
        let root = home.path().join("vault");
        manifest.persist_new(&root).unwrap();
        let archive = Arc::new(VaultCaptureStore::open(&root, vault, &gate, lease).unwrap());
        let admin = "a".repeat(64);
        archive
            .open_state_store()
            .unwrap()
            .issue_client(
                "client:v1:owner",
                "Synthetic owner",
                &admin,
                &[ClientCapability::Admin],
            )
            .unwrap();
        (home, gate, archive, admin)
    }

    fn source_of(archive: &VaultCaptureStore, id: u32) -> String {
        let conversation = format!("123e4567-e89b-12d3-a456-{id:012}");
        archive
            .open_state_store()
            .unwrap()
            .register_source(&SourceDescriptor {
                provider: "chatgpt",
                source_namespace: crate::namespace_for_provider("chatgpt").unwrap(),
                source_kind: "conversation",
                key: SourceKey::External(&conversation),
            })
            .unwrap()
    }

    #[test]
    fn newest_first_by_own_date_with_private_and_without_forgotten() {
        let (_home, _gate, archive, admin) = fixture();
        // Saved last, but the chat itself is the oldest.
        let old = archive
            .save(capture(
                1,
                "old chat",
                Some("2025-01-05T09:00:00Z"),
                "2026-12-01T10:00:00Z",
            ))
            .unwrap();
        let undated = archive
            .save(capture(2, "undated chat", None, "2026-06-01T10:00:00Z"))
            .unwrap();
        let new = archive
            .save(capture(
                3,
                "new chat",
                Some("2026-09-05T09:00:00Z"),
                "2026-09-06T10:00:00Z",
            ))
            .unwrap();
        let gone = archive
            .save(capture(4, "forgotten chat", None, "2026-11-01T10:00:00Z"))
            .unwrap();
        let state = archive.open_state_store().unwrap();
        state
            .set_private_sources(&[source_of(&archive, 2)], &[])
            .unwrap();

        let all = archive.living_map().unwrap();
        assert_eq!(all.total, 4);
        assert!(all.ids.contains(&gone.id));

        state
            .redact_source(&admin, &source_of(&archive, 4), "Synthetic forget")
            .unwrap();
        let map = archive.living_map().unwrap();
        assert_eq!(map.total, 3);
        assert_eq!(map.ids, [new.id.clone(), undated.id, old.id]);
        assert_eq!(map.titles, ["new chat", "undated chat", "old chat"]);
        assert_eq!(map.date_source, [DATE_MESSAGE, DATE_SAVED, DATE_MESSAGE]);
        assert_eq!(map.private, [0, 1, 0]);
        assert_eq!(map.apps, ["chatgpt"]);
        assert_eq!(map.app, [0, 0, 0]);
        assert_eq!(map.date_ms[1], millis("2026-06-01T10:00:00Z").unwrap());
        let wire = serde_json::to_string(&map).unwrap();
        assert!(!wire.contains(&gone.id) && !wire.contains("forgotten chat"));
        assert!(!wire.contains("src:v1:") && !wire.contains("synthetic\""));

        let capped = archive.living_map_capped(2).unwrap();
        assert_eq!(capped.total, 3);
        assert_eq!(capped.ids.len(), 2);
        assert_eq!(capped.ids[0], new.id);
    }

    #[test]
    fn a_long_title_is_cut_on_a_character_and_a_locked_vault_answers_nothing() {
        let (_home, gate, archive, _admin) = fixture();
        archive
            .save(capture(1, &"é".repeat(300), None, "2026-06-01T10:00:00Z"))
            .unwrap();
        let map = archive.living_map().unwrap();
        assert_eq!(map.titles[0].chars().count(), LIVING_MAP_TITLE_CHARS);
        gate.lock();
        assert!(matches!(archive.living_map(), Err(IndexError::Revoked)));
    }

    fn evidence(sources: &[&str]) -> Vec<EvidenceSpan> {
        sources
            .iter()
            .enumerate()
            .map(|(index, source)| EvidenceSpan {
                src: (*source).to_owned(),
                msg: index as i64 + 1,
                span: [0, 12],
                sha: format!("b3:{}", "c".repeat(64)),
                quote: None,
            })
            .collect()
    }

    fn note(topic: &str, slug: &str, sources: &[&str]) -> CnfRecord {
        CnfRecord::Upsert {
            key: format!("{topic}/decision/{slug}"),
            kind: CuratedNodeKind::Decision,
            title: format!("Synthetic {slug}"),
            summary: format!("Synthetic summary of {slug}."),
            body: None,
            attrs: Default::default(),
            aliases: vec![],
            evidence: evidence(sources),
            confidence: Some(0.9),
            base_rev: 0,
        }
    }

    fn newer(topic: &str, slug: &str, old: &str, sources: &[&str]) -> CnfRecord {
        CnfRecord::Supersede {
            key: format!("{topic}/decision/{slug}"),
            kind: CuratedNodeKind::Decision,
            supersedes: format!("{topic}/decision/{old}"),
            title: format!("Synthetic {slug}"),
            summary: format!("Synthetic summary of {slug}."),
            body: None,
            attrs: Default::default(),
            aliases: vec![],
            evidence: evidence(sources),
            confidence: Some(0.9),
            base_rev: 0,
        }
    }

    fn link(topic: &str, from: &str, rel: CuratedEdgeRel, to: &str, source: &str) -> CnfRecord {
        CnfRecord::Link {
            from: format!("{topic}/decision/{from}"),
            rel,
            to: format!("{topic}/decision/{to}"),
            evidence: evidence(&[source]),
            confidence: Some(0.9),
        }
    }

    fn publish(archive: &VaultCaptureStore, slug: &str, records: &[CnfRecord]) {
        let state = archive.open_state_store().unwrap();
        let topic_id = format!("topic:{slug}");
        state
            .create_topic(&NewTopic {
                id: &topic_id,
                slug,
                name: &format!("Synthetic {slug}"),
                parent_topic_id: None,
                is_project: false,
                work_status: None,
                description: None,
            })
            .unwrap();
        let generation = format!("gen:{slug}");
        state
            .create_staged_generation(&NewCurationGeneration {
                id: &generation,
                topic_id: &topic_id,
                run_id: &format!("run:{slug}"),
                profile: CurationProfile::Detailed,
                asserted_by: AssertionSource::Model,
                model_id: Some("synthetic-model"),
                base_generation_id: None,
            })
            .unwrap();
        state
            .append_staged_ops(&generation, "shard-00", records)
            .unwrap();
        state.publish_generation(&generation).unwrap();
        // Publication times order the topics; keep them apart.
        std::thread::sleep(std::time::Duration::from_millis(3));
    }

    /// Saves chats 1..=count, newest last, so chat `n` is point `count - n`.
    fn chats(archive: &VaultCaptureStore, count: u32) -> Vec<String> {
        (1..=count)
            .map(|id| {
                let day = format!("2026-03-{id:02}T09:00:00Z");
                archive
                    .save(capture(id, &format!("chat {id}"), Some(&day), &day))
                    .unwrap();
                source_of(archive, id)
            })
            .collect()
    }

    fn lines(map: &LivingMap) -> Vec<(String, String, u8)> {
        let chats = map.ids.len();
        let end = |index: u32| {
            let index = index as usize;
            if index < chats {
                map.titles[index].clone()
            } else {
                map.topic_keys[index - chats].clone()
            }
        };
        let mut out: Vec<(String, String, u8)> = (0..map.link_kind.len())
            .map(|i| (end(map.link_from[i]), end(map.link_to[i]), map.link_kind[i]))
            .collect();
        out.sort();
        out
    }

    #[test]
    fn states_topics_and_every_line_kind_come_from_the_stored_notes() {
        let (_home, _gate, archive, admin) = fixture();
        let s = chats(&archive, 8);
        // A source that has notes but no saved chat.
        let unsaved = source_of(&archive, 40);
        let [one, two, three, four, five, _six, seven, eight] =
            std::array::from_fn(|i| s[i].as_str());
        // Chat 1 is used by three topics: two notes in garden, one in each other.
        // Chat 2 is fully replaced (by chat 3), chat 4 partly, chat 6 has no note.
        publish(
            &archive,
            "garden",
            &[
                note("garden", "beds", &[one]),
                note("garden", "soil", &[one]),
                note("garden", "old-water", &[two]),
                newer("garden", "new-water", "old-water", &[three]),
                note("garden", "old-seed", &[four]),
                newer("garden", "new-seed", "old-seed", &[five]),
                note("garden", "compost", &[four]),
                link("garden", "soil", CuratedEdgeRel::Supports, "compost", one),
                link(
                    "garden",
                    "new-seed",
                    CuratedEdgeRel::Contradicts,
                    "new-water",
                    five,
                ),
                link(
                    "garden",
                    "beds",
                    CuratedEdgeRel::RelatedTo,
                    "new-water",
                    one,
                ),
                link("garden", "beds", CuratedEdgeRel::PartOf, "new-seed", one),
                link("garden", "soil", CuratedEdgeRel::Mentions, "beds", one),
            ],
        );
        publish(&archive, "house", &[note("house", "paint", &[one])]);
        publish(
            &archive,
            "kitchen",
            &[
                note("kitchen", "sink", &[one]),
                note("kitchen", "oven", &[eight]),
                note("kitchen", "tiles", &[seven]),
                link("kitchen", "oven", CuratedEdgeRel::DependsOn, "tiles", seven),
            ],
        );
        publish(&archive, "ledger", &[note("ledger", "entry", &[&unsaved])]);
        publish(&archive, "secret", &[note("secret", "plan", &[seven])]);

        let state = archive.open_state_store().unwrap();
        state
            .redact_source(&admin, seven, "Synthetic forget")
            .unwrap();
        let map = archive.living_map().unwrap();

        // "secret" had only the forgotten chat; "ledger" has notes and no chat.
        assert_eq!(map.topic_keys, ["garden", "house", "kitchen", "ledger"]);
        assert_eq!(map.topic_names[3], "Synthetic ledger");
        assert_eq!(map.topic_order, [0, 1, 2, 3]);
        assert_eq!(map.topic_parent, [-1, -1, -1, -1]);
        assert_eq!(
            map.titles,
            ["chat 8", "chat 6", "chat 5", "chat 4", "chat 3", "chat 2", "chat 1"]
        );
        assert_eq!(map.topic, [2, -1, 0, 0, 0, 0, 0]);
        assert_eq!(map.state, [1, 0, 1, 2, 1, 3, 1]);
        let expect = |from: &str, to: &str, kind: u8| (from.to_owned(), to.to_owned(), kind);
        let mut expected = vec![
            // Chat 1 reaches the two other suns.
            expect("chat 1", "house", LINK_RELATED),
            expect("chat 1", "kitchen", LINK_RELATED),
            // From the old chat to the new one.
            expect("chat 2", "chat 3", LINK_REPLACED),
            expect("chat 4", "chat 5", LINK_REPLACED),
            expect("chat 1", "chat 4", LINK_SUPPORTS),
            expect("chat 5", "chat 3", LINK_CONFLICTS),
            expect("chat 3", "chat 1", LINK_RELATED),
        ];
        // "part of" draws nothing, a link inside one chat draws nothing, and
        // the link to the forgotten chat is gone with it.
        expected.sort();
        assert_eq!(lines(&map), expected);

        let wire = serde_json::to_string(&map).unwrap();
        assert!(!wire.contains("chat 7") && !wire.contains("secret"));
        assert!(!wire.contains("src:v1:") && !wire.contains("b3:"));
        assert!(!wire.contains("Synthetic summary") && !wire.contains("Synthetic beds"));

        // The newest chats are kept, and lines to the others go with them.
        let capped = archive.living_map_capped(2).unwrap();
        assert_eq!(capped.titles, ["chat 8", "chat 6"]);
        assert_eq!(capped.state, [1, 0]);
        assert!(capped.link_kind.is_empty());
    }

    #[test]
    fn forgetting_the_newer_chat_takes_its_notes_and_lines_away() {
        let (_home, _gate, archive, admin) = fixture();
        let s = chats(&archive, 2);
        publish(
            &archive,
            "garden",
            &[
                note("garden", "old-water", &[&s[0]]),
                newer("garden", "new-water", "old-water", &[&s[1]]),
            ],
        );
        let map = archive.living_map().unwrap();
        assert_eq!(
            (map.state, map.link_kind),
            (vec![1, 3], vec![LINK_REPLACED])
        );
        archive
            .open_state_store()
            .unwrap()
            .redact_source(&admin, &s[1], "Synthetic forget")
            .unwrap();
        let map = archive.living_map().unwrap();
        assert!(map.link_kind.is_empty());
        assert!(map.state.iter().all(|&state| state == STATE_UNCURATED));
    }

    #[test]
    fn cards_show_what_applies_what_was_replaced_and_the_quotes_and_refuse_the_forgotten() {
        let (_home, gate, archive, admin) = fixture();
        let s = chats(&archive, 3);
        let mut old = note("garden", "old-water", &[&s[0]]);
        if let CnfRecord::Upsert {
            evidence, attrs, ..
        } = &mut old
        {
            evidence[0].quote = Some("water every day".into());
            attrs.insert(
                "why".into(),
                abadika_state::AttrValue::String("the beds dry out".into()),
            );
        }
        publish(
            &archive,
            "garden",
            &[
                old,
                newer("garden", "new-water", "old-water", &[&s[1]]),
                note("garden", "soil", &[&s[0]]),
            ],
        );
        let ids = archive.living_map().unwrap().ids;
        let (first, second, third) = (&ids[2], &ids[1], &ids[0]);

        let card = archive.living_chat_card(first).unwrap();
        assert_eq!(card.total, 2);
        let titles: Vec<_> = card.notes.iter().map(|note| note.title.as_str()).collect();
        assert_eq!(titles, ["Synthetic soil", "Synthetic old-water"]);
        let replaced = &card.notes[1];
        assert!(replaced.superseded);
        assert_eq!(replaced.replaced_by.as_deref(), Some("Synthetic new-water"));
        assert_eq!(replaced.why.as_deref(), Some("the beds dry out"));
        assert_eq!(replaced.quotes, ["water every day"]);
        assert!(archive.living_chat_card(third).unwrap().notes.is_empty());

        let topic = archive.living_topic_card("garden").unwrap();
        assert_eq!(topic.total, 2, "only what applies now");
        assert!(topic.notes.iter().all(|note| !note.superseded));
        let wire = serde_json::to_string(&(&card, &topic)).unwrap();
        assert!(!wire.contains("src:v1:") && !wire.contains("b3:"));

        let state = archive.open_state_store().unwrap();
        state
            .redact_source(&admin, &s[1], "Synthetic forget")
            .unwrap();
        assert!(matches!(
            archive.living_chat_card(second),
            Err(IndexError::Revoked)
        ));
        let card = archive.living_chat_card(first).unwrap();
        assert_eq!(
            card.total, 1,
            "the note the forgotten chat replaced goes too"
        );
        gate.lock();
        assert!(matches!(
            archive.living_chat_card(first),
            Err(IndexError::Revoked)
        ));
        assert!(archive.living_topic_card("garden").is_err());
    }

    /// A measurement, not a check: run with `--ignored --nocapture`.
    #[test]
    #[ignore = "measurement: saves 9,000 synthetic chats"]
    fn reading_9000_synthetic_chats() {
        let (_home, _gate, archive, _admin) = fixture();
        let started = std::time::Instant::now();
        for id in 0..9_000 {
            let day = format!("2026-{:02}-{:02}T09:00:00Z", 1 + id % 12, 1 + id % 28);
            archive
                .save(capture(id, "synthetic chat title", Some(&day), &day))
                .unwrap();
        }
        println!("saved in {:?}", started.elapsed());
        for round in 1..=3 {
            let started = std::time::Instant::now();
            let map = archive.living_map().unwrap();
            let read = started.elapsed();
            let wire = serde_json::to_string(&map).unwrap().len();
            println!("read {round}: {read:?}, {} chats, {wire} bytes", map.total);
        }
    }
}
