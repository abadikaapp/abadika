//! Keep running in the system tray (owner decision, 2026-12-30). Closing the
//! window hides it and the process keeps running, unlocked if it was unlocked,
//! so browser saving and AI access keep working; every automatic lock still
//! applies. Quit, in the tray menu, is the normal way out. Without a tray icon
//! a close quits, so the app can never become unreachable.
use super::{
    auto_lock::AUTO_LOCKED_EVENT, bring_to_front, shutdown_owner_session, sign_in_notice,
    teardown_owner_session, AppState,
};
use serde::Deserialize;
use std::{
    io::Write,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};

const MENU_OPEN: &str = "tray-open";
const MENU_LOCK: &str = "tray-lock";
const MENU_QUIT: &str = "tray-quit";
const TOOLTIP: &str = "Abadika";
const NOTICE_FILE: &str = "tray-notice-v1.json";

/// Words for the menu and the first-close notification. English until the page
/// has sent the chosen language, so the tray works from the first second.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TrayText {
    open: String,
    lock: String,
    quit: String,
    notice_title: String,
    notice_body: String,
}

impl TrayText {
    fn english() -> Self {
        Self {
            open: "Open Abadika".into(),
            lock: "Lock now".into(),
            quit: "Quit Abadika".into(),
            notice_title: "Abadika is still running".into(),
            notice_body: "It stays in the system tray. To quit, use Quit Abadika in the tray menu."
                .into(),
        }
    }

    fn valid(&self) -> bool {
        [
            &self.open,
            &self.lock,
            &self.quit,
            &self.notice_title,
            &self.notice_body,
        ]
        .iter()
        .all(|text| sign_in_notice::plain(text))
    }
}

static TEXT: Mutex<Option<TrayText>> = Mutex::new(None);
static NOTICE_DONE: AtomicBool = AtomicBool::new(false);

struct Items {
    open: MenuItem<Wry>,
    lock: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

fn text() -> TrayText {
    TEXT.lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone()
        .unwrap_or_else(TrayText::english)
}

/// What a request to close the window does.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum CloseAction {
    Hide,
    Shutdown,
}

pub(crate) fn close_action(tray_available: bool, quitting: bool) -> CloseAction {
    if tray_available && !quitting {
        CloseAction::Hide
    } else {
        CloseAction::Shutdown
    }
}

/// An icon was created and there is a taskbar to show it on.
pub(crate) fn available(app: &AppHandle) -> bool {
    app.try_state::<Items>().is_some() && taskbar_present()
}

#[cfg(windows)]
fn taskbar_present() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW;
    let class: Vec<u16> = "Shell_TrayWnd\0".encode_utf16().collect();
    // SAFETY: the class name is NUL-terminated and outlives the call.
    !unsafe { FindWindowW(class.as_ptr(), std::ptr::null()) }.is_null()
}

#[cfg(not(windows))]
fn taskbar_present() -> bool {
    true
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let words = text();
    let items = Items {
        open: MenuItem::with_id(app, MENU_OPEN, &words.open, true, None::<&str>)?,
        lock: MenuItem::with_id(app, MENU_LOCK, &words.lock, true, None::<&str>)?,
        quit: MenuItem::with_id(app, MENU_QUIT, &words.quit, true, None::<&str>)?,
    };
    let menu = Menu::with_items(app, &[&items.open, &items.lock, &items.quit])?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| tauri::Error::AssetNotFound("window icon".into()))?;
    TrayIconBuilder::new()
        .icon(icon)
        .tooltip(TOOLTIP)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN => bring_to_front(app),
            MENU_LOCK => lock_now(app),
            MENU_QUIT => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                bring_to_front(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(items);
    Ok(())
}

/// Create the icon. A failure is logged; closing the window then quits.
pub(crate) fn start(app: &AppHandle) {
    if build(app).is_err() {
        crate::app_log::record("MP_TRAY_UNAVAILABLE", "MP_TRAY_CREATE");
    }
}

/// The explicit lock, then the page is told to show the locked gate.
pub(crate) fn lock_and_tell(state: &AppState, tell: impl FnOnce()) {
    teardown_owner_session(state);
    tell();
}

