//! What a person sees when Abadika cannot start (U5), what happens when it
//! is started a second time (U7), and how a link leaves the app (U2). Nothing
//! here opens or changes the archive.
use crate::app_log;
use std::path::{Path, PathBuf};

/// A start that cannot continue. `code` is stable and goes to the log only.
#[derive(Debug)]
pub(crate) struct StartFailure {
    pub code: &'static str,
    pub data_dir: Option<PathBuf>,
}

impl StartFailure {
    pub(crate) fn new(code: &'static str, data_dir: Option<&Path>) -> Self {
        Self {
            code,
            data_dir: data_dir.map(Path::to_owned),
        }
    }

    /// Both languages: the chosen one is only known once the window has loaded.
    fn message(&self) -> String {
        let (en, id) = match self.code {
            "MP_SECURITY_INVALID_CONFIG" => (
                "Abadika could not start because its security settings file is damaged.",
                "Abadika tidak bisa dibuka karena file pengaturan keamanannya rusak.",
            ),
            "MP_SECURITY_UNSUPPORTED_SCHEMA" => (
                "Abadika could not start because its security settings come from a newer version. Install the latest version.",
                "Abadika tidak bisa dibuka karena pengaturan keamanannya berasal dari versi yang lebih baru. Pasang versi terbaru.",
            ),
            "MP_START_DATA_FOLDER" => (
                "Abadika could not start because its data folder setting cannot be used. The folder must be a full path at least two folders deep.",
                "Abadika tidak bisa dibuka karena pengaturan folder datanya tidak bisa dipakai. Folder itu harus berupa path lengkap, minimal dua folder dari drive.",
            ),
            "MP_START_WINDOW" => (
                "Abadika could not open its window. Restart Windows, then try again.",
                "Abadika tidak bisa membuka jendelanya. Mulai ulang Windows, lalu coba lagi.",
            ),
            _ => (
                "Abadika could not start because it cannot use its data folder. Check that the folder is available, then try again.",
                "Abadika tidak bisa dibuka karena folder datanya tidak bisa dipakai. Pastikan foldernya tersedia, lalu coba lagi.",
            ),
        };
        let folder = self
            .data_dir
            .as_ref()
            .map(|dir| format!("\n\n{}", dir.display()))
            .unwrap_or_default();
        format!("{en}\n\n{id}{folder}")
    }

    /// Log, tell the person, and leave. Never returns to a half-started app.
    pub(crate) fn exit(self) -> ! {
        app_log::record("MP_START_FAILED", self.code);
        platform::show_error(&self.message());
        std::process::exit(1);
    }
}

/// Address a click may open outside the app: `http` and `https` only.
pub(crate) fn external_address(url: &tauri::Url) -> Option<&str> {
    const MAX_LENGTH: usize = 8 * 1024;
    let address = url.as_str();
    (matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| !host.is_empty())
        && address.len() <= MAX_LENGTH
        && address.bytes().all(|b| b.is_ascii_graphic()))
    .then_some(address)
}

/// Handler for every new window the page asks for. The window itself is always
/// refused; an allowed address opens in the default browser. There is no
/// command for this, so the page cannot pass an address in any other way.
pub(crate) fn open_outside(url: &tauri::Url) {
    match external_address(url) {
        Some(address) => platform::open_in_browser(address.to_owned()),
        None => app_log::record("MP_LINK_REFUSED", "MP_LINK_SCHEME"),
    }
}

pub(crate) use platform::{claim, Claim};

/// Shows a folder of this installation in the file manager. The caller chooses
/// the folder; nothing from the page reaches this. The error is a stable code.
pub(crate) fn open_folder(folder: &Path) -> Result<(), &'static str> {
    platform::open_folder(folder)
}

