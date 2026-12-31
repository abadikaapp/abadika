//! Reproducible archive-to-FTS scale qualification (synthetic, no user data).
//! Run explicitly with MP_QUAL_CHUNKS=10000|100000|1000000.
//! This is ignored in normal unit tests; Windows qualification CI runs all tiers.
use abadika_archive::{ArchiveStore, Capture, Message};
use abadika_index::{ContextPreset, ContextRequest, IndexStore, QueryTerm, RetrievalRequest};
use abadika_state::{canonical_source_id, MemoryClaim, SourceDescriptor, SourceKey, StateStore};
use rusqlite::Connection;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
    time::Instant,
};

const MESSAGES_PER_CONVERSATION: usize = 10_000;
const NAMESPACE: &str = "mind-place-chatgpt-archive-v1";

fn conversation_id(number: usize) -> String {
    format!("00000000-0000-4000-8000-{number:012x}")
}

fn capture(number: usize, messages: usize, last: bool) -> Capture {
    let conversation_id = conversation_id(number);
    let messages = (0..messages)
        .map(|part| {
            let marker = if number == 0 && part == 0 {
                " firstrareneedle"
            } else if last && part == messages - 1 {
                " lastrareneedle"
            } else {
                ""
            };
            Message {
                id: format!("message-{part:05}"),
                role: if part % 2 == 0 { "user" } else { "assistant" }.into(),
                text: format!(
                    "archival qualification passage conversation {number} message {part} with durable provenance{marker}"
                ),
                format: "plain".into(),
                authored_at: None,
                model: None,
                attachments: vec![],
            }
        })
        .collect();

    Capture {
        schema_version: 1,
        provider: "chatgpt".into(),
        conversation_id: conversation_id.clone(),
        source_url: format!("https://chatgpt.com/c/{conversation_id}"),
        title: format!("Qualification conversation {number}"),
        conversation_created_at: None,
        conversation_updated_at: None,
        captured_at: "2026-10-18T08:00:00Z".into(),
        capture_method: "manual-dom".into(),
        completeness: "partial".into(),
        warnings: vec![],
        messages,
    }
}

fn raw_hashes(archive: &ArchiveStore, snapshots: &[(String, String)]) -> BTreeMap<String, String> {
    snapshots
        .iter()
        .map(|(archive_id, snapshot_id)| {
            let name = format!("{archive_id}/{snapshot_id}");
            let path = archive
                .root()
                .join("conversations")
                .join(archive_id)
                .join("captures")
                .join(format!("{snapshot_id}.jsonl"));
            let digest = format!("{:x}", Sha256::digest(fs::read(path).unwrap()));
            (name, digest)
        })
        .collect()
}

fn canonical(number: usize) -> String {
    let key = conversation_id(number);
    canonical_source_id(&SourceDescriptor {
        provider: "chatgpt",
        source_namespace: NAMESPACE,
        source_kind: "conversation",
        key: SourceKey::External(&key),
    })
    .unwrap()
}

fn db_bytes(path: &Path) -> u64 {
    ["", "-wal", "-shm"]
        .iter()
        .map(|suffix| {
            let filename = format!("{}{suffix}", path.file_name().unwrap().to_string_lossy());
            fs::metadata(path.with_file_name(filename))
                .map(|meta| meta.len())
                .unwrap_or(0)
        })
        .sum()
}

fn delete_disposable_index(path: &Path) {
    // All IndexStore operations open and close their own SQLite connections.
    // Delete only the disposable index and its sidecars, never state or raw files.
    fs::remove_file(path).unwrap();
    for suffix in ["-wal", "-shm"] {
        let filename = format!("{}{suffix}", path.file_name().unwrap().to_string_lossy());
        let sidecar = path.with_file_name(filename);
        if sidecar.exists() {
            fs::remove_file(sidecar).unwrap();
        }
    }
}

fn fts_integrity(path: &Path) {
    let db = Connection::open(path).unwrap();
    let foreign_keys: i64 = db
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(foreign_keys, 0, "derived FK violation");
    let health: String = db
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap();
    assert_eq!(health, "ok", "derived index integrity");
    // rank=1 also compares external FTS rows against the content table.
    db.execute(
        "INSERT INTO chunks_fts(chunks_fts, rank) VALUES('integrity-check', 1)",
        [],
    )
    .unwrap();
}

const MIN_P95_GATE_ROUNDS: usize = 40;
const MIN_P99_GATE_ROUNDS: usize = 200;
const LATENCY_ROUNDS: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LatencySummary {
    rounds: usize,
    median_us: u128,
    p95_us: u128,
    p99_us: u128,
    p99_gated: bool,
}

