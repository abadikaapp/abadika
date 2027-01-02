//! MP-ADR-018 Amendment 3 (MP-WP40): the built-in tunnel helper is not in the
//! installer. It is downloaded once, from a release of this project, and is
//! only ever run when its SHA-256 equals the one compiled in here.
use crate::https;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// The release asset and the hash of the reproducible build of
/// `helpers/web-access` (CI checks that they still agree).
pub(crate) const HELPER_HOST: &str = "github.com";
pub(crate) const HELPER_PATH: &str =
    "/abadikaapp/abadika/releases/download/web-access-v1/abadika-web-access.exe";
pub(crate) const HELPER_SHA256: &str =
    "50ff7646a3b8121b72a0ecc8c85618407b3939bbd36a873c93b50c9679c1de3b";
pub(crate) const HELPER_SIZE: u64 = 22_728_704;
const HELPER_FILE: &str = "abadika-web-access.exe";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HelperProblem {
    /// Offline, refused, or the release does not answer.
    DownloadFailed,
    /// What arrived is not the pinned file.
    WrongContent,
    /// The folder or file could not be written.
    Storage,
}

impl HelperProblem {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::DownloadFailed => "MP_WEB_HELPER_DOWNLOAD",
            Self::WrongContent => "MP_WEB_HELPER_CONTENT",
            Self::Storage => "MP_WEB_HELPER_STORAGE",
        }
    }
}

/// What to expect, so tests can pin a small synthetic file.
#[derive(Clone, Copy)]
pub(crate) struct Pin<'a> {
    pub sha256: &'a str,
    pub size: u64,
}
pub(crate) const PIN: Pin<'static> = Pin {
    sha256: HELPER_SHA256,
    size: HELPER_SIZE,
};

/// Where the verified helper lives. The hash is part of the path, so a new
/// version never overwrites a running one.
pub(crate) fn helper_file(data_dir: &Path, pin: Pin<'_>) -> PathBuf {
    data_dir
        .join("web-access")
        .join(&pin.sha256[..16])
        .join(HELPER_FILE)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A plain file of the pinned size and hash. Checked again before each start.
pub(crate) fn verified(path: &Path, pin: Pin<'_>) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != pin.size {
        return false;
    }
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => hash.update(&buffer[..read]),
            Err(_) => return false,
        }
    }
    hex(&hash.finalize()) == pin.sha256
}

/// Downloads into a temporary file, verifies it and moves it into place.
/// Any failure deletes the temporary file and leaves nothing to run.
/// `fetch` streams the body into the sink and returns the HTTP status;
/// `progress` gets the bytes received so far.
pub(crate) fn install(
    data_dir: &Path,
    pin: Pin<'_>,
    fetch: impl FnOnce(&mut dyn FnMut(&[u8]) -> bool) -> Option<u32>,
    progress: &mut dyn FnMut(u64),
) -> Result<PathBuf, HelperProblem> {
    let target = helper_file(data_dir, pin);
    if verified(&target, pin) {
        return Ok(target);
    }
    let folder = target.parent().ok_or(HelperProblem::Storage)?;
    fs::create_dir_all(folder).map_err(|_| HelperProblem::Storage)?;
    let partial = folder.join("download.partial");
    // A leftover of an interrupted download is never resumed or trusted.
    let _ = fs::remove_file(&partial);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)
        .map_err(|_| HelperProblem::Storage)?;
    let mut received = 0u64;
    let mut problem = None;
    let status = fetch(&mut |part| {
        received += part.len() as u64;
        if received > pin.size {
            problem = Some(HelperProblem::WrongContent);
            return false;
        }
        if file.write_all(part).is_err() {
            problem = Some(HelperProblem::Storage);
            return false;
        }
        progress(received);
        true
    });
    let synced = file.sync_all().is_ok();
    drop(file);
    let result = match (problem, status) {
        (Some(problem), _) => Err(problem),
        (None, Some(200)) if !synced => Err(HelperProblem::Storage),
        (None, Some(200)) if !verified(&partial, pin) => Err(HelperProblem::WrongContent),
        (None, Some(200)) => {
            // A damaged earlier copy gives way to the verified one.
            let _ = fs::remove_file(&target);
            fs::rename(&partial, &target).map_err(|_| HelperProblem::Storage)
        }
        _ => Err(HelperProblem::DownloadFailed),
    };
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result.map(|()| target)
}

