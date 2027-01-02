//! MP-ADR-018 Amendment 3 (MP-WP40): the Cloudflare WARP guard.
//!
//! Web access fails while WARP carries traffic and works in its DNS-only
//! modes. This reads WARP's state without a shell or administrator rights and
//! decides when the owner is warned. It never changes a WARP setting.
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const CLI_TIMEOUT: Duration = Duration::from_secs(3);
const ADAPTER_NAME: &str = "CloudflareWARP";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WarpState {
    /// Not installed, or not connected.
    Off,
    /// Connected, but only name lookups go through it.
    DnsOnly,
    /// Traffic goes through it, or it cannot be told apart from that.
    Carrying,
}

/// `status` and `mode` are `warp-cli --json` values; `None` means unread.
pub(crate) fn classify(status: Option<&str>, mode: Option<&str>, adapter_up: bool) -> WarpState {
    match status {
        Some("Connected") => match mode {
            Some("doh" | "dot") => WarpState::DnsOnly,
            _ => WarpState::Carrying,
        },
        Some(_) => WarpState::Off,
        // The state of the Windows service says nothing (it runs while WARP
        // is disconnected), so only the adapter is a fallback.
        None if adapter_up => WarpState::Carrying,
        None => WarpState::Off,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum GuardChange {
    None,
    /// The warning starts now: notify once.
    Raised,
    Cleared,
}

/// The warning stays until WARP no longer carries traffic **and** the public
/// address passed a self-test. It cannot be dismissed.
#[derive(Default)]
pub(crate) struct WarpGuard {
    warning: bool,
}

impl WarpGuard {
    pub(crate) fn warning(&self) -> bool {
        self.warning
    }

    pub(crate) fn observe(
        &mut self,
        web_access_on: bool,
        warp: WarpState,
        self_test_passed: bool,
    ) -> GuardChange {
        let next =
            web_access_on && (warp == WarpState::Carrying || (self.warning && !self_test_passed));
        let change = match (self.warning, next) {
            (false, true) => GuardChange::Raised,
            (true, false) => GuardChange::Cleared,
            _ => GuardChange::None,
        };
        self.warning = next;
        change
    }
}

fn json_field(output: &[u8], path: &[&str]) -> Option<String> {
    let mut value: serde_json::Value = serde_json::from_slice(output).ok()?;
    for key in path {
        value = value.get_mut(*key)?.take();
    }
    value.as_str().map(str::to_owned)
}

/// Runs the installed client by its full path: no `PATH` search, no shell.
fn run(cli: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut command = Command::new(cli);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut out = Vec::new();
        let _ = (&mut stdout).take(256 * 1024).read_to_end(&mut out);
        out
    });
    let deadline = Instant::now() + CLI_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = reader.join().ok()?;
                return status.success().then_some(out);
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Reads the current state. Takes a few tens of milliseconds.
#[cfg(windows)]
pub(crate) fn read_warp() -> WarpState {
    let cli = std::env::var_os("ProgramFiles")
        .map(std::path::PathBuf::from)
        .filter(|root| root.is_absolute())
        .map(|root| root.join(r"Cloudflare\Cloudflare WARP\warp-cli.exe"))
        .filter(|cli| std::fs::symlink_metadata(cli).is_ok_and(|m| m.is_file()));
    let status = cli
        .as_ref()
        .and_then(|cli| run(cli, &["--json", "status"]))
        .and_then(|o| json_field(&o, &["status"]));
    // The mode only matters, and is only asked, while connected.
    let mode = cli
        .as_ref()
        .filter(|_| status.as_deref() == Some("Connected"))
        .and_then(|cli| run(cli, &["--json", "settings"]))
        .and_then(|o| json_field(&o, &["settings", "operation_mode"]));
    let adapter = status.is_none() && adapter_up(ADAPTER_NAME);
    classify(status.as_deref(), mode.as_deref(), adapter)
}

#[cfg(not(windows))]
pub(crate) fn read_warp() -> WarpState {
    let _ = (run, json_field, ADAPTER_NAME);
    WarpState::Off
}

#[cfg(windows)]
fn adapter_up(name: &str) -> bool {
    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;

    let mut size: u32 = 32 * 1024;
    for _ in 0..3 {
        // u64 storage keeps the list correctly aligned.
        let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
        let head = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let result = unsafe { GetAdaptersAddresses(0, 0, std::ptr::null(), head, &raw mut size) };
        if result == ERROR_BUFFER_OVERFLOW {
            continue;
        }
        if result != NO_ERROR {
            return false;
        }
        let mut current = head;
        while !current.is_null() {
            let adapter = unsafe { &*current };
            let found = !adapter.FriendlyName.is_null() && {
                let mut length = 0;
                while unsafe { *adapter.FriendlyName.add(length) } != 0 {
                    length += 1;
                }
                let text = unsafe { std::slice::from_raw_parts(adapter.FriendlyName, length) };
                String::from_utf16_lossy(text) == name
            };
            if found {
                return adapter.OperStatus == IfOperStatusUp;
            }
            current = adapter.Next;
        }
        return false;
    }
    false
}

/// The notification's words, from the page's i18n catalogs.
static NOTICE_TEXT: std::sync::Mutex<Option<(String, String)>> = std::sync::Mutex::new(None);

#[tauri::command]
pub(super) fn set_warp_notice_text(title: String, body: String) -> Result<(), String> {
    if !crate::sign_in_notice::plain(&title) || !crate::sign_in_notice::plain(&body) {
        return Err("MP_WARP_NOTICE:Invalid text".to_owned());
    }
    *NOTICE_TEXT.lock().unwrap_or_else(|e| e.into_inner()) = Some((title, body));
    Ok(())
}

/// One Windows notification, shown also while the window is in the tray.
pub(crate) fn notify() {
    let text = NOTICE_TEXT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some((title, body)) = text {
        use crate::sign_in_notice::{show_plain, xml_escape};
        show_plain(&format!(
            "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
            xml_escape(&title),
            xml_escape(&body)
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_traffic_carrying_modes_count() {
        for mode in ["doh", "dot"] {
            assert_eq!(
                classify(Some("Connected"), Some(mode), true),
                WarpState::DnsOnly
            );
        }
        for mode in [
            Some("warp+doh"),
            Some("warp"),
            Some("proxy"),
            Some("new"),
            None,
        ] {
            assert_eq!(
                classify(Some("Connected"), mode, false),
                WarpState::Carrying
            );
        }
        assert_eq!(
            classify(Some("Disconnected"), Some("warp+doh"), true),
            WarpState::Off
        );
        assert_eq!(classify(Some("Connecting"), None, false), WarpState::Off);
        assert_eq!(classify(None, None, true), WarpState::Carrying);
        assert_eq!(classify(None, None, false), WarpState::Off);
    }

    #[test]
    fn dns_only_never_warns() {
        let mut guard = WarpGuard::default();
        assert_eq!(
            guard.observe(true, WarpState::DnsOnly, false),
            GuardChange::None
        );
        assert!(!guard.warning());
    }

    #[test]
    fn one_notification_per_transition_and_cleared_only_after_a_self_test() {
        let mut guard = WarpGuard::default();
        assert_eq!(
            guard.observe(true, WarpState::Carrying, true),
            GuardChange::Raised
        );
        assert_eq!(
            guard.observe(true, WarpState::Carrying, true),
            GuardChange::None
        );
        // WARP left, but the address is not proven yet.
        assert_eq!(
            guard.observe(true, WarpState::Off, false),
            GuardChange::None
        );
        assert!(guard.warning());
        // It comes back before the test passes: no second notification.
        assert_eq!(
            guard.observe(true, WarpState::Carrying, false),
            GuardChange::None
        );
        assert_eq!(
            guard.observe(true, WarpState::DnsOnly, true),
            GuardChange::Cleared
        );
        assert_eq!(
            guard.observe(true, WarpState::Carrying, true),
            GuardChange::Raised
        );
        // Web access off: nothing to warn about.
        assert_eq!(
            guard.observe(false, WarpState::Carrying, false),
            GuardChange::Cleared
        );
    }

    #[test]
    fn reads_the_cli_json_shape() {
        assert_eq!(
            json_field(
                br#"{"status":"Connected","reason":"NetworkHealthy"}"#,
                &["status"]
            )
            .as_deref(),
            Some("Connected")
        );
        assert_eq!(
            json_field(
                br#"{"settings":{"operation_mode":"doh"}}"#,
                &["settings", "operation_mode"]
            )
            .as_deref(),
            Some("doh")
        );
        assert!(json_field(b"not json", &["status"]).is_none());
    }
}
