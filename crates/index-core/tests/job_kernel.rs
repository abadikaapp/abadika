#![cfg(feature = "sqlcipher-preview")]
//! MP-JOB-01 against a real encrypted vault: the job file, the index rebuild in
//! batches, Lock, a forgotten chat, a killed process and both backups. Every
//! key, password and chat here is synthetic test data.
use abadika_archive::Capture;
use abadika_index::{
    jobs::{self, JobKind, JobState, JobStore, JOBS_FILE},
    vault_archive::VaultCaptureStore,
    vault_online_backup::VaultOnlineBackup,
    IndexError, Result,
};
use abadika_security::{
    vault::{CryptoVault, RecoverySecret, VaultManifest},
    vault_backup::PortableBackup,
    SecurityGate, UnlockLease,
};
use abadika_state::{ClientCapability, SourceDescriptor, SourceKey};
use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const PASSWORD: &[u8] = b"synthetic-only-job-kernel-password";
const NEEDLE: &str = "jobkernelneedle";

struct Fixture {
    home: tempfile::TempDir,
    gate: SecurityGate,
    lease: UnlockLease,
    manifest: VaultManifest,
    recovery: RecoverySecret,
    archive: VaultCaptureStore,
}

impl Fixture {
    fn root(&self) -> PathBuf {
        self.home.path().join("vault")
    }
    fn crypto(&self, lease: UnlockLease) -> CryptoVault {
        CryptoVault::restore_with_recovery(&self.gate, lease, &self.manifest, &self.recovery)
            .unwrap()
    }
    /// Lock happened: unlock again and open the archive as the app would.
    fn unlock_again(&mut self) {
        self.gate.unlock(PASSWORD).unwrap();
        self.lease = self.gate.require_unlocked().unwrap();
        let crypto = self.crypto(self.lease);
        self.archive =
            VaultCaptureStore::open(self.root(), crypto, &self.gate, self.lease).unwrap();
    }
    fn hits(&self) -> usize {
        self.archive
            .open_index_store()
            .unwrap()
            .search(NEEDLE, false, 100)
            .unwrap()
            .len()
    }
    fn sync(&self) {
        let state = self.archive.open_state_store().unwrap();
        self.archive
            .open_index_store()
            .unwrap()
            .sync_vault_with_check(&self.archive, &state, || Ok(()))
            .unwrap();
    }
    fn new_job(&self) -> (JobStore, i64) {
        let jobs = self.archive.open_job_store().unwrap();
        let hash = self
            .archive
            .open_index_store()
            .unwrap()
            .rebuild_input_hash(&self.archive, jobs.jobs().unwrap().len())
            .unwrap();
        let id = jobs.enqueue(JobKind::IndexRebuild, &hash).unwrap().id;
        (jobs, id)
    }
}

fn conversation_id(number: usize) -> String {
    format!("123e4567-e89b-12d3-a456-{number:012}")
}

fn chat(number: usize, messages: usize) -> Capture {
    let id = conversation_id(number);
    let messages: Vec<_> = (0..messages)
        .map(|message| {
            serde_json::json!({
                "id": format!("m{message}"), "role": if message % 2 == 0 { "user" } else { "assistant" },
                "text": format!(
                    "{NEEDLE} chat{number} message{message} a synthetic sentence about \
                     gardens, ledgers and slow trains that fills one ordinary reply"
                ),
                "format": "plain", "attachments": []
            })
        })
        .collect();
    serde_json::from_value(serde_json::json!({
        "schema_version": 1, "provider": "chatgpt", "conversation_id": id,
        "source_url": format!("https://chatgpt.com/c/{id}"),
        "title": format!("Synthetic job chat {number}"),
        "captured_at": "2026-12-31T00:00:00Z", "capture_method": "manual-dom",
        "completeness": "partial", "warnings": [], "messages": messages
    }))
    .unwrap()
}

