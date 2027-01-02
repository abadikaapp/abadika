//! WP19 P9: invented fixtures and boundary tests for the pure Antigravity reader.
//! Zero real session data, zero filesystem/database/network/clock operations.
use abadika_archive::agent_sessions::{
    antigravity::{is_supported_transcript_file_name, parse_batch},
    AgentApp, LineParseError, RecordClass, SessionSourceContext, MAX_JSON_NESTING, MAX_LINE_BYTES,
};
use sha2::{Digest, Sha256};

fn sha(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

#[test]
fn accepts_only_transcript_full_jsonl_file_name() {
    assert!(is_supported_transcript_file_name("transcript_full.jsonl"));
    assert!(!is_supported_transcript_file_name("transcript.jsonl"));
    assert!(!is_supported_transcript_file_name("conversations.sqlite3"));
    assert!(!is_supported_transcript_file_name("state.db"));
}

#[test]
fn classifies_every_antigravity_step_and_never_mislabels_owner() {
    let lines = [
        // 1. Plain owner step -> Owner
        r#"{"step_index":0,"source":"USER","type":"USER_INPUT","status":"DONE","created_at":"2027-01-01T10:00:00Z","content":"Explain the backup format."}"#,
        // 2. Model planner response with thinking + tool_calls -> Assistant (thinking omitted)
        r#"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2027-01-01T10:00:02Z","model":"gemini-test","content":"Checking the docs.","thinking":"internal scratch","tool_calls":[{"id":"tc1","name":"read_file","args":{"Path":"backup.md"}}]}"#,
        // 3. Model planner response with only tool_calls -> Tool
        r#"{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command","args":{"CommandLine":"cargo test"}}]}"#,
        // 4. Model planner response with only thinking -> Technical
        r#"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","thinking":"still thinking"}"#,
        // 5. Tool result -> Tool
        r#"{"step_index":4,"source":"TOOL","type":"TOOL_RESULT","status":"DONE","tool_call_id":"tc1","content":"ok"}"#,
        // 6. System message -> System
        r#"{"step_index":5,"source":"SYSTEM","type":"SYSTEM_MESSAGE","content":"session initialized"}"#,
        // 7. Checkpoint summary -> Summary
        r#"{"step_index":6,"source":"SYSTEM","type":"CHECKPOINT","content":"Compacted earlier steps."}"#,
        // 8. Subagent brief -> AgentBrief
        r#"{"step_index":7,"source":"SUBAGENT","type":"SUBAGENT_MESSAGE","agent_id":"worker-1","content":"Finish docs."}"#,
        // 9. USER_INPUT with injected context summary -> Summary (never Owner)
        r#"{"step_index":8,"source":"USER","type":"USER_INPUT","content":"<CONTEXT_SUMMARY>old summary</CONTEXT_SUMMARY>"}"#,
        // 10. USER_INPUT with injected system reminder mixed with text -> System (never Owner)
        r#"{"step_index":9,"source":"USER","type":"USER_INPUT","content":"hi <system-reminder>internal</system-reminder>"}"#,
        // 11. USER_INPUT with is_meta: true -> System (never Owner)
        r#"{"step_index":10,"source":"USER","type":"USER_INPUT","is_meta":true,"content":"meta prompt"}"#,
        // 12. USER_INPUT with tool_call_id -> Tool (never Owner)
        r#"{"step_index":11,"source":"USER","type":"USER_INPUT","tool_call_id":"tc2","content":"tool output"}"#,
        // 13. USER_INPUT with agent_id -> AgentBrief (never Owner)
        r#"{"step_index":12,"source":"USER","type":"USER_INPUT","agent_id":"helper-2","content":"brief text"}"#,
        // 14. Unknown future step type (kept, counted, never Owner, never crashes)
        r#"{"step_index":13,"source":"MODEL","type":"FUTURE_STEP_V9","content":"new payload"}"#,
    ];
    let mut input = lines.join("\n").into_bytes();
    input.push(b'\n');

    let batch = parse_batch(&input, 1, SessionSourceContext::default());
    assert_eq!(batch.app, AgentApp::Antigravity);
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
            RecordClass::Owner,
            RecordClass::Assistant,
            RecordClass::Tool,
            RecordClass::Technical,
            RecordClass::Tool,
            RecordClass::System,
            RecordClass::Summary,
            RecordClass::AgentBrief,
            RecordClass::Summary,
            RecordClass::System,
            RecordClass::System,
            RecordClass::Tool,
            RecordClass::AgentBrief,
            RecordClass::Unknown,
        ]
    );

    assert_eq!(batch.records[0].uuid.as_deref(), Some("step:0"));
    assert_eq!(
        batch.records[0].timestamp.as_deref(),
        Some("2027-01-01T10:00:00Z")
    );
    // Thinking never enters visible assistant text.
    assert_eq!(batch.records[1].text.as_deref(), Some("Checking the docs."));
    assert_eq!(batch.records[1].model.as_deref(), Some("gemini-test"));
    assert_eq!(batch.records[1].tool_uses.len(), 1);
    assert_eq!(batch.records[1].tool_uses[0].id.as_deref(), Some("tc1"));
    assert_eq!(batch.records[1].tool_uses[0].name, "read_file");
    assert_eq!(batch.records[4].tool_result_ids, vec!["tc1".to_owned()]);
    assert_eq!(batch.counts.unknown_types.get("FUTURE_STEP_V9"), Some(&1));

    // Inside subagent context, zero records are classified Owner.
    let sub = parse_batch(&input, 1, SessionSourceContext { is_subagent: true });
    assert_eq!(
        sub.records.iter().filter(|r| r.class.is_owner()).count(),
        0,
        "subagent steps must never be classified owner"
    );
}

