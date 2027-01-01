//! MP-ADR-018 Amendment 3 (MP-WP40): runs the built-in tunnel helper
//! (`helpers/web-access`) and talks to it in JSON lines.
//!
//! The helper is contained (Job Object, kill on close), gets its secrets only
//! over stdin, and stops when the heartbeat does. The sign-in link is a
//! credential: it stays in memory and is never logged or stored.
use crate::hosted_tunnel::{self, HelperContainment};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const HEARTBEAT: Duration = Duration::from_secs(1);
const TICK: Duration = Duration::from_millis(50);
const MAX_EVENT_LEN: u64 = 1 << 20;

/// Only Tailscale's own admin pages are ever opened.
fn tailscale_page(url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("login.tailscale.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    Starting,
    /// The owner has to sign in to Tailscale at this link.
    SignIn(Zeroizing<String>),
    /// HTTPS certificates (`https`) or Funnel (`funnel`) still have to be
    /// switched on at this link.
    Need {
        what: &'static str,
        url: String,
    },
    /// Serving `https://<host>`.
    Running(String),
    /// Stable `MP_WEB_*` code.
    Failed(&'static str),
}

#[derive(Deserialize)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    key: Option<String>,
    value: Option<String>,
    url: Option<String>,
    what: Option<String>,
    host: Option<String>,
    code: Option<String>,
}

/// Saves one tunnel state value (`None` removes it). `false` stops the helper.
pub(crate) type Persist = Box<dyn FnMut(&str, Option<&str>) -> bool + Send>;

fn failure(code: &str) -> &'static str {
    match code {
        "sign_in_timeout" => "MP_WEB_SIGN_IN_TIMEOUT",
        "funnel_not_enabled" => "MP_WEB_FUNNEL_NOT_ENABLED",
        "funnel_failed" => "MP_WEB_FUNNEL_FAILED",
        "bad_state" => "MP_WEB_STATE",
        "key_on_disk" => "MP_WEB_KEY_ON_DISK",
        _ => "MP_WEB_HELPER_FAILED",
    }
}

/// Applies one line from the helper. Returns `false` to stop it.
fn apply(line: &str, phase: &Mutex<Phase>, persist: &mut Persist) -> bool {
    let Ok(event) = serde_json::from_str::<Event>(line) else {
        return true;
    };
    let next = match event.kind.as_str() {
        "state" => {
            let Some(key) = event.key.as_deref() else {
                return true;
            };
            let value = event.value.map(Zeroizing::new);
            if persist(key, value.as_ref().map(|v| v.as_str())) {
                return true;
            }
            Phase::Failed("MP_WEB_STATE")
        }
        "auth_url" => match event.url.map(Zeroizing::new) {
            Some(url) if tailscale_page(&url) => Phase::SignIn(url),
            _ => return true,
        },
        "need" => {
            let what = match event.what.as_deref() {
                Some("https") => "https",
                Some("funnel") => "funnel",
                _ => return true,
            };
            match event.url {
                Some(url) if tailscale_page(&url) => Phase::Need { what, url },
                _ => return true,
            }
        }
        "running" => match event.host {
            Some(host) => Phase::Running(host),
            None => return true,
        },
        "error" => Phase::Failed(failure(event.code.as_deref().unwrap_or(""))),
        _ => return true,
    };
    let stop = matches!(next, Phase::Failed(_));
    let mut current = phase.lock().unwrap_or_else(|e| e.into_inner());
    // The first failure is the reason; nothing replaces it.
    if !matches!(*current, Phase::Failed(_)) {
        *current = next;
    }
    !stop
}

/// What the helper is told at start. `state` values are base64.
pub(crate) struct Start<'a> {
    pub target_port: u16,
    pub secret: &'a str,
    pub state_dir: &'a Path,
    pub state: &'a [(String, String)],
}

impl Start<'_> {
    fn line(&self) -> Zeroizing<String> {
        let state: BTreeMap<&str, &str> = self
            .state
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        Zeroizing::new(
            serde_json::json!({
                "type": "start",
                "hostname": "abadika",
                "target": format!("127.0.0.1:{}", self.target_port),
                "secret": self.secret,
                "dir": self.state_dir,
                "state": state,
            })
            .to_string(),
        )
    }
}

/// The running helper. Drop stops it.
pub(crate) struct WebTunnel {
    child: Child,
    containment: Option<HelperContainment>,
    stop: Arc<AtomicBool>,
    heartbeat: Option<JoinHandle<()>>,
    /// Holds the store and its key; joined so nothing is saved after drop.
    reader: Option<JoinHandle<()>>,
    phase: Arc<Mutex<Phase>>,
}

fn send(stdin: &mut ChildStdin, line: &str) -> bool {
    writeln!(stdin, "{line}")
        .and_then(|()| stdin.flush())
        .is_ok()
}