/// Teardown may join workers, so it never runs on the UI thread.
fn lock_now(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        lock_and_tell(&app.state::<AppState>(), || {
            // A missed event leaves a page whose every call fails as locked.
            let _ = app.emit(AUTO_LOCKED_EVENT, ());
        });
    });
}

fn quit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let app = app.clone();
    std::thread::spawn(move || {
        shutdown_owner_session(&app.state::<AppState>());
        app.exit(0);
    });
}

/// True the first time on this PC. Recording it is best effort: if it cannot be
/// written, a later process says it again.
fn claim_notice(data_dir: &Path, done_in_process: &AtomicBool) -> bool {
    if done_in_process.swap(true, Ordering::SeqCst) {
        return false;
    }
    let path = data_dir.join(NOTICE_FILE);
    if std::fs::symlink_metadata(&path).is_ok() {
        return false;
    }
    let _ = tempfile::NamedTempFile::new_in(data_dir).and_then(|mut file| {
        file.write_all(b"{\"shown\":true}")?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&path).map_err(|error| error.error)?;
        Ok(())
    });
    true
}

fn notice_xml(words: &TrayText) -> String {
    format!(
        concat!(
            "<toast><visual><binding template=\"ToastGeneric\">",
            "<text>{title}</text><text>{body}</text>",
            "</binding></visual></toast>"
        ),
        title = sign_in_notice::xml_escape(&words.notice_title),
        body = sign_in_notice::xml_escape(&words.notice_body),
    )
}

/// Say once that closing did not quit. A notification that fails is ignored.
pub(crate) fn notify_hidden_once(app: &AppHandle) {
    let state = app.state::<AppState>();
    let data_dir = state.archive_root.parent().unwrap_or(&state.archive_root);
    if claim_notice(data_dir, &NOTICE_DONE) {
        let xml = notice_xml(&text());
        std::thread::spawn(move || sign_in_notice::show_plain(&xml));
    }
}

/// The page sends the current language's words. Harmless data: it grants
/// nothing, so the locked gate may send it too.
#[tauri::command]
pub(super) fn set_tray_text(app: AppHandle, text: TrayText) -> Result<(), String> {
    if !text.valid() {
        return Err("MP_TRAY:Invalid text".to_owned());
    }
    if let Some(items) = app.try_state::<Items>() {
        let _ = items.open.set_text(&text.open);
        let _ = items.lock.set_text(&text.lock);
        let _ = items.quit.set_text(&text.quit);
    }
    *TEXT.lock().unwrap_or_else(|error| error.into_inner()) = Some(text);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_hides_only_when_a_tray_can_bring_the_window_back() {
        assert_eq!(close_action(true, false), CloseAction::Hide);
        assert_eq!(close_action(false, false), CloseAction::Shutdown);
        assert_eq!(close_action(true, true), CloseAction::Shutdown);
        assert_eq!(close_action(false, true), CloseAction::Shutdown);
    }

    #[test]
    fn the_notice_is_claimed_once_per_pc() {
        let dir = tempfile::tempdir().unwrap();
        let first = AtomicBool::new(false);
        assert!(claim_notice(dir.path(), &first));
        assert!(!claim_notice(dir.path(), &first));
        assert!(dir.path().join(NOTICE_FILE).is_file());
        // A later process.
        assert!(!claim_notice(dir.path(), &AtomicBool::new(false)));
        // Not writable: still said, once in this process.
        let gone = dir.path().join("missing");
        let process = AtomicBool::new(false);
        assert!(claim_notice(&gone, &process));
        assert!(!claim_notice(&gone, &process));
    }

    #[test]
    fn english_defaults_work_and_words_are_escaped() {
        assert!(TrayText::english().valid());
        let mut words = TrayText::english();
        words.notice_title = "<Abadika> & more".into();
        assert!(notice_xml(&words).contains("&lt;Abadika&gt; &amp; more"));
        words.open = "  ".into();
        assert!(!words.valid());
    }
}