fn fixture(chats: usize, messages: usize) -> Fixture {
    let home = tempfile::tempdir().unwrap();
    let gate = SecurityGate::open(home.path().join("gate.json")).unwrap();
    gate.initialize(PASSWORD).unwrap();
    let lease = gate.require_unlocked().unwrap();
    let (crypto, recovery, manifest) = CryptoVault::provision(&gate, lease).unwrap();
    let root = home.path().join("vault");
    manifest.persist_new(&root).unwrap();
    let archive = VaultCaptureStore::open(&root, crypto, &gate, lease).unwrap();
    for number in 0..chats {
        archive.save(chat(number, messages)).unwrap();
    }
    let fixture = Fixture {
        home,
        gate,
        lease,
        manifest,
        recovery,
        archive,
    };
    fixture.sync();
    fixture
}

/// The loop the app runs, with a small batch.
fn rebuild(
    archive: &VaultCaptureStore,
    jobs: &JobStore,
    id: i64,
    batch: usize,
    between: impl FnMut(),
    mut check: impl FnMut() -> Result<()>,
) -> Result<()> {
    jobs::drive(jobs, id, between, |checkpoint| {
        let _privacy = archive.disclosure_fence()?;
        let state = archive.open_state_store()?;
        let index = archive.open_index_store()?;
        index
            .rebuild_vault_batch(archive, &state, checkpoint, batch, &mut check)
            .map(|(step, _)| step)
    })
}

#[test]
fn a_rebuild_in_batches_ends_like_a_whole_one() {
    let f = fixture(11, 3);
    let index = f.archive.open_index_store().unwrap();
    let before = index.stats().unwrap();
    let (jobs, id) = f.new_job();
    let mut pauses = 0;
    rebuild(&f.archive, &jobs, id, 4, || pauses += 1, || Ok(())).unwrap();
    // 11 chats in batches of 4, then the finishing pass.
    assert_eq!(pauses, 4);
    let job = jobs.job(id).unwrap();
    assert_eq!(
        (job.state, job.processed, job.total),
        (JobState::Done, 11, 11)
    );
    let after = index.stats().unwrap();
    assert_eq!(
        (after.sources, after.revisions, after.chunks),
        (before.sources, before.revisions, before.chunks)
    );
    assert_eq!(f.hits(), 11 * 3);
}

#[test]
fn a_batch_reports_its_own_chats_and_only_the_first_counts_them_all() {
    let f = fixture(7, 2);
    let state = f.archive.open_state_store().unwrap();
    let index = f.archive.open_index_store().unwrap();
    let step = |checkpoint: &str| {
        index
            .rebuild_vault_batch(&f.archive, &state, checkpoint, 3, || Ok(()))
            .unwrap()
    };
    let (first, stats) = step("");
    assert_eq!(
        (first.processed, first.total, first.done),
        (3, Some(7), false)
    );
    assert_eq!((stats.inserted_revisions, stats.sources), (3, 0));
    let (second, _) = step(&first.checkpoint);
    assert_eq!((second.processed, second.total), (3, None));
    let (third, _) = step(&second.checkpoint);
    assert_eq!(third.processed, 1);
    let (last, stats) = step(&third.checkpoint);
    assert!(last.done);
    assert_eq!(
        (stats.sources, stats.revisions, stats.inserted_revisions),
        (7, 7, 0)
    );
    assert_eq!(f.hits(), 7 * 2);
}

#[test]
fn a_rebuild_in_batches_indexes_the_title_archive_shows() {
    let f = fixture(3, 2);
    // A long copy with a wrong name, then a shorter save with the right one:
    // the long copy stays on screen under the newer name.
    let mut long = chat(7, 6);
    long.title = "Wrong synthetic name".into();
    f.archive.save(long).unwrap();
    let mut short = chat(7, 2);
    short.title = "Right synthetic name".into();
    f.archive.save(short).unwrap();
    let (jobs, id) = f.new_job();
    rebuild(&f.archive, &jobs, id, 2, || {}, || Ok(())).unwrap();
    let titles: std::collections::BTreeSet<String> = f
        .archive
        .open_index_store()
        .unwrap()
        .search("chat7", false, 50)
        .unwrap()
        .into_iter()
        .map(|hit| hit.title)
        .collect();
    assert_eq!(titles, ["Right synthetic name".to_owned()].into());
}

