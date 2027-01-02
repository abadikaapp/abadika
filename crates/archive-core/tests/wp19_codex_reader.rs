//! WP19 P8: invented fixtures and boundary tests for the pure Codex `.jsonl` reader.
//! Zero real session data, zero filesystem/database/network/clock operations.
use abadika_archive::agent_sessions::{
    codex::{canonical_session_stem, is_codex_session_file_name, parse_batch},
    AgentApp, LineParseError, RecordClass, SessionSourceContext, MAX_JSON_NESTING, MAX_LINE_BYTES,
};
use sha2::{Digest, Sha256};

fn sha(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

#[test]
fn recognizes_jsonl_and_zst_siblings_as_one_stem() {
    assert!(is_codex_session_file_name("rollout-2027-01-01-abc.jsonl"));
    assert!(is_codex_session_file_name(
        "rollout-2027-01-01-abc.jsonl.zst"
    ));
    assert!(!is_codex_session_file_name("notes.txt"));
    assert_eq!(
        canonical_session_stem("rollout-2027-01-01-abc.jsonl"),
        canonical_session_stem("rollout-2027-01-01-abc.jsonl.zst")
    );
    assert_eq!(
        canonical_session_stem("rollout-2027-01-01-abc.jsonl.zst"),
        Some("rollout-2027-01-01-abc")
    );
}

#[test]
fn classifies_codex_records_and_never_mislabels_owner() {
    let lines = [
        // 1. session_meta -> Technical (extracts session_id, cwd, git branch)
        r#"{"timestamp":"2027-01-01T10:00:00Z","type":"session_meta","payload":{"id":"codex-s1","cwd":"/work/demo","git":{"branch":"dev"},"instructions":"hidden system prompt"}}"#,
        // 2. turn_context -> Technical
        r#"{"timestamp":"2027-01-01T10:00:01Z","type":"turn_context","payload":{"cwd":"/work/demo","model":"codex-test"}}"#,
        // 3. response_item developer message -> System
        r#"{"timestamp":"2027-01-01T10:00:02Z","type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"system rules"}]}}"#,
        // 4. response_item user with injected environment_context -> System (never Owner)
        r#"{"timestamp":"2027-01-01T10:00:03Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>win32</environment_context> hello"}]}}"#,
        // 5. response_item plain user message -> Owner
        r#"{"timestamp":"2027-01-01T10:00:04Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Fix the parser bounds."}]}}"#,
        // 6. event_msg user_message duplicate -> Technical (never double-counted as Owner)
        r#"{"timestamp":"2027-01-01T10:00:04Z","type":"event_msg","payload":{"type":"user_message","message":"Fix the parser bounds."}}"#,
        // 7. response_item reasoning -> Technical
        r#"{"timestamp":"2027-01-01T10:00:05Z","type":"response_item","payload":{"type":"reasoning","summary":[]}}"#,
        // 8. response_item function_call -> Tool
        r#"{"timestamp":"2027-01-01T10:00:06Z","type":"response_item","payload":{"type":"function_call","call_id":"call_1","name":"shell","arguments":"{}"}}"#,
        // 9. response_item function_call_output -> Tool
        r#"{"timestamp":"2027-01-01T10:00:07Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_1","output":"ok"}}"#,
        // 10. response_item assistant message -> Assistant
        r#"{"timestamp":"2027-01-01T10:00:08Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Done."}]}}"#,
        // 11. compacted -> Summary
        r#"{"timestamp":"2027-01-01T10:00:09Z","type":"compacted","payload":{"summary":"Compacted recap."}}"#,
        // 12. event_msg context_compacted -> Summary
        r#"{"timestamp":"2027-01-01T10:00:10Z","type":"event_msg","payload":{"type":"context_compacted"}}"#,
        // 13. Unknown response_item subtype -> Unknown (counted)
        r#"{"timestamp":"2027-01-01T10:00:11Z","type":"response_item","payload":{"type":"future_item_v9"}}"#,
        // 14. Unknown top-level type -> Unknown (counted)
        r#"{"timestamp":"2027-01-01T10:00:12Z","type":"future_event_v9","payload":{}}"#,
    ];
    let mut input = lines.join("\n").into_bytes();
    input.push(b'\n');

    let batch = parse_batch(&input, 1, SessionSourceContext::default());
    assert_eq!(batch.app, AgentApp::Codex);
    assert_eq!(batch.consumed_bytes, input.len());
    assert!(!batch.has_incomplete_tail);
    assert_eq!(batch.records.len(), lines.len());

    // Exact byte-for-byte preservation + SHA-256 on every line.
    for (i, rec) in batch.records.iter().enumerate() {
        assert_eq!(&input[rec.raw_start..rec.raw_end], lines[i].as_bytes());
        assert_eq!(rec.raw_sha256, sha(lines[i].as_bytes()));
    }

    let classes: Vec<RecordClass> = batch.records.iter().map(|r| r.class).collect();
    assert_eq!(
        classes,
        vec![
            RecordClass::Technical,
            RecordClass::Technical,
            RecordClass::System,
            RecordClass::System,
            RecordClass::Owner,
            RecordClass::Technical,
            RecordClass::Technical,
            RecordClass::Tool,
            RecordClass::Tool,
            RecordClass::Assistant,
            RecordClass::Summary,
            RecordClass::Summary,
            RecordClass::Unknown,
            RecordClass::Unknown,
        ]
    );

    assert_eq!(batch.records[0].session_id.as_deref(), Some("codex-s1"));
    assert_eq!(batch.records[0].cwd.as_deref(), Some("/work/demo"));
    assert_eq!(batch.records[0].git_branch.as_deref(), Some("dev"));
    assert_eq!(
        batch.records[4].text.as_deref(),
        Some("Fix the parser bounds.")
    );
    assert_eq!(batch.records[7].tool_uses[0].name, "shell");
    assert_eq!(batch.records[7].tool_uses[0].id.as_deref(), Some("call_1"));
    assert_eq!(batch.records[8].tool_result_ids, vec!["call_1".to_owned()]);
    assert!(batch.records[8].has_tool_result);
    assert_eq!(
        batch
            .counts
            .unknown_types
            .get("response_item:future_item_v9"),
        Some(&1)
    );
    assert_eq!(batch.counts.unknown_types.get("future_event_v9"), Some(&1));

    // Inside subagent context, zero records are classified Owner.
    let sub = parse_batch(&input, 1, SessionSourceContext { is_subagent: true });
    assert_eq!(sub.records.iter().filter(|r| r.class.is_owner()).count(), 0);
}

#[test]
fn handles_malformed_incomplete_utf8_oversized_and_deep_nesting_without_crash() {
    let mut buf = Vec::new();
    buf.extend_from_slice(b"{not valid json\n");
    buf.extend_from_slice(b"42\n");
    buf.extend_from_slice(&[0xff, 0xfe, b'\n']);
    let depth = MAX_JSON_NESTING + 32;
    buf.extend(std::iter::repeat_n(b'[', depth));
    buf.extend(std::iter::repeat_n(b']', depth));
    buf.push(b'\n');
    buf.extend_from_slice(
        br#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"ok"}]}}"#,
    );
    buf.push(b'\n');
    let tail =
        br#"{"type":"response_item","payload":{"type":"message","role":"user","content":"half"#;
    let expected_consumed = buf.len();
    buf.extend_from_slice(tail);

    let batch = parse_batch(&buf, 1, SessionSourceContext::default());
    assert_eq!(batch.consumed_bytes, expected_consumed);
    assert!(batch.has_incomplete_tail);
    assert_eq!(batch.records.len(), 5);
    assert_eq!(batch.records[0].error, Some(LineParseError::InvalidJson));
    assert_eq!(batch.records[1].error, Some(LineParseError::InvalidJson));
    assert_eq!(batch.records[2].error, Some(LineParseError::InvalidUtf8));
    assert_eq!(batch.records[3].error, Some(LineParseError::DeepNesting));
    assert_eq!(batch.records[4].class, RecordClass::Owner);
    assert_eq!(batch.counts.invalid_json, 2);
    assert_eq!(batch.counts.invalid_utf8, 1);
    assert_eq!(batch.counts.deep_nesting, 1);

    buf.extend_from_slice(br#" done"}}"#);
    buf.push(b'\n');
    let next = parse_batch(
        &buf[batch.consumed_bytes..],
        6,
        SessionSourceContext::default(),
    );
    assert!(!next.has_incomplete_tail);
    assert_eq!(next.records.len(), 1);
    assert_eq!(next.records[0].class, RecordClass::Owner);
    assert_eq!(next.records[0].text.as_deref(), Some("half done"));

    let mut huge = vec![b'z'; 20 * 1024 * 1024];
    assert!(huge.len() > MAX_LINE_BYTES);
    huge.push(b'\n');
    let huge_batch = parse_batch(&huge, 1, SessionSourceContext::default());
    assert_eq!(huge_batch.records.len(), 1);
    assert_eq!(
        huge_batch.records[0].error,
        Some(LineParseError::OversizedLine)
    );
    assert_eq!(huge_batch.counts.oversized, 1);
}

#[test]
fn rejects_unlisted_program_tags_attributes_interrupt_and_agents_md_prefix() {
    let program_texts = [
        "<bash-stdout>ok</bash-stdout>",
        "<bash-input>ls</bash-input>",
        "<local-command-stderr>boom</local-command-stderr>",
        "<command-message>help</command-message>",
        "<ci-monitor-event>green</ci-monitor-event>",
        r#"<teammate-message id="a">hi</teammate-message>"#,
        r#"<system-reminder kind="x">note</system-reminder>"#,
        "[Request interrupted by user for tool use]",
        r#"mixed with <system-reminder kind="x">note</system-reminder> text"#,
        r#"prefix <environment_context kind="win32">ctx</environment_context>"#,
        "# AGENTS.md instructions for repo\nFollow the rules.",
        "  # AGENTS.md instructions\nTrimmed prefix.",
        "  <future-wrapper>generated</future-wrapper>",
        "<div>html starting message fails safe</div>",
    ];
    let mut input = Vec::new();
    for (i, text) in program_texts.iter().enumerate() {
        let line = serde_json::json!({
            "timestamp": "2027-01-01T10:00:00Z",
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{"type": "input_text", "text": text}],
                "id": format!("c{i}")
            }
        });
        input.extend_from_slice(serde_json::to_string(&line).unwrap().as_bytes());
        input.push(b'\n');
    }
    let batch = parse_batch(&input, 1, SessionSourceContext::default());
    for (i, text) in program_texts.iter().enumerate() {
        assert!(
            !batch.records[i].class.is_owner(),
            "program text must not be owner: {text:?}, got {:?}",
            batch.records[i].class
        );
        assert_eq!(batch.records[i].class, RecordClass::System);
    }
}

