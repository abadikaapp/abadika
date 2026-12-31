//! MP-JOB-01: the full search index rebuild runs as a background job. It goes
//! one batch of chats at a time and lets go of every lock in between, so search,
//! saving, forgetting a chat and Lock never wait for the whole rebuild. Imports
//! keep their own job table.

use abadika_index::{
    jobs::{self, Job, JobKind, JobState, JobStore},
    vault_archive::VaultCaptureStore,
    IndexError, IndexStats, Result,
};
use abadika_security::{SecurityGate, UnlockLease};
use std::{
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

/// One worker at a time, so the same job never runs twice.
static RUNNER: Mutex<()> = Mutex::new(());
/// How long a batch waits for a search or a read before it goes ahead anyway.
const WAIT_FOR_INTERACTIVE: Duration = Duration::from_secs(2);
const FIRST_BATCH: usize = 16;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Start {
    /// The owner asked for a rebuild.
    Requested,
    /// The app was unlocked: only go on with a job that was cut off.
    AfterUnlock,
}

fn pending(jobs: &JobStore) -> Result<Option<Job>> {
    jobs.active(JobKind::IndexRebuild)
}

pub(crate) fn run(
    vault: &Arc<VaultCaptureStore>,
    write_gate: &Mutex<()>,
    security: &SecurityGate,
    lease: UnlockLease,
    start: Start,
) -> Result<IndexStats> {
    let check = || {
        security
            .validate_lease(lease)
            .map_err(|_| IndexError::Revoked)
    };
    let jobs = vault.open_job_store()?;
    // Seen before waiting: a request that arrives while the same rebuild runs
    // is answered by it.
    let waiting = pending(&jobs)?;
    let _runner = RUNNER.lock().unwrap_or_else(|error| error.into_inner());
    check()?;
    // No worker runs now, so a job still marked running was cut off.
    jobs.recover()?;
    let job = match pending(&jobs)? {
        Some(job) => job,
        None => {
            if start == Start::AfterUnlock {
                return Err(IndexError::Revoked);
            }
            if let Some(waiting) = waiting {
                if jobs.job(waiting.id)?.state == JobState::Done {
                    return vault.open_index_store()?.stats();
                }
            }
            let hash = vault
                .open_index_store()?
                .rebuild_input_hash(vault, jobs.jobs()?.len())?;
            jobs.enqueue(JobKind::IndexRebuild, &hash)?
        }
    };
    if job.state == JobState::Paused {
        jobs.transition(job.id, JobState::Queued, None)?;
    }
    // Its own thread, at low priority: the work never borrows the app's pool.
    thread::scope(|scope| {
        scope
            .spawn(|| work(vault, write_gate, security, lease, &jobs, job.id))
            .join()
            .unwrap_or(Err(IndexError::InvalidJob))
    })
}

fn work(
    vault: &Arc<VaultCaptureStore>,
    write_gate: &Mutex<()>,
    security: &SecurityGate,
    lease: UnlockLease,
    jobs: &JobStore,
    id: i64,
) -> Result<IndexStats> {
    lower_priority();
    jobs::background_thread();
    let mut limit = FIRST_BATCH;
    let mut inserted = 0;
    let mut latest = None;
    jobs::drive(
        jobs,
        id,
        || jobs::make_way(WAIT_FOR_INTERACTIVE),
        |checkpoint| {
            // Lock order: privacy, then the index writer, then SQLite.
            let _privacy = vault.disclosure_fence()?;
            crate::serialized_archive_index_writer(write_gate, security, lease, || {
                let authority = vault.open_state_store()?;
                let index = vault.open_index_store()?;
                // Timed from here: opening costs the same for any batch size.
                let started = Instant::now();
                let (step, stats) =
                    index.rebuild_vault_batch(vault, &authority, checkpoint, limit, || {
                        security
                            .validate_lease(lease)
                            .map_err(|_| IndexError::Revoked)
                    })?;
                inserted += stats.inserted_revisions;
                latest = Some(stats);
                limit = jobs::next_batch(limit, started.elapsed());
                Ok(step)
            })
        },
    )?;
    match latest {
        Some(mut stats) if jobs.job(id)?.state == JobState::Done => {
            stats.inserted_revisions = inserted;
            Ok(stats)
        }
        // Stopped before the end: the job stays for later.
        _ => Err(IndexError::Revoked),
    }
}

/// Go on with a rebuild that a Lock or a restart cut off, if there is one.
pub(crate) fn resume_after_unlock(
    vault: Arc<VaultCaptureStore>,
    write_gate: Arc<Mutex<()>>,
    security: SecurityGate,
    lease: UnlockLease,
) {
    // No job file means nobody ever asked for a rebuild: do not make one.
    if !vault.has_job_file() {
        return;
    }
    thread::spawn(move || {
        // Nothing to resume is the usual case and says nothing about search.
        let found = vault.open_job_store().and_then(|jobs| pending(&jobs));
        if !matches!(found, Ok(Some(job)) if job.state != JobState::Paused) {
            return;
        }
        let _ = crate::search_state::SEARCH.update(true, || {
            run(&vault, &write_gate, &security, lease, Start::AfterUnlock).map(|_| ())
        });
    });
}

#[cfg(windows)]
fn lower_priority() {
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
    };
    // SAFETY: the pseudo handle of the current thread needs no closing.
    unsafe {
        SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}

#[cfg(not(windows))]
fn lower_priority() {}

#[cfg(test)]
mod tests {
    use super::*;
    use abadika_archive::Capture;
    use abadika_security::vault::{CryptoVault, VaultManifest};

    const PASSWORD: &[u8] = b"synthetic-only-rebuild-job-password";

    fn chat(number: usize) -> Capture {
        let id = format!("123e4567-e89b-12d3-a456-{number:012}");
        serde_json::from_value(serde_json::json!({
            "schema_version": 1, "provider": "chatgpt",
            "conversation_id": id,
            "source_url": format!("https://chatgpt.com/c/{id}"),
            "title": "Synthetic job chat", "captured_at": "2026-12-31T00:00:00Z",
            "capture_method": "manual-dom", "completeness": "partial", "warnings": [],
            "messages": [{"id":"one", "role":"user", "text": format!("jobneedle number{number}"),
                "format":"plain", "attachments":[]}]
        }))
        .unwrap()
    }

    fn vault(
        chats: usize,
    ) -> (
        tempfile::TempDir,
        SecurityGate,
        UnlockLease,
        Arc<VaultCaptureStore>,
    ) {
        let home = tempfile::tempdir().unwrap();
        let security = SecurityGate::open(home.path().join("gate.json")).unwrap();
        security.initialize(PASSWORD).unwrap();
        let lease = security.require_unlocked().unwrap();
        let (crypto, _recovery, manifest): (CryptoVault, _, VaultManifest) =
            CryptoVault::provision(&security, lease).unwrap();
        let root = home.path().join("vault");
        manifest.persist_new(&root).unwrap();
        let vault = Arc::new(VaultCaptureStore::open(&root, crypto, &security, lease).unwrap());
        for number in 0..chats {
            vault.save(chat(number)).unwrap();
        }
        (home, security, lease, vault)
    }

    #[test]
    fn a_request_rebuilds_every_chat_and_an_unlock_goes_on_with_a_cut_off_job() {
        let (_home, security, lease, vault) = vault(40);
        let gate = Mutex::new(());
        // Nothing to go on with: nothing runs.
        assert!(run(&vault, &gate, &security, lease, Start::AfterUnlock).is_err());

        let stats = run(&vault, &gate, &security, lease, Start::Requested).unwrap();
        assert_eq!(
            (stats.sources, stats.revisions, stats.inserted_revisions),
            (40, 40, 40)
        );
        let jobs = vault.open_job_store().unwrap();
        assert_eq!(jobs.jobs().unwrap().len(), 1);
        assert_eq!(jobs.jobs().unwrap()[0].state, JobState::Done);

        // A rebuild that was cut off while running.
        let id = jobs
            .enqueue(JobKind::IndexRebuild, &"ab".repeat(32))
            .unwrap()
            .id;
        jobs.transition(id, JobState::Running, None).unwrap();
        run(&vault, &gate, &security, lease, Start::AfterUnlock).unwrap();
        assert_eq!(jobs.job(id).unwrap().state, JobState::Done);
        let found = vault
            .open_index_store()
            .unwrap()
            .search("jobneedle", false, 50)
            .unwrap();
        assert_eq!(found.len(), 40);
    }

    #[test]
    fn an_unlock_makes_no_job_file_when_nothing_was_ever_rebuilt() {
        let (_home, security, lease, vault) = vault(1);
        resume_after_unlock(
            vault.clone(),
            Arc::new(Mutex::new(())),
            security.clone(),
            lease,
        );
        assert!(!vault.has_job_file());
    }

    #[test]
    fn two_requests_at_once_share_one_run() {
        let (_home, security, lease, vault) = vault(20);
        let gate = Mutex::new(());
        // Hold the index writer so the first run cannot finish early.
        let held = gate.lock().unwrap();
        thread::scope(|scope| {
            let first = scope.spawn(|| run(&vault, &gate, &security, lease, Start::Requested));
            let jobs = vault.open_job_store().unwrap();
            let deadline = Instant::now() + Duration::from_secs(60);
            while pending(&jobs).unwrap().is_none() {
                assert!(Instant::now() < deadline, "the first run never started");
                thread::sleep(Duration::from_millis(10));
            }
            let second = scope.spawn(|| run(&vault, &gate, &security, lease, Start::Requested));
            thread::sleep(Duration::from_millis(500));
            drop(held);
            assert_eq!(first.join().unwrap().unwrap().revisions, 20);
            assert_eq!(second.join().unwrap().unwrap().revisions, 20);
        });
        assert_eq!(vault.open_job_store().unwrap().jobs().unwrap().len(), 1);
    }
}