#[test]
fn a_missing_damaged_or_foreign_job_file_is_made_again() {
    let f = fixture(2, 1);
    let path = f.root().join(JOBS_FILE);
    let (_, _) = f.new_job();
    assert!(!fs::read(&path).unwrap().starts_with(b"SQLite format 3\0"));

    fs::remove_file(&path).unwrap();
    assert!(f
        .archive
        .open_job_store()
        .unwrap()
        .jobs()
        .unwrap()
        .is_empty());

    f.new_job();
    fs::write(&path, b"not a database at all, only synthetic bytes").unwrap();
    assert!(f
        .archive
        .open_job_store()
        .unwrap()
        .jobs()
        .unwrap()
        .is_empty());

    let other = fixture(1, 1);
    other.new_job();
    fs::copy(other.root().join(JOBS_FILE), &path).unwrap();
    assert!(f
        .archive
        .open_job_store()
        .unwrap()
        .jobs()
        .unwrap()
        .is_empty());
    // The other vault still has its own.
    assert_eq!(
        other
            .archive
            .open_job_store()
            .unwrap()
            .jobs()
            .unwrap()
            .len(),
        1
    );
    // Nothing else was touched.
    assert_eq!(f.hits(), 2);
}

#[test]
fn lock_during_a_batch_stops_it_and_the_job_goes_on_after_unlock() {
    let mut f = fixture(12, 1);
    let (jobs, id) = f.new_job();
    let mut calls = 0;
    let gate = f.gate.clone();
    let lease = f.lease;
    let result = rebuild(
        &f.archive,
        &jobs,
        id,
        4,
        || {},
        || {
            calls += 1;
            // Inside the second batch.
            if calls == 15 {
                gate.lock();
            }
            gate.validate_lease(lease).map_err(|_| IndexError::Revoked)
        },
    );
    assert!(matches!(result, Err(IndexError::Revoked)), "{result:?}");
    // Nothing can start or go on while locked.
    assert!(f.archive.open_job_store().is_err());
    assert!(jobs
        .enqueue(JobKind::IndexRebuild, &"cd".repeat(32))
        .is_err());

    f.unlock_again();
    assert_eq!(f.hits(), 12, "the index was never half built");
    let jobs = f.archive.open_job_store().unwrap();
    let job = jobs.job(id).unwrap();
    assert_eq!((job.state, job.processed), (JobState::Running, 4));
    assert!(!job.checkpoint.is_empty());
    assert_eq!(jobs.recover().unwrap(), 1);
    rebuild(&f.archive, &jobs, id, 4, || {}, || Ok(())).unwrap();
    assert_eq!(jobs.job(id).unwrap().state, JobState::Done);
    assert_eq!(f.hits(), 12);
}

#[test]
fn a_chat_forgotten_during_a_rebuild_is_not_brought_back() {
    let f = fixture(9, 1);
    let state = f.archive.open_state_store().unwrap();
    let admin = "a".repeat(64);
    state
        .issue_client(
            "client:v1:owner",
            "Owner",
            &admin,
            &[ClientCapability::Admin],
        )
        .unwrap();
    // One chat of the first batch and one that no batch has reached yet.
    let mut order: Vec<usize> = (0..9).collect();
    order.sort_by_key(|number| abadika_archive::archive_id("chatgpt", &conversation_id(*number)));
    let forgotten: Vec<String> = [order[0], order[8]]
        .iter()
        .map(|number| {
            state
                .register_source(&SourceDescriptor {
                    provider: "chatgpt",
                    source_namespace: "mind-place-chatgpt-archive-v1",
                    source_kind: "conversation",
                    key: SourceKey::External(&conversation_id(*number)),
                })
                .unwrap()
        })
        .collect();
    let (jobs, id) = f.new_job();
    let mut turn = 0;
    rebuild(
        &f.archive,
        &jobs,
        id,
        3,
        || {
            turn += 1;
            // Between the first and the second batch.
            if turn == 2 {
                for source in &forgotten {
                    state
                        .redact_source(&admin, source, "Synthetic owner")
                        .unwrap();
                }
            }
        },
        || Ok(()),
    )
    .unwrap();
    assert_eq!(jobs.job(id).unwrap().state, JobState::Done);
    let index = f.archive.open_index_store().unwrap();
    assert_eq!(index.stats().unwrap().sources, 7);
    assert_eq!(f.hits(), 7);
}

