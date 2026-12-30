//! "Start with Windows": one per-user Run entry that opens this program at
//! sign-in. It holds only the program's path: no password, data folder or other
//! argument. The app still starts locked. The installer removes the entry on
//! uninstall (installer-hooks.nsh).
use super::{begin_unlocked, AppState};
use serde::Serialize;
use std::path::Path;
use tauri::State;

#[derive(Serialize, Debug, PartialEq, Eq)]
pub(crate) struct Autostart {
    pub enabled: bool,
}

#[cfg(windows)]
const UNAVAILABLE: &str = "MP_AUTOSTART_UNAVAILABLE";

#[cfg(windows)]
mod platform {
    use super::{Path, UNAVAILABLE};
    use std::io;
    use winreg::{
        enums::{RegType, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
        RegKey, RegValue,
    };

    const VALUE: &str = "Abadika";
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    /// The two places Windows looks, under HKEY_CURRENT_USER.
    pub(super) struct Store<'a> {
        pub run: &'a str,
        pub approved: &'a str,
    }

    pub(super) const WINDOWS: Store<'static> = Store {
        run: RUN,
        approved: APPROVED,
    };

    fn absent<T>(result: io::Result<T>) -> io::Result<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    impl Store<'_> {
        fn value(&self, path: &str) -> io::Result<Option<RegValue<'static>>> {
            let user = RegKey::predef(HKEY_CURRENT_USER);
            let Some(key) = absent(user.open_subkey_with_flags(path, KEY_QUERY_VALUE))? else {
                return Ok(None);
            };
            absent(key.get_raw_value(VALUE))
        }

        fn delete(&self, path: &str) -> io::Result<()> {
            let user = RegKey::predef(HKEY_CURRENT_USER);
            let Some(key) = absent(user.open_subkey_with_flags(path, KEY_SET_VALUE))? else {
                return Ok(());
            };
            absent(key.delete_value(VALUE)).map(|_| ())
        }

        fn run_value(&self) -> io::Result<Option<String>> {
            Ok(self
                .value(self.run)?
                .filter(|value| value.vtype == RegType::REG_SZ)
                .and_then(|value| {
                    let units: Vec<u16> = value
                        .bytes
                        .chunks_exact(2)
                        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                        .collect();
                    String::from_utf16(&units).ok()
                })
                .map(|text| text.trim_end_matches('\0').to_owned()))
        }

        /// Task Manager records "disabled" as an odd first byte.
        fn disabled_in_task_manager(&self) -> io::Result<bool> {
            Ok(self
                .value(self.approved)?
                .and_then(|value| value.bytes.first().copied())
                .is_some_and(|first| first & 1 == 1))
        }

        /// On only if Windows would start exactly this program.
        pub(super) fn is_on(&self, exe: &Path) -> io::Result<bool> {
            let Some(expected) = command_line(exe) else {
                return Ok(false);
            };
            let points_here = self
                .run_value()?
                .is_some_and(|value| value.eq_ignore_ascii_case(&expected));
            Ok(points_here && !self.disabled_in_task_manager()?)
        }

        /// Write, then read back: the answer is what Windows now holds.
        pub(super) fn set(&self, exe: &Path, enabled: bool) -> Result<bool, &'static str> {
            const FAILED: &str = "MP_AUTOSTART_SAVE_FAILED";
            if enabled {
                let command = command_line(exe).ok_or(UNAVAILABLE)?;
                RegKey::predef(HKEY_CURRENT_USER)
                    .create_subkey_with_flags(self.run, KEY_SET_VALUE)
                    .and_then(|(key, _)| key.set_value(VALUE, &command))
                    .map_err(|_| FAILED)?;
                self.delete(self.approved).map_err(|_| FAILED)?;
                match self.is_on(exe) {
                    Ok(true) => Ok(true),
                    _ => Err(FAILED),
                }
            } else {
                self.delete(self.run).map_err(|_| FAILED)?;
                match self.value(self.run) {
                    Ok(None) => Ok(false),
                    _ => Err(FAILED),
                }
            }
        }
    }

    /// The quoted absolute path, so that a space cannot split it.
    pub(super) fn command_line(exe: &Path) -> Option<String> {
        let path = exe.to_str()?;
        (exe.is_absolute() && !path.contains('"') && !path.contains('\0'))
            .then(|| format!("\"{path}\""))
    }

    pub(super) fn current_exe() -> Result<std::path::PathBuf, &'static str> {
        std::env::current_exe().map_err(|_| UNAVAILABLE)
    }
}

#[cfg(windows)]
fn read() -> Result<Autostart, String> {
    let exe = platform::current_exe()?;
    let enabled = platform::WINDOWS
        .is_on(&exe)
        .map_err(|_| "MP_AUTOSTART_READ_FAILED".to_owned())?;
    Ok(Autostart { enabled })
}