#[test]
fn zst_decoder_handles_bomb_window_cutoff_garbage_multiframe_and_matches_jsonl() {
    use abadika_archive::agent_sessions::codex::{
        decode_zst_bounded, parse_zst_batch, ZstDecodeError, MAX_ZST_WINDOW_BYTES,
    };
    use ruzstd::encoding::{compress_to_vec, CompressionLevel};

    // 1. Same session as .jsonl and .zst yields equal records & counts.
    let session = concat!(
        r#"{"timestamp":"2027-01-01T10:00:00Z","type":"session_meta","payload":{"id":"z1","cwd":"/work/demo"}}"#,
        "\n",
        r#"{"timestamp":"2027-01-01T10:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Check zstd parity."}]}}"#,
        "\n",
        r#"{"timestamp":"2027-01-01T10:00:02Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Looks equal."}]}}"#,
        "\n",
    );
    let compressed = compress_to_vec(session.as_bytes(), CompressionLevel::Fastest);
    let plain_batch = parse_batch(session.as_bytes(), 1, SessionSourceContext::default());
    let zst_batch = parse_zst_batch(&compressed, 1, SessionSourceContext::default()).unwrap();
    assert_eq!(zst_batch, plain_batch);

    // 2. Decompression bomb: 4 MiB of zeros compresses tiny, stops at tight cap while streaming.
    let zeros = vec![0u8; 4 * 1024 * 1024];
    let bomb = compress_to_vec(zeros.as_slice(), CompressionLevel::Fastest);
    assert!(
        bomb.len() < 16 * 1024,
        "expected tiny bomb, got {}",
        bomb.len()
    );
    assert_eq!(
        decode_zst_bounded(&bomb, 64 * 1024, MAX_ZST_WINDOW_BYTES),
        Err(ZstDecodeError::LimitExceeded)
    );

    // 3. Window size cap rejects frame before allocation.
    assert_eq!(
        decode_zst_bounded(&bomb, 16 * 1024 * 1024, 1024),
        Err(ZstDecodeError::WindowTooLarge)
    );

    // 4. Cut-off file returns InvalidData.
    let truncated = &compressed[..compressed.len() / 2];
    assert!(matches!(
        decode_zst_bounded(truncated, 1024 * 1024, MAX_ZST_WINDOW_BYTES),
        Err(ZstDecodeError::InvalidData(_))
    ));

    // 5. Garbage after a valid frame returns InvalidData.
    let mut with_garbage = compressed.clone();
    with_garbage.extend_from_slice(b"trailing garbage bytes");
    assert!(matches!(
        decode_zst_bounded(&with_garbage, 1024 * 1024, MAX_ZST_WINDOW_BYTES),
        Err(ZstDecodeError::InvalidData(_))
    ));

    // 6. Several concatenated zstd frames decode cleanly in order.
    let part1 = r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"frame one"}]}}"#.to_owned() + "\n";
    let part2 = r#"{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"frame two"}]}}"#.to_owned() + "\n";
    let mut multi = compress_to_vec(part1.as_bytes(), CompressionLevel::Fastest);
    multi.extend_from_slice(&compress_to_vec(
        part2.as_bytes(),
        CompressionLevel::Fastest,
    ));
    let multi_batch = parse_zst_batch(&multi, 1, SessionSourceContext::default()).unwrap();
    assert_eq!(multi_batch.records.len(), 2);
    assert_eq!(multi_batch.records[0].class, RecordClass::Owner);
    assert_eq!(multi_batch.records[0].text.as_deref(), Some("frame one"));
    assert_eq!(multi_batch.records[1].class, RecordClass::Assistant);
    assert_eq!(multi_batch.records[1].text.as_deref(), Some("frame two"));

    // 7. Empty input rejected.
    assert!(matches!(
        decode_zst_bounded(&[], 1024, MAX_ZST_WINDOW_BYTES),
        Err(ZstDecodeError::InvalidData(_))
    ));
}