#[test]
fn handles_malformed_incomplete_utf8_oversized_and_deep_nesting_without_crash() {
    let mut buf = Vec::new();
    buf.extend_from_slice(b"{not valid json\n");
    buf.extend_from_slice(b"\"just a string\"\n");
    buf.extend_from_slice(&[0xff, 0xfe, b'\n']);
    let depth = MAX_JSON_NESTING + 32;
    buf.extend(std::iter::repeat_n(b'{', depth));
    buf.extend(std::iter::repeat_n(b'}', depth));
    buf.push(b'\n');
    buf.extend_from_slice(
        br#"{"step_index":0,"source":"USER","type":"USER_INPUT","content":"ok"}"#,
    );
    buf.push(b'\n');
    let tail = br#"{"step_index":1,"source":"USER","type":"USER_INPUT","content":"half"#;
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

    buf.extend_from_slice(br#" done"}"#);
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

    let mut huge = vec![b'x'; 20 * 1024 * 1024];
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
fn rejects_unlisted_program_tags_attributes_and_interrupt_markers_as_owner() {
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
        "  <future-wrapper>generated</future-wrapper>",
        "<div>html starting message fails safe</div>",
        r#"<USER_REQUEST>only open tag without closing"#,
    ];
    let mut input = Vec::new();
    for (i, text) in program_texts.iter().enumerate() {
        let line = serde_json::json!({
            "step_index": i,
            "source": "USER",
            "type": "USER_INPUT",
            "content": text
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
fn handles_user_explicit_unknown_source_and_user_request_wrapper() {
    let lines = [
        // 1. USER_EXPLICIT -> Owner
        r#"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"Ship the backup check."}"#,
        // 2. Unknown source on USER_INPUT -> Unknown and counted (never silently technical or owner)
        r#"{"step_index":1,"source":"USER_MYSTERY_V9","type":"USER_INPUT","content":"Mystery input."}"#,
        // 3. <USER_REQUEST>...</USER_REQUEST> wrapper extracts inner owner text, excludes outside
        r#"{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"<USER_REQUEST>\nRead the docs and fix bug 42.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored time</ADDITIONAL_METADATA>"}"#,
        // 4. <USER_REQUEST> wrapping a program tag still fails safe to System (not Owner)
        r#"{"step_index":3,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"<USER_REQUEST><system-reminder kind=\"x\">internal</system-reminder></USER_REQUEST>"}"#,
        // 5. <USER_REQUEST> with empty inner text -> Technical (not Owner)
        r#"{"step_index":4,"source":"USER","type":"USER_INPUT","content":"<USER_REQUEST>   </USER_REQUEST>"}"#,
    ];
    let mut input = lines.join("\n").into_bytes();
    input.push(b'\n');

    let batch = parse_batch(&input, 1, SessionSourceContext::default());
    assert_eq!(batch.records[0].class, RecordClass::Owner);
    assert_eq!(
        batch.records[0].text.as_deref(),
        Some("Ship the backup check.")
    );
    assert_eq!(batch.records[1].class, RecordClass::Unknown);
    assert_eq!(
        batch.counts.unknown_types.get("USER_INPUT:USER_MYSTERY_V9"),
        Some(&1)
    );
    assert_eq!(batch.records[2].class, RecordClass::Owner);
    assert_eq!(
        batch.records[2].text.as_deref(),
        Some("Read the docs and fix bug 42.")
    );
    assert_eq!(batch.records[3].class, RecordClass::System);
    assert_eq!(batch.records[4].class, RecordClass::Technical);
}