impl WebTunnel {
    /// `exe` must already be verified against the pinned hash.
    pub(crate) fn start(
        data_dir: &Path,
        exe: &Path,
        start: &Start<'_>,
        mut persist: Persist,
    ) -> Result<Self, &'static str> {
        std::fs::create_dir_all(start.state_dir).map_err(|_| "MP_WEB_HELPER_STORAGE")?;
        let mut command = Command::new(exe);
        command
            .current_dir(start.state_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // Nothing in the environment may steer tsnet (auth keys, debug knobs).
        for (name, _) in std::env::vars_os() {
            if name
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("TS_")
            {
                command.env_remove(name);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn().map_err(|_| "MP_WEB_HELPER_START")?;
        // Contained before it gets anything to do.
        let containment = match hosted_tunnel::contain_web_helper(data_dir, &child, exe) {
            Ok(containment) => containment,
            Err(()) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("MP_WEB_HELPER_START");
            }
        };
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("MP_WEB_HELPER_START");
        };
        let sent = send(&mut stdin, &start.line());
        let stop = Arc::new(AtomicBool::new(false));
        let phase = Arc::new(Mutex::new(Phase::Starting));
        let heartbeat = {
            let stop = stop.clone();
            std::thread::spawn(move || {
                let mut last = Instant::now();
                while !stop.load(Ordering::Acquire) {
                    std::thread::sleep(TICK);
                    if last.elapsed() >= HEARTBEAT {
                        if !send(&mut stdin, r#"{"type":"ping"}"#) {
                            break;
                        }
                        last = Instant::now();
                    }
                }
                let _ = send(&mut stdin, r#"{"type":"stop"}"#);
            })
        };
        let reader = {
            let (stop, phase) = (stop.clone(), phase.clone());
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = Zeroizing::new(String::new());
                loop {
                    line.clear();
                    match (&mut reader).take(MAX_EVENT_LEN).read_line(&mut line) {
                        Ok(read) if read > 0 && line.ends_with('\n') => {}
                        _ => break,
                    }
                    if !apply(line.trim_end(), &phase, &mut persist) {
                        break;
                    }
                }
                stop.store(true, Ordering::Release);
                let mut current = phase.lock().unwrap_or_else(|e| e.into_inner());
                if !matches!(*current, Phase::Failed(_)) {
                    *current = Phase::Failed("MP_WEB_HELPER_STOPPED");
                }
            })
        };
        let tunnel = Self {
            child,
            containment: Some(containment),
            stop,
            heartbeat: Some(heartbeat),
            reader: Some(reader),
            phase,
        };
        if !sent {
            return Err("MP_WEB_HELPER_START");
        }
        Ok(tunnel)
    }

    pub(crate) fn phase(&self) -> Phase {
        self.phase.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(crate) fn running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None)) && !matches!(self.phase(), Phase::Failed(_))
    }
}

impl Drop for WebTunnel {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.heartbeat.take() {
            let _ = thread.join();
        }
        if let Some(containment) = self.containment.take() {
            containment.end();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        // The dead helper closed the pipe, so this ends.
        if let Some(thread) = self.reader.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(lines: &[&str]) -> (Phase, Vec<(String, Option<String>)>, bool) {
        let phase = Mutex::new(Phase::Starting);
        let saved = Arc::new(Mutex::new(Vec::new()));
        let sink = saved.clone();
        let mut persist: Persist = Box::new(move |key, value| {
            sink.lock()
                .unwrap()
                .push((key.to_owned(), value.map(str::to_owned)));
            key != "refused"
        });
        let alive = lines.iter().all(|line| apply(line, &phase, &mut persist));
        let phase = phase.into_inner().unwrap();
        let saved = saved.lock().unwrap().clone();
        (phase, saved, alive)
    }

    #[test]
    fn events_move_the_phase_and_state_is_saved() {
        let (phase, saved, alive) = run(&[
            r#"{"type":"state","key":"node","value":"a2V5"}"#,
            r#"{"type":"auth_url","url":"https://login.tailscale.com/a/synthetic"}"#,
            r#"{"type":"need","what":"funnel","url":"https://login.tailscale.com/f/funnel"}"#,
            "not json",
            r#"{"type":"running","host":"abadika.tail0000.ts.net"}"#,
            r#"{"type":"state","key":"node"}"#,
        ]);
        assert!(alive);
        assert_eq!(phase, Phase::Running("abadika.tail0000.ts.net".into()));
        assert_eq!(
            saved,
            [
                ("node".to_owned(), Some("a2V5".to_owned())),
                ("node".to_owned(), None)
            ]
        );
    }

    #[test]
    fn a_link_outside_tailscale_is_ignored() {
        let (phase, _, alive) = run(&[
            r#"{"type":"auth_url","url":"https://login.tailscale.com.example.net/a"}"#,
            r#"{"type":"need","what":"funnel","url":"http://login.tailscale.com/f"}"#,
        ]);
        assert!(alive);
        assert_eq!(phase, Phase::Starting);
    }

    #[test]
    fn a_failure_or_a_refused_save_stops_the_helper() {
        let (phase, _, alive) = run(&[r#"{"type":"error","code":"key_on_disk"}"#]);
        assert!(!alive);
        assert_eq!(phase, Phase::Failed("MP_WEB_KEY_ON_DISK"));
        let (phase, _, alive) = run(&[r#"{"type":"state","key":"refused","value":"eA=="}"#]);
        assert!(!alive);
        assert_eq!(phase, Phase::Failed("MP_WEB_STATE"));
    }

    /// Spawn, containment and the pipe with the real helper, without any
    /// network: a start it refuses. Run with `ABADIKA_WEB_HELPER=<path>`.
    #[test]
    #[ignore = "needs a built helper"]
    fn live_helper_refuses_a_short_secret_over_the_pipe() {
        let exe = std::path::PathBuf::from(std::env::var_os("ABADIKA_WEB_HELPER").unwrap());
        let dir = tempfile::tempdir().unwrap();
        let mut tunnel = WebTunnel::start(
            dir.path(),
            &exe,
            &Start {
                target_port: 1,
                secret: "short",
                state_dir: &dir.path().join("node"),
                state: &[],
            },
            Box::new(|_, _| true),
        )
        .unwrap();
        let started = Instant::now();
        while tunnel.phase() == Phase::Starting && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(TICK);
        }
        assert_eq!(tunnel.phase(), Phase::Failed("MP_WEB_HELPER_FAILED"));
        assert!(!tunnel.running());
    }
}
