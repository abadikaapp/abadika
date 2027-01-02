//! WP19 P2: invented fixtures and boundary tests for the pure Claude Code reader.
//! Zero real session data, zero filesystem/database/network/clock operations.
use abadika_archive::agent_sessions::{
    claude_code::parse_batch, AgentApp, LineParseError, RecordClass, SessionSourceContext,
    MAX_JSON_NESTING, MAX_LINE_BYTES,
};
use sha2::{Digest, Sha256};

fn sha(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

#[test]
fn classifies_every_claude_code_record_and_never_mislabels_owner() {
    let lines = [
        // 1. Plain string owner prompt -> Owner
        r#"{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"s1","timestamp":"2027-01-01T10:00:00Z","cwd":"/work/demo","gitBranch":"main","message":{"role":"user","content":"Keep this design simple."}}"#,
        // 2. Array text owner prompt -> Owner
        r#"{"type":"user","uuid":"u2","parentUuid":"u1","sessionId":"s1","message":{"role":"user","content":[{"type":"text","text":"Use SQLite."}]}}"#,
        // 3. tool_result in user line -> Tool (never Owner)
        r#"{"type":"user","uuid":"u3","parentUuid":"u2","sessionId":"s1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"ok","is_error":false}]}}"#,
        // 4. toolUseResult field -> Tool (never Owner)
        r#"{"type":"user","uuid":"u4","sessionId":"s1","toolUseResult":{"ok":true},"message":{"role":"user","content":"result text"}}"#,
        // 5. isMeta: true -> System (never Owner)
        r#"{"type":"user","uuid":"u5","sessionId":"s1","isMeta":true,"message":{"role":"user","content":"meta instruction"}}"#,
        // 6. isSidechain: true -> AgentBrief (never Owner)
        r#"{"type":"user","uuid":"u6","sessionId":"s1","isSidechain":true,"message":{"role":"user","content":"sidechain brief"}}"#,
        // 7. isCompactSummary: true -> Summary (never Owner)
        r#"{"type":"user","uuid":"u7","sessionId":"s1","isCompactSummary":true,"message":{"role":"user","content":"Summary of earlier turns."}}"#,
        // 8. agentId present -> AgentBrief (never Owner)
        r#"{"type":"user","uuid":"u8","sessionId":"s1","agentId":"helper-1","message":{"role":"user","content":"subtask prompt"}}"#,
        // 9-12. Program wrapper tags (including mixed with user text) -> System (never Owner)
        r#"{"type":"user","uuid":"u9","sessionId":"s1","message":{"role":"user","content":"hello <system-reminder>internal note</system-reminder>"}}"#,
        r#"{"type":"user","uuid":"u10","sessionId":"s1","message":{"role":"user","content":"<command-name>/help</command-name>"}}"#,
        r#"{"type":"user","uuid":"u11","sessionId":"s1","message":{"role":"user","content":"<local-command-stdout>done</local-command-stdout>"}}"#,
        r#"{"type":"user","uuid":"u12","sessionId":"s1","message":{"role":"user","content":"<task-notification>finished</task-notification>"}}"#,
        // 13. Assistant spread across 2 lines sharing message.id, with thinking + tool_use
        r#"{"type":"assistant","uuid":"a1","sessionId":"s1","message":{"id":"msg_9","model":"claude-test","content":[{"type":"thinking","thinking":"hidden"},{"type":"text","text":"Working on it."}]}}"#,
        r#"{"type":"assistant","uuid":"a2","sessionId":"s1","message":{"id":"msg_9","model":"claude-test","content":[{"type":"tool_use","id":"tu1","name":"read_file","input":{"path":"a.txt"}}]}}"#,
        // 14. System record
        r#"{"type":"system","subtype":"info","content":"session started"}"#,
        // 15. Summary record lacking uuid and sessionId
        r#"{"type":"summary","summary":"Short recap.","leafUuid":"a2"}"#,
        // 16. Known technical record
        r#"{"type":"file-history-snapshot","snapshot":{}}"#,
        // 17. Unknown future record type (kept, counted, never crashed)
        r#"{"type":"brand-new-event-v9","payload":{"x":1}}"#,
    ];
    let mut input = lines.join("\n").into_bytes();
    input.push(b'\n');

    let batch = parse_batch(&input, 1, SessionSourceContext::default());
    assert_eq!(batch.app, AgentApp::ClaudeCode);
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
            RecordClass::Owner,
            RecordClass::Tool,
            RecordClass::Tool,
            RecordClass::System,
            RecordClass::AgentBrief,
            RecordClass::Summary,
            RecordClass::AgentBrief,
            RecordClass::System,
            RecordClass::System,
            RecordClass::System,
            RecordClass::System,
            RecordClass::Assistant,
            RecordClass::Tool,
            RecordClass::System,
            RecordClass::Summary,
            RecordClass::Technical,
            RecordClass::Unknown,
        ]
    );

    // Thinking text never enters visible assistant text.
    assert_eq!(batch.records[12].text.as_deref(), Some("Working on it."));
    assert_eq!(batch.records[12].message_id.as_deref(), Some("msg_9"));
    assert_eq!(batch.records[13].message_id.as_deref(), Some("msg_9"));
    assert_eq!(batch.records[13].tool_uses.len(), 1);
    assert_eq!(batch.records[13].tool_uses[0].name, "read_file");
    assert_eq!(batch.records[13].tool_uses[0].id.as_deref(), Some("tu1"));
    assert_eq!(batch.records[2].tool_result_ids, vec!["tu1".to_owned()]);
    assert_eq!(batch.records[15].uuid, None);
    assert_eq!(batch.records[15].session_id, None);
    assert_eq!(
        batch.counts.unknown_types.get("brand-new-event-v9"),
        Some(&1)
    );

    // Inside subagents/, even a plain user line is NEVER Owner.
    let sub = parse_batch(&input, 1, SessionSourceContext { is_subagent: true });
    assert_eq!(
        sub.records.iter().filter(|r| r.class.is_owner()).count(),
        0,
        "nothing under subagents/ may be classified owner"
    );
}