#[test]
fn a_process_killed_during_a_batch_leaves_an_archive_that_opens_and_finishes() {
    let mut f = fixture(12, 1);
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "killed_batch_child", "--nocapture"])
        .env("MP_JOB_SYNTHETIC_HOME", f.home.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // Synthetic recovery bytes travel only through an anonymous pipe.
    child
        .stdin
        .take()
        .unwrap()
        .write_all(f.recovery.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    assert!(
        f.home.path().join("aborting").is_file(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );

    f.gate.lock();
    f.unlock_again();
    // Opening runs the full database check; every chat is still found.
    assert_eq!(f.hits(), 12);
    for number in 0..12 {
        let id = abadika_archive::archive_id("chatgpt", &conversation_id(number));
        f.archive.read(&id, None).unwrap();
    }
    let jobs = f.archive.open_job_store().unwrap();
    let job = jobs.jobs().unwrap().pop().unwrap();
    assert_eq!((job.state, job.processed), (JobState::Running, 4));
    assert_eq!(jobs.recover().unwrap(), 1);
    rebuild(&f.archive, &jobs, job.id, 4, || {}, || Ok(())).unwrap();
    assert_eq!(jobs.job(job.id).unwrap().state, JobState::Done);
    assert_eq!(f.hits(), 12);
}

#[test]
fn killed_batch_child() {
    let Some(home) = std::env::var_os("MP_JOB_SYNTHETIC_HOME") else {
        return;
    };
    let home = PathBuf::from(home);
    let mut raw = [0u8; 32];
    std::io::stdin().read_exact(&mut raw).unwrap();
    let recovery = RecoverySecret::from_exported_bytes(raw);
    let gate = SecurityGate::open(home.join("gate.json")).unwrap();
    gate.unlock(PASSWORD).unwrap();
    let lease = gate.require_unlocked().unwrap();
    let root = home.join("vault");
    let manifest = VaultManifest::read(&root).unwrap();
    let crypto = CryptoVault::restore_with_recovery(&gate, lease, &manifest, &recovery).unwrap();
    let archive = VaultCaptureStore::open(&root, crypto, &gate, lease).unwrap();
    let jobs = archive.open_job_store().unwrap();
    let id = jobs
        .enqueue(JobKind::IndexRebuild, &"ef".repeat(32))
        .unwrap()
        .id;
    let mut calls = 0;
    let _ = rebuild(
        &archive,
        &jobs,
        id,
        4,
        || {},
        || {
            calls += 1;
            // Inside the second batch, with its rows written and not committed.
            if calls == 20 {
                fs::write(home.join("aborting"), b"now").unwrap();
                std::process::abort();
            }
            Ok(())
        },
    );
}

#[test]
fn backups_work_with_a_job_file_and_leave_it_out() {
    let f = fixture(2, 1);
    let (jobs, _) = f.new_job();
    drop(jobs);
    let root = f.root();
    // Left behind by a process that was killed.
    fs::write(root.join(format!("{JOBS_FILE}-journal")), b"leftover").unwrap();
    let crypto = f.crypto(f.lease);
    let online = f.home.path().join("online");
    VaultOnlineBackup::create(&f.gate, f.lease, &crypto, &root, &online, 1).unwrap();
    let restored = f.home.path().join("restored");
    VaultOnlineBackup::restore(&f.gate, f.lease, &online, &restored, &f.recovery).unwrap();
    for folder in [online.join("payload"), restored.clone()] {
        for entry in fs::read_dir(folder).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert!(!name.starts_with(JOBS_FILE), "{name}");
        }
    }
    // The portable bundle wants closed databases, as the app has them when it
    // bundles a restored or staged copy. Put job files into that copy.
    for suffix in ["", "-wal", "-shm", "-journal"] {
        fs::write(restored.join(format!("{JOBS_FILE}{suffix}")), b"leftover").unwrap();
    }
    let portable = f.home.path().join("portable");
    PortableBackup::create(&f.gate, f.lease, &crypto, &restored, &portable, 2).unwrap();
    for entry in fs::read_dir(portable.join("payload")).unwrap() {
        let name = entry.unwrap().file_name().to_string_lossy().into_owned();
        assert!(!name.starts_with(JOBS_FILE), "{name}");
    }
}

// ---- Measurement (run by hand) --------------------------------------------

fn p95(mut samples: Vec<Duration>) -> Duration {
    samples.sort();
    samples[(samples.len() * 95).div_ceil(100) - 1]
}

fn median(mut samples: Vec<Duration>) -> Duration {
    samples.sort();
    samples[samples.len() / 2]
}

/// What the app's search does each time: open the index, look up, give back.
fn searches(f: &Fixture, rounds: usize) -> Vec<Duration> {
    (0..rounds)
        .map(|round| {
            let started = Instant::now();
            let hits = f
                .archive
                .open_index_store()
                .unwrap()
                .search(&format!("chat{}", round * 7), false, 20)
                .unwrap();
            let took = started.elapsed();
            assert!(!hits.is_empty());
            std::thread::sleep(Duration::from_millis(100));
            took
        })
        .collect()
}

#[test]
#[ignore = "measurement: cargo test --release ... -- --ignored --nocapture"]
fn search_time_while_an_import_or_a_rebuild_runs() {
    const ROUNDS: usize = 60;
    let chats: usize = std::env::var("MP_JOB_MEASURE_CHATS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(1500);
    let f = fixture(chats, 8);
    let alone = searches(&f, ROUNDS);

    let stop = AtomicBool::new(false);
    let (during_rebuild, rebuilds) = std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            jobs::background_thread();
            let mut batches = 0usize;
            while !stop.load(Ordering::SeqCst) {
                let (jobs, id) = f.new_job();
                let mut limit = 16;
                let result = jobs::drive(
                    &jobs,
                    id,
                    || jobs::make_way(Duration::from_secs(2)),
                    |checkpoint| {
                        if stop.load(Ordering::SeqCst) {
                            return Err(IndexError::Revoked);
                        }
                        let _privacy = f.archive.disclosure_fence()?;
                        let state = f.archive.open_state_store()?;
                        let index = f.archive.open_index_store()?;
                        let started = Instant::now();
                        let (step, _) = index.rebuild_vault_batch(
                            &f.archive,
                            &state,
                            checkpoint,
                            limit,
                            || Ok(()),
                        )?;
                        limit = jobs::next_batch(limit, started.elapsed());
                        batches += 1;
                        Ok(step)
                    },
                );
                assert!(
                    matches!(result, Ok(()) | Err(IndexError::Revoked)),
                    "{result:?}"
                );
            }
            batches
        });
        // Let the job get going.
        std::thread::sleep(Duration::from_secs(1));
        let samples = searches(&f, ROUNDS);
        stop.store(true, Ordering::SeqCst);
        (samples, worker.join().unwrap())
    });

    // The finishing step is the one over the whole archive; a checkpoint after
    // the last id runs it alone.
    let stop = AtomicBool::new(false);
    let (during_finish, finishes) = std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            jobs::background_thread();
            let mut took = Vec::new();
            while !stop.load(Ordering::SeqCst) {
                let _privacy = f.archive.disclosure_fence().unwrap();
                let state = f.archive.open_state_store().unwrap();
                let index = f.archive.open_index_store().unwrap();
                let started = Instant::now();
                let (step, _) = index
                    .rebuild_vault_batch(&f.archive, &state, "~", 16, || Ok(()))
                    .unwrap();
                assert!(step.done);
                took.push(started.elapsed());
            }
            took
        });
        std::thread::sleep(Duration::from_secs(1));
        let samples = searches(&f, ROUNDS);
        stop.store(true, Ordering::SeqCst);
        (samples, worker.join().unwrap())
    });

    let stop = AtomicBool::new(false);
    let (during_import, imported) = std::thread::scope(|scope| {
        let importer = scope.spawn(|| {
            let mut saved = 0usize;
            while !stop.load(Ordering::SeqCst) {
                for _ in 0..25 {
                    f.archive.save(chat(chats + saved, 8)).unwrap();
                    saved += 1;
                }
                f.sync();
            }
            saved
        });
        std::thread::sleep(Duration::from_secs(1));
        let samples = searches(&f, ROUNDS);
        stop.store(true, Ordering::SeqCst);
        (samples, importer.join().unwrap())
    });

    println!("chats={chats} rounds={ROUNDS}");
    for (name, samples) in [
        ("alone", &alone),
        ("during rebuild job", &during_rebuild),
        ("during the finishing step", &during_finish),
        ("during import", &during_import),
    ] {
        println!(
            "{name}: median {:?}, p95 {:?}",
            median(samples.clone()),
            p95(samples.clone())
        );
    }
    println!("rebuild batches={rebuilds} chats saved during import={imported}");
    println!(
        "finishing step: median {:?} over {} runs",
        median(finishes.clone()),
        finishes.len()
    );
}