#[cfg(windows)]
fn write(enabled: bool) -> Result<Autostart, String> {
    // A development build must not register itself to start with Windows.
    if cfg!(debug_assertions) {
        return Err("MP_AUTOSTART_DEBUG_BUILD".to_owned());
    }
    let exe = platform::current_exe()?;
    let enabled = platform::WINDOWS.set(&exe, enabled)?;
    Ok(Autostart { enabled })
}

#[cfg(not(windows))]
fn read() -> Result<Autostart, String> {
    Err("MP_AUTOSTART_UNAVAILABLE".to_owned())
}

#[cfg(not(windows))]
fn write(_enabled: bool) -> Result<Autostart, String> {
    Err("MP_AUTOSTART_UNAVAILABLE".to_owned())
}

#[tauri::command]
pub(super) fn get_autostart(state: State<'_, AppState>) -> Result<Autostart, String> {
    begin_unlocked(&state)?;
    read()
}

#[tauri::command]
pub(super) fn set_autostart(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<Autostart, String> {
    begin_unlocked(&state)?;
    write(enabled)
}

#[cfg(all(test, windows))]
mod tests {
    use super::platform::{command_line, Store};
    use std::path::Path;
    use winreg::{
        enums::{RegType, HKEY_CURRENT_USER},
        RegKey, RegValue,
    };

    const EXE: &str = r"C:\Synthetic Folder\Abadika app\abadika.exe";

    /// A throwaway key of this test's own, removed when it ends. The real Run
    /// key is never touched.
    struct Scratch(String);

    impl Scratch {
        fn new(name: &str) -> Self {
            Self(format!(
                r"Software\AbadikaAutostartTest-{}-{name}",
                std::process::id()
            ))
        }

        fn paths(&self) -> (String, String) {
            (format!(r"{}\Run", self.0), format!(r"{}\Approved", self.0))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(&self.0);
        }
    }

    fn key(path: &str) -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(path)
            .unwrap()
            .0
    }

    fn approve(path: &str, first: u8) {
        let mut bytes = vec![0u8; 12];
        bytes[0] = first;
        key(path)
            .set_raw_value(
                "Abadika",
                &RegValue {
                    bytes: bytes.into(),
                    vtype: RegType::REG_BINARY,
                },
            )
            .unwrap();
    }

    #[test]
    fn paths_with_spaces_are_quoted_and_nothing_else_is_added() {
        assert_eq!(command_line(Path::new(EXE)).unwrap(), format!("\"{EXE}\""));
        assert_eq!(command_line(Path::new("abadika.exe")), None);
        assert_eq!(command_line(Path::new("C:\\a\"b\\abadika.exe")), None);
    }

    #[test]
    fn on_only_for_this_program_and_when_task_manager_allows_it() {
        let scratch = Scratch::new("status");
        let (run, approved) = scratch.paths();
        let store = Store {
            run: &run,
            approved: &approved,
        };
        let exe = Path::new(EXE);
        assert!(!store.is_on(exe).unwrap());
        assert!(!store.set(exe, false).unwrap(), "off with nothing there");

        assert!(store.set(exe, true).unwrap());
        let written: String = key(&run).get_value("Abadika").unwrap();
        assert_eq!(written, format!("\"{EXE}\""));
        assert!(store.is_on(exe).unwrap());

        approve(&approved, 3);
        assert!(!store.is_on(exe).unwrap(), "disabled in Task Manager");
        approve(&approved, 2);
        assert!(store.is_on(exe).unwrap());
        approve(&approved, 3);
        assert!(store.set(exe, true).unwrap(), "turning on allows it again");
        assert!(key(&approved).get_raw_value("Abadika").is_err());

        key(&run)
            .set_value("Abadika", &r#""C:\Other\abadika.exe""#)
            .unwrap();
        assert!(!store.is_on(exe).unwrap(), "another program's entry");

        assert!(!store.set(exe, false).unwrap());
        assert!(key(&run).get_raw_value("Abadika").is_err());
    }

    #[test]
    fn a_write_that_cannot_happen_is_reported_without_a_path() {
        let scratch = Scratch::new("failure");
        let (_, approved) = scratch.paths();
        // Registry key names are limited to 255 characters.
        let run = format!(r"{}\{}", scratch.0, "x".repeat(300));
        let store = Store {
            run: &run,
            approved: &approved,
        };
        assert_eq!(
            store.set(Path::new(EXE), true),
            Err("MP_AUTOSTART_SAVE_FAILED")
        );
        assert_eq!(
            store.set(Path::new("relative.exe"), true),
            Err("MP_AUTOSTART_UNAVAILABLE")
        );
    }
}