/// The Windows shell is unreliable with `\\?\C:\...`, which the resource folder
/// of an installed app may use. Also resolves `..` and forward slashes.
#[cfg(windows)]
fn shell_folder(folder: &Path) -> Option<PathBuf> {
    let full = std::path::absolute(folder).ok()?;
    let plain = full
        .to_str()
        .and_then(|text| text.strip_prefix(r"\\?\"))
        .filter(|rest| rest.as_bytes().get(1) == Some(&b':'))
        .map(PathBuf::from);
    Some(plain.unwrap_or(full))
}

#[cfg(windows)]
mod platform {
    use crate::app_log;
    use sha2::{Digest, Sha256};
    use std::path::Path;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_ABANDONED_0, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::{
            Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
            Threading::{
                CreateEventW, CreateMutexW, SetEvent, WaitForMultipleObjects, WaitForSingleObject,
                INFINITE,
            },
        },
        UI::{
            Shell::ShellExecuteW,
            WindowsAndMessaging::{
                AllowSetForegroundWindow, MessageBoxW, MB_ICONERROR, MB_OK, MB_SETFOREGROUND,
                SW_SHOWNORMAL,
            },
        },
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub(super) fn show_error(message: &str) {
        let (text, title) = (wide(message), wide("Abadika"));
        // SAFETY: both strings are NUL-terminated and outlive the call.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
            );
        }
    }

    /// `address` was checked by `external_address`. Runs on its own thread: the
    /// shell may take a while and must not hold the window.
    pub(super) fn open_in_browser(address: String) {
        std::thread::spawn(move || {
            let (verb, target) = (wide("open"), wide(&address));
            // SAFETY: strings are NUL-terminated and outlive the call; COM is
            // balanced on this thread. No program arguments are passed.
            let started = unsafe {
                let com = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
                let result = ShellExecuteW(
                    std::ptr::null_mut(),
                    verb.as_ptr(),
                    target.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                );
                if com >= 0 {
                    CoUninitialize();
                }
                result as usize > 32
            };
            if !started {
                app_log::record("MP_LINK_NOT_OPENED", "MP_LINK_BROWSER");
            }
        });
    }

    pub(super) fn open_folder(folder: &Path) -> Result<(), &'static str> {
        use std::os::windows::ffi::OsStrExt;
        const FAILED: &str = "MP_EXTENSION_FOLDER_NOT_OPENED";
        let target: Vec<u16> = super::shell_folder(folder)
            .ok_or(FAILED)?
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // A thread of its own: the shell wants its own COM apartment.
        let opened = std::thread::spawn(move || {
            // "explore" only ever opens a folder; it cannot start a file.
            let verb = wide("explore");
            // SAFETY: strings are NUL-terminated and outlive the call; COM is
            // balanced on this thread. No program arguments are passed.
            unsafe {
                let com = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
                let result = ShellExecuteW(
                    std::ptr::null_mut(),
                    verb.as_ptr(),
                    target.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    SW_SHOWNORMAL,
                );
                if com >= 0 {
                    CoUninitialize();
                }
                result as usize > 32
            }
        })
        .join();
        match opened {
            Ok(true) => Ok(()),
            _ => Err(FAILED),
        }
    }

    struct Handle(HANDLE);
    // SAFETY: kernel object handles may be used and closed from any thread.
    unsafe impl Send for Handle {}
    impl Handle {
        fn raw(&self) -> HANDLE {
            self.0
        }
    }
    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: owned, valid and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    pub(crate) enum Claim {
        /// This process is the one that runs. Keep the value until exit.
        First(RunningInstance),
        /// Another process has this data folder open; its window was asked to
        /// come to the front.
        AlreadyOpen,
    }

    /// Owned by the thread that called `claim` until the process ends.
    pub(crate) struct RunningInstance {
        _mutex: Handle,
        asked: Option<Handle>,
        shown: Option<Handle>,
    }

    impl RunningInstance {
        /// Call `show` every time the app is started again.
        pub(crate) fn on_started_again(&mut self, show: impl Fn() + Send + 'static) {
            let (Some(asked), Some(shown)) = (self.asked.take(), self.shown.take()) else {
                return;
            };
            std::thread::spawn(move || {
                // SAFETY: both handles live as long as this loop.
                while unsafe { WaitForSingleObject(asked.raw(), INFINITE) } == WAIT_OBJECT_0 {
                    show();
                    unsafe { SetEvent(shown.raw()) };
                }
            });
        }
    }

    fn event(name: &str) -> Option<Handle> {
        let name = wide(name);
        // SAFETY: NUL-terminated name; default security; auto-reset event.
        let handle = unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) };
        (!handle.is_null()).then_some(Handle(handle))
    }

    /// One running app per data folder. `None` when Windows refuses the named
    /// objects: the app then starts as it did before this guard existed.
    pub(crate) fn claim(data_dir: &Path, wait_ms: u32) -> Option<Claim> {
        let folder = data_dir.to_string_lossy().to_lowercase();
        let digest = Sha256::digest(folder.as_bytes());
        let key: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
        let name = wide(&format!("Local\\Abadika-{key}"));
        // SAFETY: NUL-terminated name, default security, not initially owned.
        let mutex = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if mutex.is_null() {
            return None;
        }
        let mutex = Handle(mutex);
        let asked = event(&format!("Local\\Abadika-{key}-show"))?;
        let shown = event(&format!("Local\\Abadika-{key}-shown"))?;
        // SAFETY: all handles are valid for these calls.
        match unsafe { WaitForSingleObject(mutex.raw(), 0) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED_0 => {}
            WAIT_TIMEOUT => {
                // This process was just started by the person, so Windows lets
                // it hand the right to come forward to the other one.
                let outcome = unsafe {
                    AllowSetForegroundWindow(u32::MAX);
                    SetEvent(asked.raw());
                    let both = [shown.raw(), mutex.raw()];
                    WaitForMultipleObjects(2, both.as_ptr(), 0, wait_ms)
                };
                // The other process was closing: this one takes its place.
                if outcome != WAIT_OBJECT_0 + 1 && outcome != WAIT_ABANDONED_0 + 1 {
                    return Some(Claim::AlreadyOpen);
                }
            }
            _ => return None,
        }
        Some(Claim::First(RunningInstance {
            _mutex: mutex,
            asked: Some(asked),
            shown: Some(shown),
        }))
    }
}