fn percentile_us(sorted: &[u128], percentile: usize) -> u128 {
    assert!(!sorted.is_empty(), "latency sample set cannot be empty");
    assert!(
        (1..=100).contains(&percentile),
        "percentile must be within 1..=100"
    );
    let rank = (sorted.len() * percentile).div_ceil(100);
    sorted[rank.saturating_sub(1).min(sorted.len() - 1)]
}

fn summarize_latency_us(mut samples: Vec<u128>) -> LatencySummary {
    assert!(
        samples.len() >= MIN_P95_GATE_ROUNDS,
        "p95 latency gate requires at least {MIN_P95_GATE_ROUNDS} measured rounds, got {}",
        samples.len()
    );
    samples.sort_unstable();
    let rounds = samples.len();
    LatencySummary {
        rounds,
        median_us: percentile_us(&samples, 50),
        p95_us: percentile_us(&samples, 95),
        p99_us: percentile_us(&samples, 99),
        p99_gated: rounds >= MIN_P99_GATE_ROUNDS,
    }
}

fn check_p95_gate(summary: LatencySummary, limit_us: u128) -> Result<(), String> {
    if summary.rounds < MIN_P95_GATE_ROUNDS {
        return Err(format!(
            "p95 latency gate requires at least {MIN_P95_GATE_ROUNDS} measured rounds, got {}",
            summary.rounds
        ));
    }
    if summary.p95_us > limit_us {
        return Err(format!(
            "p95={}us > gate={}us (median={}us, p99={}us, rounds={})",
            summary.p95_us, limit_us, summary.median_us, summary.p99_us, summary.rounds
        ));
    }
    Ok(())
}

fn measure_latency_us(rounds: usize, mut action: impl FnMut()) -> LatencySummary {
    assert!(
        rounds >= MIN_P95_GATE_ROUNDS,
        "p95 latency gate requires at least {MIN_P95_GATE_ROUNDS} measured rounds, got {rounds}"
    );
    // Warmup once, then measure every round.
    action();
    let mut samples = Vec::with_capacity(rounds);
    for _ in 0..rounds {
        let start = Instant::now();
        action();
        samples.push(start.elapsed().as_micros());
    }
    summarize_latency_us(samples)
}