/// Total rebuild time, whole against in batches, and what one batch costs.
#[test]
#[ignore = "measurement: cargo test --release ... -- --ignored --nocapture"]
fn rebuild_time_in_batches_against_whole() {
    let sizes: Vec<usize> = std::env::var("MP_JOB_SCALE_CHATS")
        .ok()
        .map(|value| {
            value
                .split(',')
                .filter_map(|size| size.parse().ok())
                .collect()
        })
        .unwrap_or_else(|| vec![750, 3000]);
    for chats in sizes {
        let f = fixture(chats, 8);
        let state = f.archive.open_state_store().unwrap();
        let index = f.archive.open_index_store().unwrap();
        let started = Instant::now();
        index
            .rebuild_vault_with_check(&f.archive, &state, || Ok(()))
            .unwrap();
        let whole = started.elapsed();
        // What a forgotten chat, a save or a Lock may have to wait for.
        let one = median(
            (0..5)
                .map(|_| {
                    let started = Instant::now();
                    index
                        .rebuild_vault_batch(&f.archive, &state, "", 16, || Ok(()))
                        .unwrap();
                    started.elapsed()
                })
                .collect(),
        );
        let (jobs, id) = f.new_job();
        let mut limit = 16;
        let mut batches = 0;
        let started = Instant::now();
        jobs::drive(
            &jobs,
            id,
            || {},
            |checkpoint| {
                let _privacy = f.archive.disclosure_fence()?;
                let state = f.archive.open_state_store()?;
                let index = f.archive.open_index_store()?;
                let started = Instant::now();
                let (step, _) =
                    index.rebuild_vault_batch(&f.archive, &state, checkpoint, limit, || Ok(()))?;
                limit = jobs::next_batch(limit, started.elapsed());
                batches += 1;
                Ok(step)
            },
        )
        .unwrap();
        let batched = started.elapsed();
        println!(
            "chats={chats}: whole {whole:?} ({:?}/chat); in batches {batched:?} ({:?}/chat), \
             {batches} steps, last limit {limit}; one batch of 16: {one:?}",
            whole / chats as u32,
            batched / chats as u32,
        );
    }
}
