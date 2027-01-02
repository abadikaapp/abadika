//! MP-WP43: one read-only query that returns every visible chat for the living
//! map, in compact columns. A child of `vault_archive` so it can reuse the
//! catalogue's own title, date and visibility rules without changing them.
//!
//! Forgotten chats are excluded inside the catalogue query, so their titles are
//! never read from it. Nothing else is written except the derived chat-date
//! cache that the Archive list already keeps.
use super::*;
use abadika_archive::{parse_rfc3339, ConversationSummary};
use serde::Serialize;

/// The most chats one answer holds. The newest by date are kept.
pub const LIVING_MAP_MAX_CHATS: usize = 100_000;
/// Longest title one answer holds, in characters.
const LIVING_MAP_TITLE_CHARS: usize = 200;

/// Where a point's date came from. The order is part of the wire format.
const DATE_SAVED: u8 = 0;
const DATE_PROVIDER_UPDATED: u8 = 1;
const DATE_MESSAGE: u8 = 2;
const DATE_PROVIDER_CREATED: u8 = 3;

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

    fn living_map_capped(&self, max: usize) -> Result<LivingMap> {
        let _interactive = crate::jobs::interactive();
        crate::vault_import::refuse_reentrant_call()?;
        let _privacy = VaultWriterFence::privacy_reader(&self.root)
            .map_err(|_| IndexError::InvalidEvidence)?;
        let authority = self.open_state_store()?;
        let forgotten = Self::redacted_sources(&authority)?;
        let private_sources = authority.private_sources()?;
        let _writer =
            VaultWriterFence::writer(&self.root).map_err(|_| IndexError::InvalidEvidence)?;
        let mut db = self.connection()?;
        let tx = db.transaction()?;

        // Identities only: which chats are forgotten, and which are private.
        let mut hidden: Vec<String> = Vec::new();
        let mut private: HashSet<String> = HashSet::new();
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
        let map = columns(rows, &private, max);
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
    use abadika_state::ClientCapability;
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
