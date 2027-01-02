//! MP-WP43 owner command for the living Constellation map.
//!
//! Desktop only, never exposed over MCP. One read returns every visible chat as
//! compact columns (id, title, app, date, date source, private flag, and from
//! the curated notes its topic and state), the topics and the lines between
//! points: no message text, no note text, no source ids. It is refused while locked, forgotten chats are excluded
//! by the query, and the answer is dropped if Lock happened while it was read.
use crate::{gated_blocking, legacy_archive, vaulted_blocking, AppState};
use abadika_archive::{parse_rfc3339, ConversationSummary};
use abadika_index::vault_archive::{LivingCard, LivingMap, LIVING_MAP_MAX_CHATS};
use tauri::State;

#[tauri::command]
pub(super) async fn read_living_map(state: State<'_, AppState>) -> Result<LivingMap, String> {
    if let Some(map) = vaulted_blocking(&state, |vault| vault.living_map()).await? {
        return Ok(map);
    }
    // The plaintext archive of an unmigrated install has no private list, and
    // `legacy_archive` refuses it while anything is forgotten.
    let store = legacy_archive(&state)?;
    let chats = gated_blocking(&state, move || store.list("")).await?;
    Ok(legacy_map(chats))
}

/// The notes behind one chat's card. Refused while locked, and for a forgotten
/// chat. An unmigrated install has no curated notes.
#[tauri::command]
pub(super) async fn read_living_card(
    state: State<'_, AppState>,
    id: String,
) -> Result<LivingCard, String> {
    Ok(
        vaulted_blocking(&state, move |vault| vault.living_chat_card(&id))
            .await?
            .unwrap_or_default(),
    )
}

/// The card of one topic, named by the key `read_living_map` gave.
#[tauri::command]
pub(super) async fn read_living_topic(
    state: State<'_, AppState>,
    topic: String,
) -> Result<LivingCard, String> {
    Ok(
        vaulted_blocking(&state, move |vault| vault.living_topic_card(&topic))
            .await?
            .unwrap_or_default(),
    )
}

fn legacy_map(chats: Vec<ConversationSummary>) -> LivingMap {
    let millis = |time: &str| {
        parse_rfc3339(time).map(|value| (value.unix_timestamp_nanos() / 1_000_000) as i64)
    };
    let total = chats.len();
    let mut dated: Vec<(i64, u8, ConversationSummary)> = chats
        .into_iter()
        .map(|chat| {
            let source = match chat.date_source.as_deref() {
                Some("provider-updated") => 1,
                Some("message-authored") => 2,
                Some("provider-created") => 3,
                _ => 0,
            };
            match chat.conversation_date.as_deref().and_then(millis) {
                Some(date) if source != 0 => (date, source, chat),
                _ => (millis(&chat.captured_at).unwrap_or(0), 0, chat),
            }
        })
        .collect();
    dated.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.id.cmp(&b.2.id)));
    dated.truncate(LIVING_MAP_MAX_CHATS);
    let mut map = LivingMap {
        total,
        ..LivingMap::default()
    };
    for (date, source, chat) in dated {
        let app = match map.apps.iter().position(|name| *name == chat.provider) {
            Some(index) => index,
            None => {
                map.apps.push(chat.provider.clone());
                map.apps.len() - 1
            }
        };
        map.ids.push(chat.id);
        map.titles.push(chat.title.chars().take(200).collect());
        map.app.push(app as u16);
        map.date_ms.push(date);
        map.date_source.push(source);
        map.private.push(0);
        // A plaintext archive holds no curated notes.
        map.topic.push(-1);
        map.state.push(0);
    }
    map
}
