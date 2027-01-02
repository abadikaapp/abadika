//! MP-ADR-018 Amendment 3 (MP-WP40): web sign-ins that survive Lock.
//!
//! No schema change: one `settings` row per refresh token, keyed by the token's
//! SHA-256 (`remote_refresh:v1:<hash>`). Nothing is kept unless the state
//! database is encrypted. A rotated token stays as a `used` row until it
//! expires, so presenting it again still revokes its family. A malformed row
//! is an error, never "no sign-in".
use crate::{Result, StateError, StateStore};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};

const PREFIX: &str = "remote_refresh:v1:";
/// The built-in tunnel's node and certificate keys, as the helper hands them
/// over: one row per tsnet state key.
const NODE_PREFIX: &str = "remote_node:v1:";
pub const MAX_NODE_KEYS: usize = 64;
const MAX_NODE_KEY_LEN: usize = 256;
const MAX_NODE_VALUE_LEN: usize = 512 * 1024;
/// Rows kept across every web app; the oldest used ones go first.
pub const MAX_REMOTE_REFRESH_ROWS: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteRefresh {
    pub client_id: String,
    pub class: String,
    pub resource: String,
    pub family: String,
    pub used: bool,
    pub approved_at: u64,
    pub last_used_at: u64,
    pub expires_at: u64,
}

fn key(token_hash: &str) -> Result<String> {
    if token_hash.len() != 64
        || !token_hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(StateError::InvalidValue);
    }
    Ok(format!("{PREFIX}{token_hash}"))
}

fn rows(tx: &Transaction<'_>) -> Result<Vec<(String, RemoteRefresh)>> {
    let mut statement = tx.prepare(
        "SELECT key,value_json FROM settings WHERE substr(key,1,?1)=?2 ORDER BY key LIMIT ?3",
    )?;
    let found = statement.query_map(
        params![
            PREFIX.len() as i64,
            PREFIX,
            (MAX_REMOTE_REFRESH_ROWS * 2) as i64
        ],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )?;
    let mut out = Vec::new();
    for row in found {
        let (key, value) = row?;
        let value = serde_json::from_str(&value).map_err(|_| StateError::Corrupt)?;
        out.push((key, value));
    }
    Ok(out)
}

fn delete_where(tx: &Transaction<'_>, matches: impl Fn(&RemoteRefresh) -> bool) -> Result<usize> {
    let mut removed = 0;
    for (key, row) in rows(tx)? {
        if matches(&row) {
            removed += tx.execute("DELETE FROM settings WHERE key=?1", [key])?;
        }
    }
    Ok(removed)
}

/// Runs inside the client revocation transaction: a revoked app keeps nothing.
pub(crate) fn forget_client(tx: &Transaction<'_>, client_id: &str) -> Result<()> {
    delete_where(tx, |row| row.client_id == client_id)?;
    Ok(())
}

impl StateStore {
    /// Web sign-ins are only ever written to an encrypted state database.
    pub fn keeps_remote_sign_ins(&self) -> bool {
        self.is_encrypted()
    }

