//! WP45: 9,000-chat latency measurement for `recent_conversations_scoped` and
//! `retrieve_scoped` (synthetic data only).
use abadika_index::{IndexStore, QueryTerm, RetrievalFilters, RetrievalRequest};
use abadika_state::SourceScope;
use std::time::Instant;

#[test]
fn wp45_recent_and_query_9000_chats_latency() {
    let dir = tempfile::tempdir().unwrap();
    let index_path = dir.path().join("index.sqlite3");
    let index = IndexStore::open(&index_path).unwrap();

    {
        let conn = rusqlite::Connection::open(&index_path).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..9_000usize {
            let sid = format!("src:v1:{i:064x}");
            let aid = format!("arch:v1:{i:064x}");
            let snap = format!("snap:v1:{i:064x}");
            let provider = match i % 3 {
                0 => "chatgpt",
                1 => "claude",
                _ => "gemini",
            };
            let day = (i % 28) + 1;
            let month = ((i / 28) % 12) + 1;
            let captured_at = format!("2026-{month:02}-{day:02}T{:02}:{:02}:00Z", i % 24, i % 60);
            let title = format!("Synthetic topic discussion {i}");
            tx.execute(
                "INSERT INTO revisions(source_id, archive_id, snapshot_id, provider, conversation_id, title, source_url, captured_at, completeness, is_current, seen_generation)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'partial', 1, 1)",
                rusqlite::params![
                    sid,
                    aid,
                    snap,
                    provider,
                    format!("conv-{i}"),
                    title,
                    format!("https://chatgpt.com/c/conv-{i}"),
                    captured_at,
                ],
            )
            .unwrap();
            let body = if i == 4500 {
                "Special needle cobalt lantern calibration at 72 percent hydration."
            } else {
                "Routine planning notes and owner preference update for the project."
            };
            tx.execute(
                "INSERT INTO chunks(source_id, snapshot_id, message_id, part, kind, role, model, body)
                 VALUES(?1, ?2, 'm0', 0, 'message', 'user', NULL, ?3)",
                rusqlite::params![sid, snap, body],
            )
            .unwrap();
        }
        tx.commit().unwrap();
    }

    let mut recent_ms = Vec::with_capacity(25);
    let mut query_ms = Vec::with_capacity(25);
    for _ in 0..25 {
        let t0 = Instant::now();
        let res = index
            .recent_conversations_scoped(20, &mut |_: &str| Ok(true), SourceScope::All)
            .unwrap();
        recent_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(res.chats.len(), 20);
        assert!(res.has_more);

        let t1 = Instant::now();
        let hits = index
            .retrieve_scoped(
                &RetrievalRequest {
                    queries: vec![
                        QueryTerm::Text("cobalt lantern".into()),
                        QueryTerm::Text("calibration".into()),
                    ],
                    filters: RetrievalFilters::default(),
                    limit: 6,
                },
                &mut |_: &str| Ok(true),
                SourceScope::All,
            )
            .unwrap();
        query_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
        assert!(!hits.hits.is_empty());
    }

    recent_ms.sort_by(f64::total_cmp);
    query_ms.sort_by(f64::total_cmp);
    let p95 = |v: &[f64]| {
        v[((v.len() as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(v.len() - 1)]
    };
    let r_p95 = p95(&recent_ms);
    let q_p95 = p95(&query_ms);
    println!("WP45_BENCH_9000_INDEX recent_20_p95_ms={r_p95:.2} retrieve_p95_ms={q_p95:.2}");
    assert!(
        r_p95 <= 300.0,
        "recent_conversations_scoped p95 {r_p95:.2} ms > 300 ms"
    );
    assert!(
        q_p95 <= 1000.0,
        "retrieve_scoped p95 {q_p95:.2} ms > 1000 ms"
    );
}