#[test]
fn handles_malformed_incomplete_utf8_oversized_and_deep_nesting_without_crash() {
    let mut buf = Vec::new();
    // 1. Broken JSON
    buf.extend_from_slice(b"{not valid json\n");
    // 2. Non-object JSON
    buf.extend_from_slice(b"[1,2,3]\n");
    // 3. Invalid UTF-8
    buf.extend_from_slice(&[0xff, 0xfe, b'\n']);
    // 4. Deep nesting (> MAX_JSON_NESTING)
    let depth = MAX_JSON_NESTING + 40;
    buf.extend(std::iter::repeat_n(b'[', depth));
    buf.extend(std::iter::repeat_n(b']', depth));
    buf.push(b'\n');
    // 5. Valid owner line after all malformed ones
    buf.extend_from_slice(br#"{"type":"user","message":{"role":"user","content":"still works"}}"#);
    buf.push(b'\n');
    // 6. Half-written trailing line (no newline)
    let tail = br#"{"type":"user","message":{"role":"user","content":"half"#;
    let expected_consumed = buf.len();
    buf.extend_from_slice(tail);

    let batch = parse_batch(&buf, 10, SessionSourceContext::default());
    assert_eq!(batch.consumed_bytes, expected_consumed);
    assert!(batch.has_incomplete_tail);
    assert_eq!(batch.records.len(), 5);
    assert_eq!(batch.records[0].error, Some(LineParseError::InvalidJson));
    assert_eq!(batch.records[1].error, Some(LineParseError::InvalidJson));
    assert_eq!(batch.records[2].error, Some(LineParseError::InvalidUtf8));
    assert_eq!(batch.records[3].error, Some(LineParseError::DeepNesting));
    assert_eq!(batch.records[4].class, RecordClass::Owner);
    assert_eq!(batch.records[4].line_number, 14);
    assert_eq!(batch.counts.invalid_json, 2);
    assert_eq!(batch.counts.invalid_utf8, 1);
    assert_eq!(batch.counts.deep_nesting, 1);

    // Resume from consumed_bytes once the trailing line completes.
    buf.extend_from_slice(br#" written"}}"#);
    buf.push(b'\n');
    let next = parse_batch(
        &buf[batch.consumed_bytes..],
        15,
        SessionSourceContext::default(),
    );
    assert!(!next.has_incomplete_tail);
    assert_eq!(next.records.len(), 1);
    assert_eq!(next.records[0].class, RecordClass::Owner);
    assert_eq!(next.records[0].text.as_deref(), Some("half written"));

    // 20 MB single line (> MAX_LINE_BYTES) is counted as OversizedLine, never JSON-parsed.
    let mut huge = vec![b'a'; 20 * 1024 * 1024];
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
    ];
    let mut input = Vec::new();
    for (i, text) in program_texts.iter().enumerate() {
        let line = serde_json::json!({
            "type": "user",
            "uuid": format!("p{i}"),
            "sessionId": "s-prog",
            "message": { "role": "user", "content": text }
        });
        input.extend_from_slice(serde_json::to_string(&line).unwrap().as_bytes());
        input.push(b'\n');
    }
    // Ordinary owner text containing `< 5` or inline mention without starting tag stays Owner.
    let ok_lines = ["Is x < 5 true?", "Let's keep the parser strict."];
    for (i, text) in ok_lines.iter().enumerate() {
        let line = serde_json::json!({
            "type": "user",
            "uuid": format!("ok{i}"),
            "sessionId": "s-prog",
            "message": { "role": "user", "content": text }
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
    for j in 0..ok_lines.len() {
        let idx = program_texts.len() + j;
        assert_eq!(batch.records[idx].class, RecordClass::Owner);
    }
}