    pub fn remote_refresh(&self, token_hash: &str) -> Result<Option<RemoteRefresh>> {
        let key = key(token_hash)?;
        let value: Option<String> = self
            .read_connection()?
            .query_row("SELECT value_json FROM settings WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .optional()?;
        value
            .map(|value| serde_json::from_str(&value).map_err(|_| StateError::Corrupt))
            .transpose()
    }

    /// Writes (or replaces) rows in one transaction, dropping expired ones.
    /// Over the cap, the oldest rows go: used ones before live ones.
    pub fn put_remote_refresh(&self, now_ms: u64, put: &[(String, RemoteRefresh)]) -> Result<()> {
        if !self.keeps_remote_sign_ins() {
            return Err(StateError::InvalidValue);
        }
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        delete_where(&tx, |row| row.expires_at <= now_ms)?;
        for (hash, row) in put {
            let value = serde_json::to_string(row).map_err(|_| StateError::InvalidValue)?;
            tx.execute(
                "INSERT INTO settings(key,value_json) VALUES(?1,?2)
                 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
                params![key(hash)?, value],
            )?;
        }
        let mut all = rows(&tx)?;
        if all.len() > MAX_REMOTE_REFRESH_ROWS {
            all.sort_by_key(|(_, row)| (!row.used, row.last_used_at));
            for (key, _) in &all[..all.len() - MAX_REMOTE_REFRESH_ROWS] {
                tx.execute("DELETE FROM settings WHERE key=?1", [key])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Reuse of a rotated token, or a replayed code: the whole family ends.
    pub fn forget_remote_family(&self, family: &str) -> Result<usize> {
        self.forget_remote_where(|row| row.family == family)
    }

    /// "Sign out all", password change and restore from backup.
    pub fn forget_remote_sign_ins(&self) -> Result<usize> {
        let mut db = self.connection()?;
        // Removed secrets must not stay readable in free pages.
        db.pragma_update(None, "secure_delete", true)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // By prefix, not by parsing: a damaged row must go too.
        let removed = tx.execute(
            "DELETE FROM settings WHERE substr(key,1,?1)=?2",
            params![PREFIX.len() as i64, PREFIX],
        )?;
        tx.commit()?;
        Ok(removed)
    }

    fn forget_remote_where(&self, matches: impl Fn(&RemoteRefresh) -> bool) -> Result<usize> {
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let removed = delete_where(&tx, matches)?;
        tx.commit()?;
        Ok(removed)
    }

    /// The saved tunnel state, for the helper's start message.
    pub fn remote_node_state(&self) -> Result<Vec<(String, String)>> {
        let db = self.read_connection()?;
        let mut statement = db.prepare(
            "SELECT key,value_json FROM settings WHERE substr(key,1,?1)=?2 ORDER BY key LIMIT ?3",
        )?;
        let rows = statement.query_map(
            params![
                NODE_PREFIX.len() as i64,
                NODE_PREFIX,
                (MAX_NODE_KEYS + 1) as i64
            ],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )?;
        let mut out = Vec::new();
        for row in rows {
            let (key, value) = row?;
            let value: String = serde_json::from_str(&value).map_err(|_| StateError::Corrupt)?;
            out.push((key[NODE_PREFIX.len()..].to_owned(), value));
        }
        if out.len() > MAX_NODE_KEYS {
            return Err(StateError::Corrupt);
        }
        Ok(out)
    }

    /// `value` is base64 from the helper; `None` removes the key.
    pub fn set_remote_node_value(&self, key: &str, value: Option<&str>) -> Result<()> {
        if !self.keeps_remote_sign_ins()
            || key.is_empty()
            || key.len() > MAX_NODE_KEY_LEN
            || key.chars().any(char::is_control)
            || value.is_some_and(|value| value.len() > MAX_NODE_VALUE_LEN)
        {
            return Err(StateError::InvalidValue);
        }
        let row = format!("{NODE_PREFIX}{key}");
        let mut db = self.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        match value {
            None => {
                tx.execute("DELETE FROM settings WHERE key=?1", [&row])?;
            }
            Some(value) => {
                tx.execute(
                    "INSERT INTO settings(key,value_json) VALUES(?1,?2)
                     ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
                    params![
                        row,
                        serde_json::to_string(value).map_err(|_| StateError::InvalidValue)?
                    ],
                )?;
                let count: i64 = tx.query_row(
                    "SELECT count(*) FROM settings WHERE substr(key,1,?1)=?2",
                    params![NODE_PREFIX.len() as i64, NODE_PREFIX],
                    |r| r.get(0),
                )?;
                if count as usize > MAX_NODE_KEYS {
                    return Err(StateError::InvalidValue);
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Disconnecting Tailscale, "Sign out all" and restore: the machine has to
    /// sign in to Tailscale again.
    pub fn forget_remote_node(&self) -> Result<usize> {
        let db = self.connection()?;
        db.pragma_update(None, "secure_delete", true)?;
        Ok(db.execute(
            "DELETE FROM settings WHERE substr(key,1,?1)=?2",
            params![NODE_PREFIX.len() as i64, NODE_PREFIX],
        )?)
    }
}