#[test]
#[ignore = "explicit Windows CI/storage qualification only"]
fn qualifies_archive_scale() {
    let count: usize = env::var("MP_QUAL_CHUNKS")
        .expect("MP_QUAL_CHUNKS must be set explicitly")
        .parse()
        .expect("valid integer chunk tier");
    assert!([10_000, 100_000, 1_000_000].contains(&count));

    let dir = tempfile::tempdir().unwrap();
    let archive = ArchiveStore::open(dir.path().join("archive-v1")).unwrap();
    let state_path = dir.path().join("state.sqlite3");
    let index_path = dir.path().join("index.sqlite3");
    let state = StateStore::open(&state_path).unwrap();
    let index = IndexStore::open(&index_path).unwrap();
    let total_conversations = count / MESSAGES_PER_CONVERSATION;
    let mut receipts = Vec::with_capacity(total_conversations);

    let generate_started = Instant::now();
    for number in 0..total_conversations {
        let receipt = archive
            .save(capture(
                number,
                MESSAGES_PER_CONVERSATION,
                number == total_conversations - 1,
            ))
            .unwrap();
        receipts.push((receipt.id, receipt.snapshot_id));
    }
    let generated_ms = generate_started.elapsed().as_millis();
    let evidence_before = raw_hashes(&archive, &receipts);

    let sync_started = Instant::now();
    let initial = index.sync(&archive, &state).unwrap();
    let sync_ms = sync_started.elapsed().as_millis();
    assert_eq!(initial.sources as usize, total_conversations);
    assert_eq!(initial.revisions as usize, total_conversations);
    assert_eq!(initial.chunks as usize, count + total_conversations);
    assert_eq!(initial.inserted_revisions as usize, total_conversations);

    let first_id = canonical(0);
    let last_id = canonical(total_conversations - 1);
    assert!(state.source(&first_id).unwrap().is_some());
    assert!(state.source(&last_id).unwrap().is_some());

    // This is user-authored state, not reconstructible from the disposable FTS.
    state
        .create_project("qualification-project", "Durable project")
        .unwrap();
    state
        .create_memory_claim(&MemoryClaim {
            id: "qualification-claim".into(),
            statement: "Canonical evidence survives index deletion".into(),
            asserted_by: "user".into(),
            epistemic_origin: "explicit".into(),
            status: "active".into(),
        })
        .unwrap();
    state
        .add_claim_source_evidence("qualification-claim", &last_id, "source")
        .unwrap();

    let lookup_started = Instant::now();
    let first = index.search("firstrareneedle", false, 10).unwrap();
    let last = index.search("lastrareneedle", false, 10).unwrap();
    let lookup_ms = lookup_started.elapsed().as_millis();
    assert_eq!(first.len(), 1);
    assert_eq!(last.len(), 1);
    assert_eq!(first[0].source_id, first_id);
    assert_eq!(last[0].source_id, last_id);
    assert_eq!(first[0].message_id, "message-00000");
    assert_eq!(last[0].message_id, "message-09999");
    fts_integrity(&index_path);

    // Same runner and 1E corpus: relative guardrails, not user-device SLAs.
    let ranked_query = RetrievalRequest {
        queries: vec![QueryTerm::Text("firstrareneedle".into())],
        ..Default::default()
    };
    let context_query = ContextRequest {
        queries: vec![QueryTerm::Text("firstrareneedle".into())],
        preset: ContextPreset::Fast,
        ..Default::default()
    };
    let legacy_latency = measure_latency_us(LATENCY_ROUNDS, || {
        assert_eq!(index.search("firstrareneedle", false, 10).unwrap().len(), 1);
    });
    let ranked_latency = measure_latency_us(LATENCY_ROUNDS, || {
        let result = index.inspect_retrieval(&ranked_query).unwrap();
        assert_eq!(result.result.hits.len(), 1);
        assert_eq!(result.result.hits[0].source_id, first_id);
        assert_eq!(result.result.hits[0].score_contributions.len(), 1);
    });
    let context_latency = measure_latency_us(LATENCY_ROUNDS, || {
        let result = index.inspect_context(&archive, &context_query).unwrap();
        assert_eq!(result.result.source_count, 1);
        assert_eq!(result.result.groups[0].source_id, first_id);
    });
    let ranked_gate_us = (legacy_latency.median_us * 20).max(50_000);
    let context_gate_us = (legacy_latency.median_us * 100).max(500_000);
    check_p95_gate(ranked_latency, ranked_gate_us).unwrap_or_else(|detail| {
        panic!(
            "ranked inspection p95 latency regression: {detail} (legacy_median={}us, legacy_p95={}us)",
            legacy_latency.median_us, legacy_latency.p95_us
        )
    });
    check_p95_gate(context_latency, context_gate_us).unwrap_or_else(|detail| {
        panic!(
            "context inspection p95 latency regression: {detail} (legacy_median={}us, legacy_p95={}us)",
            legacy_latency.median_us, legacy_latency.p95_us
        )
    });
    let ranked_before_rebuild = index.retrieve(&ranked_query).unwrap();

    let noop_started = Instant::now();
    let noop = index.sync(&archive, &state).unwrap();
    let noop_ms = noop_started.elapsed().as_millis();
    assert_eq!(noop.inserted_revisions, 0);
    assert_eq!(noop.chunks, initial.chunks);
    let first_index_bytes = db_bytes(&index_path);

    // Physical deletion is intentional; state/source IDs and JSONL are sacred.
    delete_disposable_index(&index_path);
    let rebuilt = IndexStore::open(&index_path).unwrap();
    assert_eq!(rebuilt.stats().unwrap().chunks, 0);
    assert!(rebuilt
        .search("firstrareneedle", false, 10)
        .unwrap()
        .is_empty());

    let rebuild_started = Instant::now();
    let restored = rebuilt.rebuild(&archive, &state).unwrap();
    let rebuild_ms = rebuild_started.elapsed().as_millis();
    assert_eq!(restored.sources, initial.sources);
    assert_eq!(restored.revisions, initial.revisions);
    assert_eq!(restored.chunks, initial.chunks);
    assert_eq!(restored.inserted_revisions, initial.inserted_revisions);
    assert_eq!(raw_hashes(&archive, &receipts), evidence_before);
    // Reopening validates the authoritative state schema and persistent identities.
    let reopened_state = StateStore::open(&state_path).unwrap();
    assert!(reopened_state.source(&first_id).unwrap().is_some());
    assert!(reopened_state.source(&last_id).unwrap().is_some());
    assert_eq!(
        reopened_state
            .get_project("qualification-project")
            .unwrap()
            .unwrap()
            .name,
        "Durable project"
    );
    let canonical_db = Connection::open(&state_path).unwrap();
    let evidence_count: i64 = canonical_db
        .query_row(
            "SELECT COUNT(*) FROM claim_evidence
         WHERE claim_id='qualification-claim' AND source_ref=?1",
            [&last_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(evidence_count, 1, "curated evidence reference survived");
    let claim_count: i64 = canonical_db
        .query_row(
            "SELECT COUNT(*) FROM memory_claims WHERE id='qualification-claim'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(claim_count, 1);
    drop(canonical_db);

    let post_lookup_started = Instant::now();
    assert_eq!(rebuilt.search("firstrareneedle", false, 10).unwrap(), first);
    assert_eq!(rebuilt.search("lastrareneedle", false, 10).unwrap(), last);
    let restored_lookup_ms = post_lookup_started.elapsed().as_millis();
    assert_eq!(
        rebuilt.retrieve(&ranked_query).unwrap(),
        ranked_before_rebuild
    );
    fts_integrity(&index_path);

    let receipt = json!({
        "schema": "mind-place-phase-1e-storage-qualification-v1",
        "kind": "synthetic-archive-end-to-end",
        "platform": env::consts::OS,
        "sqlite_version": rusqlite::version(),
        "target_message_chunks": count,
        "actual_fts_chunks": restored.chunks,
        "conversations": total_conversations,
        "revisions": restored.revisions,
        "generated_ms": generated_ms,
        "initial_sync_ms": sync_ms,
        "rare_lookup_pair_ms": lookup_ms,
        "noop_sync_ms": noop_ms,
        "phase_2d_latency_rounds": LATENCY_ROUNDS,
        "phase_2d_latency_gate_metric": "p95_us",
        "phase_2d_p99_policy": if legacy_latency.p99_gated { "gated" } else { "report_only" },
        "phase_2d_legacy_lookup_median_us": legacy_latency.median_us,
        "phase_2d_legacy_lookup_p95_us": legacy_latency.p95_us,
        "phase_2d_legacy_lookup_p99_us": legacy_latency.p99_us,
        "phase_2d_ranked_inspector_median_us": ranked_latency.median_us,
        "phase_2d_ranked_inspector_p95_us": ranked_latency.p95_us,
        "phase_2d_ranked_inspector_p99_us": ranked_latency.p99_us,
        "phase_2d_context_inspector_median_us": context_latency.median_us,
        "phase_2d_context_inspector_p95_us": context_latency.p95_us,
        "phase_2d_context_inspector_p99_us": context_latency.p99_us,
        "phase_2d_ranked_guardrail_us": ranked_gate_us,
        "phase_2d_context_guardrail_us": context_gate_us,
        "phase_2d_inspection_regression": "pass",
        "delete_and_rebuild_ms": rebuild_ms,
        "restored_lookup_pair_ms": restored_lookup_ms,
        "index_bytes_before_delete": first_index_bytes,
        "index_bytes_after_rebuild": db_bytes(&index_path),
        "raw_snapshot_hashes_preserved": true,
        "authority_source_identities_and_claim_evidence_preserved": true,
        "sqlite_fts5_and_fk_integrity": "pass"
    });
    let rendered = serde_json::to_string_pretty(&receipt).unwrap();
    println!("MP_PHASE_1E_RECEIPT {rendered}");
    if let Ok(output) = env::var("MP_QUAL_RECEIPT") {
        let output = PathBuf::from(output);
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(output, format!("{rendered}\n")).unwrap();
    }
}

#[test]
fn latency_gate_uses_p95_and_keeps_p99_report_only_below_200_rounds() {
    // 40 rounds: 37 fast samples (1_000us), 1 at p95 boundary (40_000us), 2 slow tail spikes (90_000us).
    let mut samples = vec![1_000u128; 37];
    samples.push(40_000);
    samples.extend([90_000, 95_000]);
    let summary = summarize_latency_us(samples);
    assert_eq!(summary.rounds, 40);
    assert_eq!(summary.median_us, 1_000);
    assert_eq!(summary.p95_us, 40_000);
    assert_eq!(summary.p99_us, 95_000);
    assert!(!summary.p99_gated);
    // p95 fits 50_000us even though report-only p99 is 95_000us.
    assert!(check_p95_gate(summary, 50_000).is_ok());

    // Tail regression in p95 fails even when median stays low.
    let mut regressed = vec![1_000u128; 35];
    regressed.extend([60_000; 5]);
    let regressed_summary = summarize_latency_us(regressed);
    assert_eq!(regressed_summary.median_us, 1_000);
    assert_eq!(regressed_summary.p95_us, 60_000);
    assert!(check_p95_gate(regressed_summary, 50_000).is_err());

    // At 200 rounds, p99 is eligible for gating and uses index 197 (198th of 200).
    let samples_200: Vec<u128> = (1..=200).collect();
    let summary_200 = summarize_latency_us(samples_200);
    assert_eq!(summary_200.median_us, 100);
    assert_eq!(summary_200.p95_us, 190);
    assert_eq!(summary_200.p99_us, 198);
    assert!(summary_200.p99_gated);
}

#[test]
#[should_panic(expected = "at least 40 measured rounds")]
fn latency_gate_rejects_fewer_than_40_rounds() {
    let _ = summarize_latency_us(vec![1_000u128; 39]);
}
