//! MP-JOB-01: the background job kernel.
//!
//! A job is progress bookkeeping and nothing else: kind, state, input hash,
//! checkpoint, counts, times and a stable error code. Never a title, a path,
//! chat text or a source name. The file sits next to the search index, has its
//! own derived key and is disposable: when it is missing, damaged or from
//! another vault it is made again and only job progress is lost. It is not part
//! of a backup.

use crate::{configure, safe_path, IndexError, Result};
use abadika_security::vault_fence::VaultWriterFence;
use abadika_state::CipherKey;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

pub const JOBS_FILE: &str = "jobs.sqlite3";
const APPLICATION_ID: i64 = 0x4D50_4A42; // "MPJB"
const VERSION: i64 = 1;
const SCHEMA: &str = "
CREATE TABLE jobs(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','running','paused','failed','done')),
    input_hash TEXT NOT NULL,
    checkpoint TEXT NOT NULL DEFAULT '',
    processed INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    error_code TEXT,
    UNIQUE(kind,input_hash)
);";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobKind {
    IndexRebuild,
}
impl JobKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::IndexRebuild => "index_rebuild",
        }
    }
    fn parse(value: &str) -> Result<Self> {
        match value {
            "index_rebuild" => Ok(Self::IndexRebuild),
            _ => Err(IndexError::InvalidJob),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobState {
    Queued,
    Running,
    Paused,
    Failed,
    Done,
}
impl JobState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Failed => "failed",
            Self::Done => "done",
        }
    }
    fn parse(value: &str) -> Result<Self> {
        [
            Self::Queued,
            Self::Running,
            Self::Paused,
            Self::Failed,
            Self::Done,
        ]
        .into_iter()
        .find(|state| state.as_str() == value)
        .ok_or(IndexError::InvalidJob)
    }
    /// The only transitions there are. `done` is final.
    pub fn may_become(self, next: Self) -> bool {
        use JobState::{Done, Failed, Paused, Queued, Running};
        matches!(
            (self, next),
            (Queued, Running | Paused)
                | (Running, Queued | Paused | Failed | Done)
                | (Paused, Queued)
                | (Failed, Queued)
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Job {
    pub id: i64,
    pub kind: JobKind,
    pub state: JobState,
    pub input_hash: String,
    /// Opaque to the kernel; written only after its batch is committed.
    pub checkpoint: String,
    pub processed: u64,
    pub total: u64,
    pub created_at: i64,
    pub updated_at: i64,
    pub error_code: Option<String>,
}

pub struct JobStore {
    path: PathBuf,
    cipher_key: Option<Arc<CipherKey>>,
}

struct JobConnection {
    db: Connection,
    _writer: Option<VaultWriterFence>,
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |age| age.as_secs() as i64)
}

fn busy(error: &IndexError) -> bool {
    matches!(
        error,
        IndexError::Sql(rusqlite::Error::SqliteFailure(failure, _))
            if matches!(
                failure.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            )
    )
}

impl JobStore {
    /// Open the job file, making it again when it cannot be used.
    pub fn open_encrypted(
        path: impl AsRef<Path>,
        raw_key: [u8; 32],
        gate: &abadika_security::SecurityGate,
        lease: abadika_security::UnlockLease,
    ) -> Result<Self> {
        let store = Self {
            path: path.as_ref().to_owned(),
            cipher_key: Some(CipherKey::new(raw_key, gate, lease)),
        };
        let checked = store.check_or_create();
        match checked {
            Ok(()) => Ok(store),
            // Lock, not damage: keep the file.
            Err(error) => {
                gate.validate_lease(lease)
                    .map_err(|_| IndexError::Revoked)?;
                if busy(&error) || matches!(error, IndexError::UnsafePath | IndexError::Revoked) {
                    return Err(error);
                }
                store.discard()?;
                store.check_or_create()?;
                Ok(store)
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn open_plain(path: impl AsRef<Path>) -> Result<Self> {
        let store = Self {
            path: path.as_ref().to_owned(),
            cipher_key: None,
        };
        store.check_or_create()?;
        Ok(store)
    }

    fn connect(&self) -> Result<JobConnection> {
        safe_path(&self.path)?;
        let parent = self.path.parent().ok_or(IndexError::UnsafePath)?;
        let writer = if self.cipher_key.is_some() && parent.join("vault-v1.json").exists() {
            // Not damage of the job file: never a reason to remove it.
            Some(VaultWriterFence::writer(parent).map_err(|_| IndexError::UnsafePath)?)
        } else {
            None
        };
        let db = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        if let Some(key) = self.cipher_key.as_ref() {
            key.unlock(&db)?;
        }
        configure(&db)?;
        Ok(JobConnection {
            db,
            _writer: writer,
        })
    }

    fn check_or_create(&self) -> Result<()> {
        let mut connection = self.connect()?;
        let tx = connection
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let tables: i64 =
            tx.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get(0))?;
        if tables == 0 {
            tx.execute_batch(SCHEMA)?;
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
            tx.pragma_update(None, "user_version", VERSION)?;
            tx.commit()?;
            return Ok(());
        }
        let application: i64 = tx.query_row("PRAGMA application_id", [], |row| row.get(0))?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        let sql: Option<String> = tx
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='jobs'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let intact: String = tx.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        if application != APPLICATION_ID
            || version != VERSION
            || sql.as_deref().map(str::trim) != Some(SCHEMA.trim().trim_end_matches(';'))
            || intact != "ok"
        {
            return Err(IndexError::InvalidJob);
        }
        tx.commit()?;
        Ok(())
    }

    fn discard(&self) -> Result<()> {
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut name = self.path.clone().into_os_string();
            name.push(suffix);
            let file = PathBuf::from(name);
            safe_path(&file)?;
            match fs::remove_file(&file) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }

    fn read(db: &Connection, id: i64) -> Result<Job> {
        Self::query(db, "WHERE id=?1", params![id])?
            .pop()
            .ok_or(IndexError::InvalidJob)
    }

    fn query(db: &Connection, filter: &str, values: impl rusqlite::Params) -> Result<Vec<Job>> {
        let mut statement = db.prepare(&format!(
            "SELECT id,kind,state,input_hash,checkpoint,processed,total,created_at,updated_at,
                    error_code FROM jobs {filter} ORDER BY id"
        ))?;
        let mut rows = statement.query(values)?;
        let mut jobs = Vec::new();
        while let Some(row) = rows.next()? {
            jobs.push(Job {
                id: row.get(0)?,
                kind: JobKind::parse(&row.get::<_, String>(1)?)?,
                state: JobState::parse(&row.get::<_, String>(2)?)?,
                input_hash: row.get(3)?,
                checkpoint: row.get(4)?,
                processed: u64::try_from(row.get::<_, i64>(5)?).unwrap_or(0),
                total: u64::try_from(row.get::<_, i64>(6)?).unwrap_or(0),
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
                error_code: row.get(9)?,
            });
        }
        Ok(jobs)
    }

    fn write<T>(&self, change: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut connection = self.connect()?;
        let tx = connection
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = change(&tx)?;
        tx.commit()?;
        Ok(out)
    }

    fn move_to(db: &Connection, id: i64, next: JobState, error: Option<&str>) -> Result<()> {
        let job = Self::read(db, id)?;
        if !job.state.may_become(next) {
            return Err(IndexError::InvalidJob);
        }
        db.execute(
            "UPDATE jobs SET state=?2,error_code=?3,updated_at=?4,
                    checkpoint=CASE WHEN ?2='done' THEN '' ELSE checkpoint END
             WHERE id=?1",
            params![id, next.as_str(), error, now()],
        )?;
        Ok(())
    }

    pub fn jobs(&self) -> Result<Vec<Job>> {
        Self::query(&self.connect()?.db, "", [])
    }

    pub fn job(&self, id: i64) -> Result<Job> {
        Self::read(&self.connect()?.db, id)
    }

    /// The job of this kind that is waiting, running or paused, if any.
    pub fn active(&self, kind: JobKind) -> Result<Option<Job>> {
        Ok(Self::query(
            &self.connect()?.db,
            "WHERE kind=?1 AND state IN ('queued','running','paused')",
            [kind.as_str()],
        )?
        .into_iter()
        .next())
    }

    /// The same kind and input is one job: a finished one is returned as it is,
    /// a failed one is queued again, nothing is ever added twice.
    pub fn enqueue(&self, kind: JobKind, input_hash: &str) -> Result<Job> {
        if input_hash.len() != 64 || !input_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(IndexError::InvalidJob);
        }
        self.write(|db| {
            db.execute(
                "INSERT OR IGNORE INTO jobs(kind,state,input_hash,created_at,updated_at)
                 VALUES(?1,'queued',?2,?3,?3)",
                params![kind.as_str(), input_hash, now()],
            )?;
            let id: i64 = db.query_row(
                "SELECT id FROM jobs WHERE kind=?1 AND input_hash=?2",
                params![kind.as_str(), input_hash],
                |row| row.get(0),
            )?;
            if Self::read(db, id)?.state == JobState::Failed {
                Self::move_to(db, id, JobState::Queued, None)?;
            }
            Self::read(db, id)
        })
    }

    pub fn transition(&self, id: i64, next: JobState, error_code: Option<&str>) -> Result<()> {
        self.write(|db| Self::move_to(db, id, next, error_code))
    }

    /// After a restart or a Lock, what was running starts again from its
    /// checkpoint. Only call this while no worker of this process runs.
    pub fn recover(&self) -> Result<usize> {
        self.write(|db| {
            Ok(db.execute(
                "UPDATE jobs SET state='queued',updated_at=?1 WHERE state='running'",
                [now()],
            )?)
        })
    }

    /// Only for a batch that is committed, of a job that runs or was paused
    /// while that batch ran.
    pub fn checkpoint(&self, id: i64, checkpoint: &str, processed: u64, total: u64) -> Result<()> {
        self.write(|db| {
            let changed = db.execute(
                "UPDATE jobs SET checkpoint=?2,processed=?3,total=?4,updated_at=?5
                 WHERE id=?1 AND state IN ('running','paused')",
                params![id, checkpoint, processed as i64, total as i64, now()],
            )?;
            if changed == 1 {
                Ok(())
            } else {
                Err(IndexError::InvalidJob)
            }
        })
    }
}

/// What one committed batch did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub checkpoint: String,
    /// Items handled by this batch.
    pub processed: u64,
    /// Everything there is to do. `None` keeps what the job already has.
    pub total: Option<u64>,
    pub done: bool,
}

/// Run a queued job to its end, one batch at a time. `make_way` is called
/// between batches; `batch` gets the last checkpoint, does one batch and
/// publishes it completely before it returns.
pub fn drive(
    store: &JobStore,
    id: i64,
    mut make_way: impl FnMut(),
    mut batch: impl FnMut(&str) -> Result<Step>,
) -> Result<()> {
    store.transition(id, JobState::Running, None)?;
    let job = store.job(id)?;
    let (mut checkpoint, mut processed, mut total) = (job.checkpoint, job.processed, job.total);
    loop {
        make_way();
        // Stops here when someone paused it.
        if store.job(id)?.state != JobState::Running {
            return Ok(());
        }
        let step = match batch(&checkpoint) {
            Ok(step) => step,
            Err(error) => {
                // After Lock the file cannot be opened any more; the job stays
                // `running` and `recover` queues it at the next unlock.
                let _ = if matches!(error, IndexError::Revoked) {
                    store.transition(id, JobState::Queued, None)
                } else {
                    store.transition(id, JobState::Failed, Some(error.code()))
                };
                return Err(error);
            }
        };
        processed += step.processed;
        if step.done {
            // Paused during the last batch: resuming finds nothing left to do.
            if store.job(id)?.state != JobState::Running {
                return Ok(());
            }
            return store.transition(id, JobState::Done, None);
        }
        checkpoint = step.checkpoint;
        total = step.total.unwrap_or(total);
        store.checkpoint(id, &checkpoint, processed, total)?;
    }
}

/// The next batch size, from how long the last batch took: small enough that a
/// forgotten chat or a new save never waits long, large enough that a large
/// archive still finishes.
pub fn next_batch(limit: usize, took: Duration) -> usize {
    if took < Duration::from_millis(250) {
        limit.saturating_mul(2).min(512)
    } else if took > Duration::from_secs(1) {
        (limit / 2).max(4)
    } else {
        limit
    }
}

// ---- Interactive work goes first ------------------------------------------

static INTERACTIVE: AtomicUsize = AtomicUsize::new(0);
thread_local!(static BACKGROUND: Cell<bool> = const { Cell::new(false) });

/// Held while a search or read for the person or an app is running.
pub struct Interactive(bool);

impl Drop for Interactive {
    fn drop(&mut self) {
        if self.0 {
            INTERACTIVE.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

pub fn interactive() -> Interactive {
    let counts = !BACKGROUND.with(Cell::get);
    if counts {
        INTERACTIVE.fetch_add(1, Ordering::SeqCst);
    }
    Interactive(counts)
}

/// Mark this thread as a job worker: its own reads do not make it wait.
pub fn background_thread() {
    BACKGROUND.with(|flag| flag.set(true));
}

/// Wait while a search or read is active, but never longer than `limit`, so the
/// job still finishes. A short pause always lets a waiting writer in.
pub fn make_way(limit: Duration) {
    let started = Instant::now();
    thread::sleep(Duration::from_millis(10));
    while INTERACTIVE.load(Ordering::SeqCst) > 0 && started.elapsed() < limit {
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use JobState::{Done, Failed, Paused, Queued, Running};

    const HASH: &str = "1111111111111111111111111111111111111111111111111111111111111111";
    const OTHER: &str = "2222222222222222222222222222222222222222222222222222222222222222";

    fn store() -> (tempfile::TempDir, JobStore) {
        let home = tempfile::tempdir().unwrap();
        let store = JobStore::open_plain(home.path().join(JOBS_FILE)).unwrap();
        (home, store)
    }

    fn in_state(store: &JobStore, state: JobState, hash: &str) -> i64 {
        let id = store.enqueue(JobKind::IndexRebuild, hash).unwrap().id;
        let path: &[JobState] = match state {
            Queued => &[],
            Running => &[Running],
            Paused => &[Paused],
            Failed => &[Running, Failed],
            Done => &[Running, Done],
        };
        for next in path {
            store.transition(id, *next, None).unwrap();
        }
        id
    }

    #[test]
    fn every_transition_is_allowed_or_refused_as_listed() {
        let all = [Queued, Running, Paused, Failed, Done];
        let allowed = [
            (Queued, Running),
            (Queued, Paused),
            (Running, Queued),
            (Running, Paused),
            (Running, Failed),
            (Running, Done),
            (Paused, Queued),
            (Failed, Queued),
        ];
        for from in all {
            for to in all {
                let (_home, store) = store();
                let id = in_state(&store, from, HASH);
                let result = store.transition(id, to, None);
                if allowed.contains(&(from, to)) {
                    result.unwrap();
                    assert_eq!(store.job(id).unwrap().state, to, "{from:?} -> {to:?}");
                } else {
                    assert!(
                        matches!(result, Err(IndexError::InvalidJob)),
                        "{from:?} -> {to:?}"
                    );
                    assert_eq!(store.job(id).unwrap().state, from);
                }
            }
        }
    }

    #[test]
    fn the_same_input_is_one_job_and_a_finished_one_is_not_repeated() {
        let (_home, store) = store();
        let first = store.enqueue(JobKind::IndexRebuild, HASH).unwrap();
        assert_eq!(store.enqueue(JobKind::IndexRebuild, HASH).unwrap(), first);
        assert_ne!(
            store.enqueue(JobKind::IndexRebuild, OTHER).unwrap().id,
            first.id
        );
        store.transition(first.id, Running, None).unwrap();
        // Claimed once: a second worker cannot start it.
        assert!(store.transition(first.id, Running, None).is_err());
        store
            .transition(first.id, Failed, Some("MP_INDEX_IO"))
            .unwrap();
        let again = store.enqueue(JobKind::IndexRebuild, HASH).unwrap();
        assert_eq!(
            (again.id, again.state, again.error_code),
            (first.id, Queued, None)
        );
        store.transition(first.id, Running, None).unwrap();
        store.transition(first.id, Done, None).unwrap();
        assert_eq!(
            store.enqueue(JobKind::IndexRebuild, HASH).unwrap().state,
            Done
        );
        assert_eq!(store.jobs().unwrap().len(), 2);
        assert!(store.enqueue(JobKind::IndexRebuild, "not a hash").is_err());
    }

    #[test]
    fn a_checkpoint_survives_a_restart_and_the_job_goes_on_from_it() {
        let (home, store) = store();
        let id = store.enqueue(JobKind::IndexRebuild, HASH).unwrap().id;
        store.transition(id, Running, None).unwrap();
        store.checkpoint(id, "b", 2, 5).unwrap();
        drop(store);

        let store = JobStore::open_plain(home.path().join(JOBS_FILE)).unwrap();
        assert_eq!(store.job(id).unwrap().state, Running);
        assert_eq!(store.recover().unwrap(), 1);
        let mut seen = Vec::new();
        drive(
            &store,
            id,
            || {},
            |checkpoint| {
                seen.push(checkpoint.to_owned());
                let done = seen.len() == 2;
                Ok(Step {
                    checkpoint: "d".into(),
                    processed: 2,
                    total: Some(5),
                    done,
                })
            },
        )
        .unwrap();
        assert_eq!(seen, ["b", "d"]);
        let job = store.job(id).unwrap();
        assert_eq!(
            (job.state, job.checkpoint.as_str(), job.processed),
            (Done, "", 4)
        );
        // A finished job takes no checkpoint.
        assert!(store.checkpoint(id, "e", 1, 5).is_err());
    }

    #[test]
    fn a_failed_batch_keeps_the_last_checkpoint_and_records_only_a_code() {
        let (_home, store) = store();
        let id = store.enqueue(JobKind::IndexRebuild, HASH).unwrap().id;
        let mut calls = 0;
        let result = drive(
            &store,
            id,
            || {},
            |_| {
                calls += 1;
                if calls == 2 {
                    return Err(IndexError::InvalidEvidence);
                }
                Ok(Step {
                    checkpoint: "a".into(),
                    processed: 1,
                    total: Some(3),
                    done: false,
                })
            },
        );
        assert!(matches!(result, Err(IndexError::InvalidEvidence)));
        let job = store.job(id).unwrap();
        assert_eq!((job.state, job.checkpoint.as_str()), (Failed, "a"));
        assert_eq!(
            job.error_code.as_deref(),
            Some(IndexError::InvalidEvidence.code())
        );
    }

    #[test]
    fn a_pause_stops_at_the_next_batch_and_a_lock_queues_it_again() {
        let (_home, store) = store();
        let id = store.enqueue(JobKind::IndexRebuild, HASH).unwrap().id;
        let mut batches = 0;
        drive(
            &store,
            id,
            || {},
            |_| {
                batches += 1;
                store.transition(id, Paused, None)?;
                Ok(Step {
                    checkpoint: "a".into(),
                    processed: 1,
                    total: Some(3),
                    done: false,
                })
            },
        )
        .unwrap();
        // The committed batch is remembered and nothing more runs.
        let job = store.job(id).unwrap();
        assert_eq!(
            (batches, job.state, job.checkpoint.as_str()),
            (1, Paused, "a")
        );
        store.transition(id, Queued, None).unwrap();
        let result = drive(&store, id, || {}, |_| Err(IndexError::Revoked));
        assert!(matches!(result, Err(IndexError::Revoked)));
        assert_eq!(store.job(id).unwrap().state, Queued);
    }

    #[test]
    fn interactive_work_is_waited_for_up_to_the_limit() {
        let guard = interactive();
        let started = Instant::now();
        make_way(Duration::from_millis(80));
        assert!(started.elapsed() >= Duration::from_millis(80));
        drop(guard);
        thread::spawn(|| {
            background_thread();
            let _own = interactive();
            let started = Instant::now();
            make_way(Duration::from_secs(5));
            assert!(started.elapsed() < Duration::from_secs(5));
        })
        .join()
        .unwrap();
    }
}