#[cfg(not(windows))]
mod platform {
    use std::path::Path;

    pub(super) fn show_error(message: &str) {
        eprintln!("{message}");
    }

    pub(super) fn open_in_browser(_address: String) {}

    pub(super) fn open_folder(_folder: &Path) -> Result<(), &'static str> {
        Err("MP_EXTENSION_FOLDER_UNSUPPORTED")
    }

    #[allow(dead_code)]
    pub(crate) enum Claim {
        First(RunningInstance),
        AlreadyOpen,
    }
    pub(crate) struct RunningInstance;
    impl RunningInstance {
        pub(crate) fn on_started_again(&mut self, _show: impl Fn() + Send + 'static) {}
    }
    pub(crate) fn claim(_data_dir: &Path, _wait_ms: u32) -> Option<Claim> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn the_folder_given_to_the_shell_is_a_plain_drive_path() {
        for (input, expected) in [
            (
                r"\\?\C:\Apps\Abadika\extension",
                r"C:\Apps\Abadika\extension",
            ),
            (r"C:\repo\src-tauri\../extension", r"C:\repo\extension"),
        ] {
            assert_eq!(
                shell_folder(Path::new(input)),
                Some(PathBuf::from(expected))
            );
        }
    }

    #[test]
    fn only_web_addresses_leave_the_app() {
        for allowed in [
            "https://chatgpt.com/c/123?x=1#y",
            "http://example.com/",
            "HTTPS://Example.com/a b",
        ] {
            let url = tauri::Url::parse(allowed).unwrap();
            assert!(external_address(&url).is_some(), "{allowed}");
        }
        for refused in [
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "data:text/html,hi",
            "mailto:someone@example.com",
            "ms-settings:privacy",
            "ms-msdt:/id",
            "search-ms:query=x",
            "tauri://localhost/",
            "about:blank",
            "ftp://example.com/x",
            "vbscript:x",
        ] {
            let url = tauri::Url::parse(refused).unwrap();
            assert!(external_address(&url).is_none(), "{refused}");
        }
        let long = format!("https://example.com/{}", "a".repeat(9000));
        assert!(external_address(&tauri::Url::parse(&long).unwrap()).is_none());
    }

    #[test]
    fn every_start_failure_has_both_languages_and_the_folder_but_no_code() {
        let folder = Path::new("D:\\synthetic\\profile");
        for code in [
            "MP_SECURITY_INVALID_CONFIG",
            "MP_SECURITY_UNSUPPORTED_SCHEMA",
            "MP_START_DATA_FOLDER",
            "MP_START_WINDOW",
            "MP_SECURITY_IO",
        ] {
            let text = StartFailure::new(code, Some(folder)).message();
            assert!(text.contains("could not"), "{code}");
            assert!(text.contains("tidak bisa"), "{code}");
            assert!(text.contains("D:\\synthetic\\profile"), "{code}");
            assert!(!text.contains("MP_"), "{code}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_second_start_shows_the_first_window_and_a_closed_app_frees_its_place() {
        use std::sync::mpsc;
        let folder = tempfile::tempdir().unwrap();
        let (shown_tx, shown_rx) = mpsc::channel();
        let (close_tx, close_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel();
        let path = folder.path().to_owned();
        // A mutex belongs to a thread, so each "process" is one here.
        let first = std::thread::spawn(move || {
            let Some(Claim::First(mut instance)) = claim(&path, 0) else {
                panic!("the first start must own the folder");
            };
            instance.on_started_again(move || shown_tx.send(()).unwrap());
            ready_tx.send(()).unwrap();
            close_rx.recv().unwrap();
        });
        ready_rx.recv().unwrap();
        assert!(matches!(
            claim(folder.path(), 10_000),
            Some(Claim::AlreadyOpen)
        ));
        shown_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .unwrap();
        // Another data folder is another archive, not a second start.
        let other = tempfile::tempdir().unwrap();
        assert!(matches!(claim(other.path(), 0), Some(Claim::First(_))));
        close_tx.send(()).unwrap();
        first.join().unwrap();
        assert!(matches!(
            claim(folder.path(), 10_000),
            Some(Claim::First(_))
        ));
    }
}