/// The real download, over HTTPS from the project's release.
pub(crate) fn download(
    data_dir: &Path,
    progress: &mut dyn FnMut(u64),
) -> Result<PathBuf, HelperProblem> {
    // One download at a time: both would write the same temporary file.
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    // A server that trickles bytes does not keep this going for ever.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(600);
    install(
        data_dir,
        PIN,
        |sink| {
            https::get(
                &https::Request {
                    host: HELPER_HOST,
                    path: HELPER_PATH,
                    connect_to: None,
                    timeout_ms: 30_000,
                },
                &mut |part| std::time::Instant::now() < deadline && sink(part),
            )
        },
        progress,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &[u8] = b"synthetic helper bytes";

    fn pin() -> (String, u64) {
        (hex(&Sha256::digest(BODY)), BODY.len() as u64)
    }

    fn serve(
        body: &'static [u8],
        status: u32,
    ) -> impl FnOnce(&mut dyn FnMut(&[u8]) -> bool) -> Option<u32> {
        move |sink| {
            if status == 200 && !body.chunks(5).all(sink) {
                return None;
            }
            Some(status)
        }
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut out = Vec::new();
        let mut folders = vec![dir.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap().flatten() {
                if entry.file_type().unwrap().is_dir() {
                    folders.push(entry.path());
                } else {
                    out.push(entry.file_name().to_string_lossy().into_owned());
                }
            }
        }
        out
    }

    #[test]
    fn the_pinned_file_is_installed_once() {
        let dir = tempfile::tempdir().unwrap();
        let (sha256, size) = pin();
        let pin = Pin {
            sha256: &sha256,
            size,
        };
        let mut seen = 0;
        let path = install(dir.path(), pin, serve(BODY, 200), &mut |n| seen = n).unwrap();
        assert_eq!((fs::read(&path).unwrap().as_slice(), seen), (BODY, size));
        // Already there: nothing is fetched.
        install(dir.path(), pin, |_| panic!("fetched again"), &mut |_| {}).unwrap();
        // Damaged later: not accepted, and replaced.
        fs::write(&path, b"synthetic helper byteZ").unwrap();
        assert!(!verified(&path, pin));
        install(dir.path(), pin, serve(BODY, 200), &mut |_| {}).unwrap();
        assert!(verified(&path, pin));
    }

    #[test]
    fn anything_else_fails_closed_and_leaves_no_file() {
        let (sha256, size) = pin();
        let pin = Pin {
            sha256: &sha256,
            size,
        };
        let cases: [(&[u8], u32, HelperProblem); 4] = [
            (b"synthetic helper byteZ", 200, HelperProblem::WrongContent),
            (
                b"synthetic helper bytes and more",
                200,
                HelperProblem::WrongContent,
            ),
            (b"synthetic", 200, HelperProblem::WrongContent),
            (BODY, 404, HelperProblem::DownloadFailed),
        ];
        for (body, status, expected) in cases {
            let dir = tempfile::tempdir().unwrap();
            let result = install(dir.path(), pin, serve(body, status), &mut |_| {});
            assert_eq!(result.unwrap_err(), expected);
            assert!(files(dir.path()).is_empty());
        }
        let dir = tempfile::tempdir().unwrap();
        let offline = install(dir.path(), pin, |_| None, &mut |_| {});
        assert_eq!(offline.unwrap_err(), HelperProblem::DownloadFailed);
        assert!(files(dir.path()).is_empty());
    }
}
