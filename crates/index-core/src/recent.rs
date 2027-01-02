//! WP45: recent-conversation read query for starting context.
//! Zero schema changes; reads only the disposable `revisions` and `chunks`
//! tables already maintained by `IndexStore`.
use crate::{assert_projection_current, IndexError, IndexStore, Result, SourceVisibility};
use abadika_state::SourceScope;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const DEFAULT_RECENT_CHATS_LIMIT: usize = 18;
pub const MAX_RECENT_CHATS_LIMIT: usize = 20;
/// Cap when reassembling a multi-chunk owner message so a huge pasted log
/// cannot allocate unbounded memory while still keeping secrets spanning the
/// 4,096-byte chunk boundary whole before masking.
const MAX_REASSEMBLED_MESSAGE_BYTES: usize = 256 * 1024;

/// Whether a message role represents the owner's own words.
///
/// WP19 (agent sessions) will extend speaker classification when structured
/// agent-session speaker metadata is added; nothing for WP19 is built here.
pub fn is_owner_speaker(role: &str) -> bool {
    role == "user"
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecentChatSummary {
    pub source_id: String,
    pub archive_id: String,
    pub snapshot_id: String,
    pub conversation_id: String,
    pub provider: String,
    pub title: String,
    pub captured_at: String,
    /// Whole reassembled (unmasked) text of the latest owner message in this
    /// snapshot, capped at `MAX_REASSEMBLED_MESSAGE_BYTES`. Callers disclosing
    /// to a remote tier MUST mask secrets before truncating.
    pub last_owner_text: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecentChatsResponse {
    pub chats: Vec<RecentChatSummary>,
    /// True only when another visible, in-scope chat exists beyond `limit`.
    pub has_more: bool,
}

/// Finds the latest owner `message_id` in `(source_id, snapshot_id)` and
/// reassembles ALL of its `part` chunks in ascending order so masking never
/// sees a secret cut across a 4,096-byte chunk boundary, and shortening starts
/// from the beginning of the message rather than the tail chunk.
fn load_latest_owner_message(
    db: &Connection,
    source_id: &str,
    snapshot_id: &str,
) -> Result<Option<String>> {
    let mut find_stmt = db.prepare_cached(
        "SELECT message_id, role
         FROM chunks
         WHERE source_id = ?1
           AND snapshot_id = ?2
           AND kind = 'message'
         ORDER BY id DESC",
    )?;
    let mut owner_message_id: Option<String> = None;
    let mut rows = find_stmt.query(params![source_id, snapshot_id])?;
    while let Some(row) = rows.next()? {
        let role: String = row.get(1)?;
        if is_owner_speaker(&role) {
            owner_message_id = Some(row.get(0)?);
            break;
        }
    }
    drop(rows);
    let Some(message_id) = owner_message_id else {
        return Ok(None);
    };

    let mut parts_stmt = db.prepare_cached(
        "SELECT body
         FROM chunks
         WHERE source_id = ?1
           AND snapshot_id = ?2
           AND kind = 'message'
           AND message_id = ?3
         ORDER BY part ASC",
    )?;
    let mut full = String::new();
    let mut parts = parts_stmt.query(params![source_id, snapshot_id, message_id])?;
    while let Some(row) = parts.next()? {
        let piece: String = row.get(0)?;
        if full.len() + piece.len() > MAX_REASSEMBLED_MESSAGE_BYTES {
            let remaining = MAX_REASSEMBLED_MESSAGE_BYTES.saturating_sub(full.len());
            let mut cut = remaining;
            while cut > 0 && !piece.is_char_boundary(cut) {
                cut -= 1;
            }
            full.push_str(&piece[..cut]);
            break;
        }
        full.push_str(&piece);
    }
    Ok(Some(full))
}

impl IndexStore {
    /// Returns the most recent current conversations permitted by `scope` and
    /// `visible`. Redacted/forgotten sources trigger `StaleGeneration` (same
    /// defense as `retrieve_scoped`), and `scope` is enforced in SQL before
    /// `LIMIT` so excluded private/ungranted chats cannot leak through rows,
    /// dates, counts, or `has_more`.
    pub fn recent_conversations_scoped(
        &self,
        limit: usize,
        visible: &mut (impl SourceVisibility + ?Sized),
        scope: SourceScope<'_>,
    ) -> Result<RecentChatsResponse> {
        if limit == 0 || limit > MAX_RECENT_CHATS_LIMIT {
            return Err(IndexError::InvalidQuery);
        }
        let encode = |ids| serde_json::to_string(ids).map_err(|_| IndexError::InvalidQuery);
        let (allow_json, deny_json) = match scope {
            SourceScope::All => (None, None),
            SourceScope::Only(ids) => (Some(encode(ids)?), None),
            SourceScope::Except(ids) => (None, Some(encode(ids)?)),
        };

        let db = self.connection()?;
        let hidden_json = assert_projection_current(&db, visible)?;
        let hidden_set: Option<HashSet<String>> = match hidden_json.as_deref() {
            Some("[]") => Some(HashSet::new()),
            Some(json) => {
                let ids: Vec<String> =
                    serde_json::from_str(json).map_err(|_| IndexError::InvalidQuery)?;
                Some(ids.into_iter().collect())
            }
            None => None,
        };

        let fetch_limit = (limit + 1) as i64;
        let mut stmt = db.prepare(
            "SELECT r.source_id, r.archive_id, r.snapshot_id, r.conversation_id,
                    r.provider, r.title, r.captured_at
             FROM revisions r
             WHERE r.is_current = 1
               AND (?1 IS NULL OR r.source_id IN (SELECT value FROM json_each(?1)))
               AND (?2 IS NULL OR r.source_id NOT IN (SELECT value FROM json_each(?2)))
             ORDER BY julianday(r.captured_at) DESC, r.captured_at DESC, r.source_id ASC
             LIMIT ?3",
        )?;
        let rows = stmt
            .query_map(
                params![allow_json.as_deref(), deny_json.as_deref(), fetch_limit],
                |row| {
                    Ok(RecentChatSummary {
                        source_id: row.get(0)?,
                        archive_id: row.get(1)?,
                        snapshot_id: row.get(2)?,
                        conversation_id: row.get(3)?,
                        provider: row.get(4)?,
                        title: row.get(5)?,
                        captured_at: row.get(6)?,
                        last_owner_text: None,
                    })
                },
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        if let Some(hidden) = hidden_set.as_ref() {
            for chat in &rows {
                if hidden.contains(&chat.source_id) {
                    return Err(IndexError::StaleGeneration);
                }
            }
        } else {
            let mut decisions: BTreeMap<String, bool> = BTreeMap::new();
            for chat in &rows {
                let shown = match decisions.get(&chat.source_id) {
                    Some(shown) => *shown,
                    None => {
                        let shown = visible.is_visible(&chat.source_id)?;
                        decisions.insert(chat.source_id.clone(), shown);
                        shown
                    }
                };
                if !shown {
                    return Err(IndexError::StaleGeneration);
                }
            }
        }

        let has_more = rows.len() > limit;
        let mut chats: Vec<RecentChatSummary> = rows.into_iter().take(limit).collect();

        for chat in &mut chats {
            chat.last_owner_text =
                load_latest_owner_message(&db, &chat.source_id, &chat.snapshot_id)?;
        }

        Ok(RecentChatsResponse { chats, has_more })
    }

    /// Returns the whole reassembled latest owner message text (unmasked) for
    /// each given `(source_id, snapshot_id)` pair. Callers disclosing remotely
    /// MUST mask secrets before truncating.
    pub fn latest_owner_texts(
        &self,
        revisions: &[(String, String)],
    ) -> Result<BTreeMap<(String, String), String>> {
        let mut out = BTreeMap::new();
        if revisions.is_empty() {
            return Ok(out);
        }
        let db = self.connection()?;
        for (source_id, snapshot_id) in revisions {
            if let Some(text) = load_latest_owner_message(&db, source_id, snapshot_id)? {
                out.insert((source_id.clone(), snapshot_id.clone()), text);
            }
        }
        Ok(out)
    }
}
