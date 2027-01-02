//! WP45: release-grade benchmark for `active_context_snapshot` and
//! `search_curated_context` with 500 curated notes across 20 active topics
//! (synthetic data only, zero schema changes).
use abadika_state::{
    AssertionSource, CnfRecord, CuratedNodeKind, CurationProfile, EvidenceSpan,
    NewCurationGeneration, NewTopic, NewTopicMembership, SourceDescriptor, SourceKey, SourceScope,
    StateStore, TopicMemberKind, TopicMemberRole,
};
use sha2::{Digest, Sha256};
use std::time::Instant;

fn synthetic_sha(text: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(text.as_bytes()))
}

#[test]
fn wp45_500_notes_20_topics_latency() {
    let dir = tempfile::tempdir().unwrap();
    let state = StateStore::open(dir.path().join("state.sqlite3")).unwrap();

    let topics_count = 20usize;
    let notes_per_topic = 25usize; // 20 * 25 = 500 notes
    for t in 0..topics_count {
        let tid = format!("topic:v1:bench-{t:02}");
        let slug = format!("bench-{t:02}");
        let name = format!("Synthetic Topic {t:02}");
        state
            .create_topic(&NewTopic {
                id: &tid,
                slug: &slug,
                name: &name,
                parent_topic_id: None,
                is_project: false,
                work_status: None,
                description: None,
            })
            .unwrap();

        let ext_key = format!("conv-bench-{t:02}");
        let sid = state
            .register_source(&SourceDescriptor {
                provider: "claude",
                source_namespace: "mind-place-claude-archive-v1",
                source_kind: "conversation",
                key: SourceKey::External(&ext_key),
            })
            .unwrap();
        let tm_id = format!("tm:v1:bench:{t:02}");
        state
            .add_topic_membership(&NewTopicMembership {
                id: &tm_id,
                topic_id: &tid,
                member_kind: TopicMemberKind::Source,
                member_id: &sid,
                role: TopicMemberRole::Member,
                asserted_by: AssertionSource::User,
                epistemic_origin: "explicit",
                evidence_source_ref: Some(&sid),
                evidence_locator: None,
                confidence: None,
            })
            .unwrap();

        let gen_id = format!("gen:v1:bench-{t:02}");
        state
            .create_staged_generation(&NewCurationGeneration {
                id: &gen_id,
                topic_id: &tid,
                run_id: &gen_id,
                profile: CurationProfile::Detailed,
                asserted_by: AssertionSource::Model,
                model_id: Some("synthetic-bench"),
                base_generation_id: None,
            })
            .unwrap();

        let mut records = Vec::with_capacity(notes_per_topic);
        for n in 0..notes_per_topic {
            let quote = if t == 10 && n == 12 {
                "cobalt lantern hydration target 78 percent"
            } else {
                "synthetic decision recorded during planning"
            };
            let title = if t == 10 && n == 12 {
                "Cobalt lantern hydration target".to_owned()
            } else {
                format!("Topic {t} decision note {n}")
            };
            records.push(CnfRecord::Upsert {
                key: format!("{slug}/decision/note-{n:02}"),
                kind: CuratedNodeKind::Decision,
                base_rev: 0,
                title,
                summary: format!("Summary for topic {t} note {n}: {quote}."),
                body: None,
                attrs: Default::default(),
                aliases: vec![],
                evidence: vec![EvidenceSpan {
                    src: sid.clone(),
                    msg: 0,
                    span: [0, quote.len() as i64],
                    sha: synthetic_sha(quote),
                    quote: Some(quote.to_owned()),
                }],
                confidence: Some(0.9),
            });
        }
        state
            .append_staged_ops(&gen_id, "shard-00", &records)
            .unwrap();
        state.publish_generation(&gen_id).unwrap();
    }

    let mut start_ms = Vec::with_capacity(25);
    let mut query_ms = Vec::with_capacity(25);
    for _ in 0..25 {
        let t0 = Instant::now();
        let snap = state
            .active_context_snapshot(SourceScope::All, 10, 6)
            .unwrap();
        start_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(snap.topics.len(), 10);
        assert_eq!(snap.current_notes.len(), 6);

        let t1 = Instant::now();
        let found = state
            .search_curated_context("cobalt lantern hydration", None, SourceScope::All, 3)
            .unwrap();
        query_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
        assert!(found.strong_match);
        assert_eq!(found.notes[0].canonical_key, "bench-10/decision/note-12");
    }
    start_ms.sort_by(f64::total_cmp);
    query_ms.sort_by(f64::total_cmp);
    let p95 = |v: &[f64]| {
        v[((v.len() as f64 * 0.95).ceil() as usize)
            .saturating_sub(1)
            .min(v.len() - 1)]
    };
    let s_p95 = p95(&start_ms);
    let q_p95 = p95(&query_ms);
    println!("WP45_BENCH_500_NOTES_20_TOPICS snapshot_p95_ms={s_p95:.2} search_p95_ms={q_p95:.2}");
    assert!(s_p95 <= 300.0, "snapshot p95 {s_p95:.2} ms > 300 ms");
    assert!(q_p95 <= 1000.0, "search p95 {q_p95:.2} ms > 1000 ms");
}
