//! MP-R1-WP08 / MP-ADR-018: owner controls for the cloud-tier remote gateway
//! (Tailscale Funnel -> loopback cloud listener -> read-only cloud tier).
//! Trusted desktop commands only; never reachable through MCP or the gateway.
//!
//! Lifecycle (T11): the gateway runs only while unlocked, only while the local
//! MCP server runs, and only after the owner's affirmative consent for this
//! session. Lock, Stop, local MCP stop, a dead Funnel process or a closed
//! listener stops both halves and revokes every gateway token, code and
//! pending sign-in. Starting again needs fresh consent. Registrations persist.
use super::{begin_unlocked, finish_unlocked, legacy_archive, owner_vault, AppState};
use crate::hosted_tunnel::{self, ContainedFunnel, FunnelCleanup};
use crate::public_check::{self, Attempts, Reach};
use crate::warp_guard::{self, GuardChange, WarpGuard, WarpState};
use crate::web_access;
use crate::web_tunnel::{Phase, Start, WebTunnel};
use abadika_integration::cloud_transport::{
    CloudGatewayConfig, CloudGatewayServer, OwnerConsent, CLOUD_GATEWAY_PORT,
};
use abadika_integration::funnel::{self, FunnelProblem, PortState};
use abadika_integration::oauth::{
    self, registry, ClientClass, ClientMode, ConnectionFacts, GatewayHost, Limits, OAuthCore,
    PendingRequestView, SystemClock,
};
use abadika_integration::transport::StoreTurn;
use abadika_integration::ClientAuthority;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::State;
use zeroize::Zeroizing;

/// Also the tick of the Allow/Deny sign-in notices, so it must stay well
/// under the short consent window some apps (Gemini) allow.
const WATCH_INTERVAL: Duration = Duration::from_millis(250);
const _: () = assert!(WATCH_INTERVAL.as_millis() <= 1000);
/// How long a start waits for a previous session's Funnel cleanup (two
/// bounded CLI calls) before giving up.
const CLEANUP_WAIT: Duration = Duration::from_secs(25);

/// Funnel cleanups still running in the background. A new start waits for
/// them, so a late `off` from an old session never removes the new entry.
static CLEANUPS: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());

/// Moves when an app is registered or revoked. With the authorization core's
/// own counter it tells the page when to reload its app list.
static APP_LIST_CHANGES: AtomicU64 = AtomicU64::new(0);

/// Runs a session's Funnel cleanup off the calling thread (Lock and exit
/// paths must not block on the network) and counts it until it ends.
fn spawn_cleanup(cleanup: FunnelCleanup) {
    *CLEANUPS.0.lock().unwrap_or_else(|e| e.into_inner()) += 1;
    std::thread::spawn(move || {
        cleanup.run();
        let mut pending = CLEANUPS.0.lock().unwrap_or_else(|e| e.into_inner());
        *pending = pending.saturating_sub(1);
        CLEANUPS.1.notify_all();
    });
}

/// Waits (bounded) until no cleanup is running. Blocking: call it off the
/// async runtime.
fn wait_for_cleanups() -> bool {
    let pending = CLEANUPS.0.lock().unwrap_or_else(|e| e.into_inner());
    let (pending, _) = CLEANUPS
        .1
        .wait_timeout_while(pending, CLEANUP_WAIT, |count| *count > 0)
        .unwrap_or_else(|e| e.into_inner());
    *pending == 0
}

/// How often the health thread reads WARP and retries a failing self-test.
const HEALTH_INTERVAL: Duration = Duration::from_secs(5);

/// Bytes of the helper received by the download in progress.
static DOWNLOADED: AtomicU64 = AtomicU64::new(0);
/// Moves when the saved connection is forgotten. A helper started before that
/// can no longer save anything.
static NODE_GENERATION: Mutex<u64> = Mutex::new(0);
/// An unlock is bringing remote access back right now.
static RESTORING: AtomicBool = AtomicBool::new(false);
/// Why the last built-in session ended, for the setup page.
static LAST_PROBLEM: Mutex<Option<&'static str>> = Mutex::new(None);

fn set_problem(problem: Option<&'static str>) {
    *LAST_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()) = problem;
}

/// The two ways the loopback listener gets a public name.
enum Tunnel {
    /// The owner's installed Tailscale app (`tailscale funnel`).
    External(ContainedFunnel),
    /// The helper Abadika downloads and runs itself.
    BuiltIn(WebTunnel),
}

impl Tunnel {
    fn running(&mut self) -> bool {
        match self {
            Self::External(funnel) => funnel.running(),
            Self::BuiltIn(helper) => helper.running(),
        }
    }

    /// Ends public traffic now; what is left runs off the calling thread.
    fn shut(self) -> Option<FunnelCleanup> {
        match self {
            Self::External(funnel) => Some(funnel.stop_for_cleanup()),
            Self::BuiltIn(helper) => {
                drop(helper);
                None
            }
        }
    }
}

/// Stops a listener and a Funnel process that never became a session.
fn discard(server: CloudGatewayServer, funnel: ContainedFunnel) {
    let cleanup = funnel.stop_for_cleanup();
    server.stop();
    spawn_cleanup(cleanup);
}

/// T11: the local listener this session was started with is still the one
/// running. Takes only the `mcp` lock.
fn local_mcp_matches(state: &AppState, turn: &StoreTurn) -> bool {
    state
        .mcp
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|server| server.is_active() && server.store_turn().same(turn))
}

/// One running gateway session: the cloud listener and the Funnel process.
pub(crate) struct GatewaySession {
    /// `None` while the built-in tunnel is still signing in.
    server: Option<CloudGatewayServer>,
    tunnel: Tunnel,
    host: Option<GatewayHost>,
    /// The built-in helper's per-start secret.
    helper_secret: Option<Zeroizing<String>>,
    /// The unlock the owner consented in. A later one never inherits it.
    lease: abadika_security::UnlockLease,
    /// Result of the public self-test, and the WARP warning, both written by
    /// the health thread.
    reach: Reach,
    warp_warning: bool,
    session_id: u64,
    /// The local MCP listener's turn this session shares (T11).
    turn: StoreTurn,
}

#[derive(Serialize)]
pub(super) struct GatewayStatus {
    running: bool,
    /// `https://<name>.ts.net/mcp`, for the Details view and for pasting into
    /// the client. `None` while stopped.
    address: Option<String>,
    /// Sign-ins waiting for the owner's decision.
    waiting: usize,
    /// Moves when the app list (facts, paused, registrations) may have
    /// changed; the page reloads the list only then. Only movement matters.
    changes: u64,
    /// `builtin` or `external` while running.
    path: Option<&'static str>,
    /// `starting`, `sign_in`, `need_https`, `need_funnel`, `preparing`,
    /// `ready` or `unreachable`.
    stage: Option<&'static str>,
    /// WARP carries this computer's traffic: web apps may not get through.
    warp_warning: bool,
    /// Stable `MP_WEB_*` code of the last failed built-in start.
    problem: Option<&'static str>,
}

#[derive(Serialize)]
pub(super) struct GatewaySetupCheck {
    ready: bool,
    /// Stable `MP_FUNNEL_*` code; the UI shows plain words for it.
    problem: Option<&'static str>,
    address: Option<String>,
}

#[derive(Serialize)]
pub(super) struct RegisteredCloudClient {
    id: String,
    display_name: String,
    class: ClientClass,
    mode: ClientMode,
    /// Shown once. Never stored in clear text.
    client_id: String,
    /// Shown once; `None` for a public-mode client.
    client_secret: Option<String>,
}

#[derive(Serialize)]
pub(super) struct CloudClientView {
    id: String,
    display_name: String,
    class: ClientClass,
    mode: ClientMode,
    state: String,
    /// The per-client traffic breaker tripped; only the owner resets it.
    paused: bool,
    /// What the gateway saw of the latest sign-in (L-gate evidence).
    facts: Option<ConnectionFacts>,
}

fn stopped() -> GatewayStatus {
    GatewayStatus {
        running: false,
        address: None,
        waiting: 0,
        changes: 0,
        path: None,
        stage: None,
        warp_warning: false,
        problem: *LAST_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()),
    }
}

fn status_of(state: &AppState, session: &GatewaySession) -> GatewayStatus {
    let (waiting, changes) = session.server.as_ref().map_or((0, 0), |server| {
        let oauth = server.oauth();
        (
            oauth
                .pending_requests(&state.security)
                .map(|list| list.len())
                .unwrap_or(0),
            oauth.changes(),
        )
    });
    let reached = match session.reach {
        Reach::Preparing => "preparing",
        Reach::Passed => "ready",
        Reach::Unreachable => "unreachable",
    };
    let (path, stage) = match &session.tunnel {
        Tunnel::External(_) => ("external", reached),
        Tunnel::BuiltIn(helper) => (
            "builtin",
            match helper.phase() {
                Phase::SignIn(_) => "sign_in",
                Phase::Need { what: "https", .. } => "need_https",
                Phase::Need { .. } => "need_funnel",
                Phase::Running(_) if session.server.is_some() => reached,
                _ => "starting",
            },
        ),
    };
    GatewayStatus {
        running: true,
        address: session.host.as_ref().map(GatewayHost::resource),
        waiting,
        changes: changes.wrapping_add(APP_LIST_CHANGES.load(Ordering::Acquire)),
        path: Some(path),
        stage: Some(stage),
        warp_warning: session.warp_warning,
        problem: None,
    }
}

fn data_dir(state: &AppState) -> std::path::PathBuf {
    state
        .archive_root
        .parent()
        .unwrap_or(&state.archive_root)
        .to_path_buf()
}

fn current_oauth(state: &AppState) -> Option<Arc<OAuthCore>> {
    state
        .gateway_oauth
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// One authorization core per public name, kept across sessions so a tripped
/// breaker stays tripped until the owner resets it (T10).
fn oauth_for(state: &AppState, host: &GatewayHost) -> Arc<OAuthCore> {
    let mut slot = state
        .gateway_oauth
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = slot.as_ref().filter(|core| core.host() == host) {
        return existing.clone();
    }
    let core = Arc::new(OAuthCore::new(
        host.clone(),
        Arc::new(SystemClock::default()),
        Limits::default(),
    ));
    *slot = Some(core.clone());
    core
}

fn problem_text(problem: FunnelProblem) -> String {
    format!("{problem}:Tailscale is not ready")
}

/// Stops the gateway: Funnel first (no new public traffic), then the
/// listener (revokes every token, code and pending sign-in). Idempotent and
/// safe on every Lock/exit path; never blocks on the network.
pub(crate) fn stop(state: &AppState) {
    // A failure shown before a Lock or a stop is not news afterwards.
    set_problem(None);
    stop_session(state, None);
}

fn stop_session(state: &AppState, expected: Option<u64>) {
    let session = {
        let mut slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
        if expected.is_some_and(|id| slot.as_ref().is_none_or(|s| s.session_id != id)) {
            return;
        }
        slot.take()
    };
    let Some(session) = session else {
        return;
    };
    let GatewaySession { server, tunnel, .. } = session;
    // Tunnel first (no new public traffic), keeping a Funnel marker until our
    // entry is removed, then the listener, then every token.
    let cleanup = tunnel.shut();
    if let Some(server) = server {
        server.stop();
    }
    if let Some(core) = current_oauth(state) {
        core.revoke_all();
    }
    // Whether a killed foreground Funnel removes its own entry is not
    // documented, so remove it explicitly, off the calling thread.
    if let Some(cleanup) = cleanup {
        spawn_cleanup(cleanup);
    }
}

/// Stops the session when either half dies, without any UI polling.
fn watch_session(state: AppState, session_id: u64) {
    std::thread::spawn(move || {
        // MP-R1-WP09: Allow/Deny notifications for this session's sign-ins.
        let mut notices = crate::sign_in_notice::Notices::default();
        watch_loop(&state, session_id, &mut notices);
        notices.clear();
    });
}

/// Runs `with` on this session, if it is still the current one.
fn with_session<T>(
    state: &AppState,
    session_id: u64,
    with: impl FnOnce(&mut GatewaySession) -> T,
) -> Option<T> {
    let mut slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
    slot.as_mut()
        .filter(|session| session.session_id == session_id)
        .map(with)
}

/// Reads WARP and tries the public address. Its own thread: both can take
/// seconds, and the sign-in notices must not wait for them.
fn health_session(state: AppState, session_id: u64) {
    std::thread::spawn(move || {
        let mut guard = WarpGuard::default();
        let mut attempts = Attempts::default();
        let mut carried = false;
        let mut passed = false;
        let mut reach = Reach::Preparing;
        let mut last: Option<Instant> = None;
        loop {
            std::thread::sleep(WATCH_INTERVAL);
            let Some(host) = with_session(&state, session_id, |s| {
                s.server.as_ref().and(s.host.clone())
            }) else {
                break;
            };
            if last.is_some_and(|at| at.elapsed() < HEALTH_INTERVAL) {
                continue;
            }
            let warp = warp_guard::read_warp();
            let carrying = warp == WarpState::Carrying;
            // WARP changed what leaves this computer: prove it again.
            if carrying != carried {
                passed = false;
                attempts = Attempts::default();
                carried = carrying;
            }
            // Said at once: the public test below can take a long time on a
            // blocked network.
            if guard.observe(true, warp, passed) == GuardChange::Raised {
                warp_guard::notify();
            }
            let warning = guard.warning();
            if with_session(&state, session_id, |s| s.warp_warning = warning).is_none() {
                break;
            }
            if !passed {
                if let Some(host) = &host {
                    passed = public_check::probe(host.as_str());
                    reach = attempts.record(passed, Instant::now());
                }
            }
            if guard.observe(true, warp, passed) == GuardChange::Raised {
                warp_guard::notify();
            }
            let warning = guard.warning();
            if with_session(&state, session_id, |s| {
                s.reach = reach;
                s.warp_warning = warning;
            })
            .is_none()
            {
                break;
            }
            last = Some(Instant::now());
        }
    });
}

/// The built-in tunnel has its name: open the loopback listener for it.
fn serve_built_in(
    state: &AppState,
    session_id: u64,
    name: &str,
    turn: &StoreTurn,
) -> Result<(), &'static str> {
    let host = GatewayHost::parse(name).map_err(|_| "MP_WEB_HELPER_FAILED")?;
    let (secret, lease) = with_session(state, session_id, |s| {
        s.helper_secret.clone().map(|secret| (secret, s.lease))
    })
    .flatten()
    .ok_or("MP_WEB_HELPER_FAILED")?;
    let server = tauri::async_runtime::block_on(start_server(
        state,
        &host,
        turn.clone(),
        Some(secret),
        lease,
    ))
    .map_err(|_| "MP_WEB_GATEWAY")?;
    let installed = with_session(state, session_id, |s| {
        state.security.validate_lease(lease).ok()?;
        s.server = Some(server);
        s.host = Some(host);
        Some(())
    })
    .flatten();
    installed.ok_or("MP_WEB_GATEWAY")
}

fn watch_loop(state: &AppState, session_id: u64, notices: &mut crate::sign_in_notice::Notices) {
    loop {
        std::thread::sleep(WATCH_INTERVAL);
        // Clone the turn under the gateway lock, then check `mcp` without it
        // (never hold both here: the start path takes `mcp` then `gateway`).
        let Some((dead, turn, waiting_name)) = with_session(state, session_id, |session| {
            let name = match &session.tunnel {
                Tunnel::BuiltIn(helper) => {
                    if let Phase::Failed(code) = helper.phase() {
                        set_problem(Some(code));
                    }
                    match helper.phase() {
                        Phase::Running(name) if session.server.is_none() => Some(name),
                        _ => None,
                    }
                }
                Tunnel::External(_) => None,
            };
            let closed = session.server.as_ref().is_some_and(|s| !s.is_active());
            (
                closed || !session.tunnel.running(),
                session.turn.clone(),
                name,
            )
        }) else {
            break;
        };
        let dead = dead || !local_mcp_matches(state, &turn);
        if dead || state.security.status().locked {
            stop_session(state, Some(session_id));
            break;
        }
        if let Some(name) = waiting_name {
            if let Err(code) = serve_built_in(state, session_id, &name, &turn) {
                set_problem(Some(code));
                stop_session(state, Some(session_id));
                break;
            }
        }
        if let Some(core) = current_oauth(state) {
            notices.tick(state, &core);
        }
    }
}

#[tauri::command]
pub(super) fn get_cloud_gateway_status(state: State<'_, AppState>) -> GatewayStatus {
    if state.security.status().locked || !state.authority_ready.load(Ordering::Acquire) {
        return stopped();
    }
    let mut slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = slot.as_mut() else {
        return match RESTORING.load(Ordering::Acquire) {
            true => GatewayStatus {
                running: true,
                stage: Some("starting"),
                problem: None,
                ..stopped()
            },
            false => stopped(),
        };
    };
    let closed = session.server.as_ref().is_some_and(|s| !s.is_active());
    if closed || !session.tunnel.running() {
        let id = session.session_id;
        drop(slot);
        stop_session(&state, Some(id));
        return stopped();
    }
    status_of(&state, session)
}

/// Reads the Tailscale prerequisites (installed, signed in, MagicDNS, HTTPS,
/// Funnel allowed, port free) and the public name. Changes nothing.
#[tauri::command]
pub(super) async fn check_cloud_gateway_setup(
    state: State<'_, AppState>,
) -> Result<GatewaySetupCheck, String> {
    let lease = begin_unlocked(&state)?;
    let result = tauri::async_runtime::spawn_blocking(|| -> Result<GatewayHost, FunnelProblem> {
        let cli = hosted_tunnel::trusted_tailscale_cli()?;
        let host = funnel::read_gateway_host(&cli)?;
        match funnel::read_port_state(&cli, CLOUD_GATEWAY_PORT)? {
            PortState::Taken => Err(FunnelProblem::PortInUse),
            PortState::Free | PortState::OursLeftover => Ok(host),
        }
    })
    .await
    .map_err(|_| "MP_FUNNEL_CLI_FAILED:Check failed".to_owned())?;
    finish_unlocked(&state, lease)?;
    Ok(match result {
        Ok(host) => GatewaySetupCheck {
            ready: true,
            problem: None,
            address: Some(host.resource()),
        },
        Err(problem) => GatewaySetupCheck {
            ready: false,
            problem: Some(problem.code()),
            address: None,
        },
    })
}

async fn start_server(
    state: &AppState,
    host: &GatewayHost,
    turn: StoreTurn,
    helper_secret: Option<Zeroizing<String>>,
    lease: abadika_security::UnlockLease,
) -> Result<CloudGatewayServer, String> {
    let oauth = oauth_for(state, host);
    let consent =
        OwnerConsent::given(&state.security).map_err(|_| "MP_LOCKED:Locked".to_owned())?;
    // Epochs only move forward: a lease still valid now means the consent above
    // belongs to the same unlock.
    state
        .security
        .validate_lease(lease)
        .map_err(super::security_error)?;
    let config = CloudGatewayConfig {
        helper_secret,
        ..CloudGatewayConfig::default()
    };
    if let Some(vault) = owner_vault(state) {
        CloudGatewayServer::start_vault(vault, state.security.clone(), oauth, consent, turn, config)
            .await
    } else {
        CloudGatewayServer::start_legacy(
            legacy_archive(state)?,
            state.state_path.clone(),
            state.index_path.clone(),
            state.security.clone(),
            oauth,
            consent,
            turn,
            config,
        )
        .await
    }
    .map_err(|_| "MP_GATEWAY_BIND:The remote access port is unavailable".to_owned())
}

/// 32 random bytes as hex.
fn helper_secret() -> Result<Zeroizing<String>, String> {
    let mut raw = Zeroizing::new([0u8; 32]);
    getrandom::fill(raw.as_mut_slice()).map_err(|_| "MP_WEB_HELPER_START:No entropy".to_owned())?;
    Ok(Zeroizing::new(
        raw.iter().map(|b| format!("{b:02x}")).collect(),
    ))
}

/// Downloads the helper if needed and starts it. The gateway follows once the
/// helper reports its public name.
async fn start_built_in(
    state: &AppState,
    lease: abadika_security::UnlockLease,
    turn: StoreTurn,
) -> Result<GatewayStatus, String> {
    set_problem(None);
    // The tunnel's keys are only ever kept encrypted.
    let saved = super::mcp_commands::with_owner_authority(state, lease, |authority, _| {
        if !authority.keeps_remote_sign_ins() {
            return Err("MP_WEB_NEEDS_PASSWORD:Set an owner password first".to_owned());
        }
        authority
            .remote_node_state()
            .map_err(|_| "MP_WEB_STATE:Cannot read the saved connection".to_owned())
    })
    .await?;
    let dir = data_dir(state);
    let exe = tauri::async_runtime::spawn_blocking({
        let dir = dir.clone();
        move || {
            DOWNLOADED.store(0, Ordering::Release);
            web_access::download(&dir, &mut |received| {
                DOWNLOADED.store(received, Ordering::Release);
            })
        }
    })
    .await
    .map_err(|_| "MP_WEB_HELPER_START:Download stopped".to_owned())?
    .map_err(|problem| format!("{}:Download failed", problem.code()))?;
    state
        .security
        .validate_lease(lease)
        .map_err(super::security_error)?;

    let secret = helper_secret()?;
    let (security, vault, path) = (
        state.security.clone(),
        owner_vault(state),
        state.state_path.clone(),
    );
    let mut store = None;
    let generation = *NODE_GENERATION.lock().unwrap_or_else(|e| e.into_inner());
    let persist = Box::new(move |key: &str, value: Option<&str>| {
        if security.validate_lease(lease).is_err() {
            return false;
        }
        let current = NODE_GENERATION.lock().unwrap_or_else(|e| e.into_inner());
        if *current != generation {
            return false;
        }
        if store.is_none() {
            store = super::open_owner_state(&vault, &path).ok();
        }
        store
            .as_ref()
            .is_some_and(|store| store.set_remote_node_value(key, value).is_ok())
    });
    let helper = WebTunnel::start(
        &dir,
        &exe,
        &Start {
            target_port: CLOUD_GATEWAY_PORT,
            secret: &secret,
            state_dir: &dir.join("web-access").join("node"),
            state: &saved,
        },
        persist,
    )
    .map_err(|code| format!("{code}:Could not start the helper"))?;
    finish_unlocked(state, lease)?;

    let session_id = state.gateway_sessions.fetch_add(1, Ordering::AcqRel) + 1;
    let status = {
        let mcp = state.mcp.lock().unwrap_or_else(|e| e.into_inner());
        if !mcp
            .as_ref()
            .is_some_and(|local| local.is_active() && local.store_turn().same(&turn))
        {
            return Err("MP_GATEWAY_LOCAL:Start local MCP first".into());
        }
        let mut slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return Err("MP_GATEWAY_ACTIVE:Remote access is already on".into());
        }
        let session = GatewaySession {
            server: None,
            tunnel: Tunnel::BuiltIn(helper),
            host: None,
            helper_secret: Some(secret),
            lease,
            reach: Reach::Preparing,
            warp_warning: false,
            session_id,
            turn,
        };
        let status = status_of(state, &session);
        *slot = Some(session);
        status
    };
    watch_session(state.clone(), session_id);
    health_session(state.clone(), session_id);
    Ok(status)
}

#[derive(Serialize)]
pub(super) struct WebDownload {
    received: u64,
    total: u64,
    source: &'static str,
    installed: bool,
}

/// Size, source and progress of the one download the built-in path needs.
#[tauri::command]
pub(super) fn get_web_access_download(state: State<'_, AppState>) -> Result<WebDownload, String> {
    begin_unlocked(&state)?;
    let file = web_access::helper_file(&data_dir(&state), web_access::PIN);
    Ok(WebDownload {
        received: DOWNLOADED.load(Ordering::Acquire),
        total: web_access::HELPER_SIZE,
        source: "github.com/abadikaapp/abadika",
        installed: file.is_file(),
    })
}

/// Whether WARP carries traffic right now, so the owner hears it before setup.
#[tauri::command]
pub(super) async fn check_web_access_warp(state: State<'_, AppState>) -> Result<bool, String> {
    begin_unlocked(&state)?;
    tauri::async_runtime::spawn_blocking(|| warp_guard::read_warp() == WarpState::Carrying)
        .await
        .map_err(|_| "MP_WEB_WARP:Check failed".to_owned())
}

/// Opens the Tailscale page the helper is waiting on (sign-in, HTTPS or
/// Funnel). The link itself never leaves this process (T15).
#[tauri::command]
pub(super) fn open_web_access_page(state: State<'_, AppState>) -> Result<(), String> {
    begin_unlocked(&state)?;
    let url = {
        let slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
        match slot.as_ref().map(|session| &session.tunnel) {
            Some(Tunnel::BuiltIn(helper)) => match helper.phase() {
                Phase::SignIn(url) => Some(url),
                Phase::Need { url, .. } => Some(Zeroizing::new(url)),
                _ => None,
            },
            _ => None,
        }
    };
    let url = url.ok_or_else(|| "MP_WEB_NOTHING_TO_OPEN:Nothing to open".to_owned())?;
    let url =
        tauri::Url::parse(&url).map_err(|_| "MP_WEB_NOTHING_TO_OPEN:Nothing to open".to_owned())?;
    crate::startup::open_outside(&url);
    Ok(())
}

/// Takes this computer off the built-in tunnel: the next start signs in again.
#[tauri::command]
pub(super) async fn disconnect_web_tailscale(state: State<'_, AppState>) -> Result<(), String> {
    let lease = begin_unlocked(&state)?;
    forget_node(&state, lease).await
}

/// Starts the gateway after the owner's explicit consent for this session.
#[tauri::command]
pub(super) async fn start_cloud_gateway(
    state: State<'_, AppState>,
    acknowledged_public_access: bool,
    built_in: Option<bool>,
) -> Result<GatewayStatus, String> {
    let lease = begin_unlocked(&state)?;
    if !acknowledged_public_access {
        return Err("MP_GATEWAY_CONSENT:Confirm remote access first".into());
    }
    settle_sign_out(&state, lease).await?;
    let built_in = built_in == Some(true);
    let status = start_gateway(&state, lease, built_in).await?;
    remember_choice(&state, built_in);
    Ok(status)
}

async fn start_gateway(
    state: &AppState,
    lease: abadika_security::UnlockLease,
    built_in: bool,
) -> Result<GatewayStatus, String> {
    if state
        .gateway
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some()
    {
        return Err("MP_GATEWAY_ACTIVE:Remote access is already on".into());
    }
    // T11: the gateway lives inside the local MCP session and shares its
    // store turn, so the two listeners never touch the archive at once.
    let turn = state
        .mcp
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|server| server.store_turn())
        .ok_or_else(|| "MP_GATEWAY_LOCAL:Start local MCP first".to_owned())?;

    if built_in {
        return start_built_in(state, lease, turn).await;
    }
    set_problem(None);

    let host = tauri::async_runtime::spawn_blocking(|| -> Result<GatewayHost, FunnelProblem> {
        // A previous session's `off` must finish before we check the port
        // and add our entry.
        if !wait_for_cleanups() {
            return Err(FunnelProblem::CliTimedOut);
        }
        let cli = hosted_tunnel::trusted_tailscale_cli()?;
        let host = funnel::read_gateway_host(&cli)?;
        match funnel::read_port_state(&cli, CLOUD_GATEWAY_PORT)? {
            PortState::Taken => return Err(FunnelProblem::PortInUse),
            PortState::OursLeftover => funnel::remove_our_funnel(&cli, CLOUD_GATEWAY_PORT)?,
            PortState::Free => {}
        }
        Ok(host)
    })
    .await
    .map_err(|_| "MP_FUNNEL_CLI_FAILED:Check failed".to_owned())?
    .map_err(problem_text)?;
    state
        .security
        .validate_lease(lease)
        .map_err(super::security_error)?;

    let server = start_server(state, &host, turn.clone(), None, lease).await?;

    let dir = data_dir(state);
    let funnel = match tauri::async_runtime::spawn_blocking(move || {
        hosted_tunnel::launch_funnel(&dir, CLOUD_GATEWAY_PORT)
    })
    .await
    {
        Ok(Ok(funnel)) => funnel,
        Ok(Err(error)) => {
            server.stop();
            // The process may have added our entry before the launch failed.
            if let Some(cleanup) = FunnelCleanup::entry_only(CLOUD_GATEWAY_PORT) {
                spawn_cleanup(cleanup);
            }
            return Err(error);
        }
        Err(_) => {
            server.stop();
            if let Some(cleanup) = FunnelCleanup::entry_only(CLOUD_GATEWAY_PORT) {
                spawn_cleanup(cleanup);
            }
            return Err("MP_FUNNEL_SPAWN:Could not start Tailscale Funnel".into());
        }
    };
    if let Err(error) = finish_unlocked(state, lease) {
        discard(server, funnel);
        return Err(error);
    }
    let session_id = state.gateway_sessions.fetch_add(1, Ordering::AcqRel) + 1;
    {
        // T11: install the session only while the same local listener still
        // runs, holding `mcp` across the install (order: `mcp`, then
        // `gateway`). Local MCP stop takes the listener first and stops the
        // gateway after, so it either sees this session or makes us refuse.
        let mcp = state.mcp.lock().unwrap_or_else(|e| e.into_inner());
        let same_local = mcp
            .as_ref()
            .is_some_and(|local| local.is_active() && local.store_turn().same(&turn));
        if !same_local {
            drop(mcp);
            discard(server, funnel);
            return Err("MP_GATEWAY_LOCAL:Start local MCP first".into());
        }
        let mut slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            drop(slot);
            drop(mcp);
            discard(server, funnel);
            return Err("MP_GATEWAY_ACTIVE:Remote access is already on".into());
        }
        *slot = Some(GatewaySession {
            server: Some(server),
            tunnel: Tunnel::External(funnel),
            host: Some(host),
            helper_secret: None,
            lease,
            reach: Reach::Preparing,
            warp_warning: false,
            session_id,
            turn,
        });
    }
    watch_session(state.clone(), session_id);
    health_session(state.clone(), session_id);
    let slot = state.gateway.lock().unwrap_or_else(|e| e.into_inner());
    Ok(slot
        .as_ref()
        .map_or_else(stopped, |session| status_of(state, session)))
}

#[tauri::command]
pub(super) fn stop_cloud_gateway(state: State<'_, AppState>) -> Result<GatewayStatus, String> {
    let lease = begin_unlocked(&state)?;
    // The choice first: remote access then stays off after the next unlock.
    let forgotten = forget_choice(&state);
    stop(&state);
    finish_unlocked(&state, lease)?;
    if !forgotten {
        return Err("MP_GATEWAY_STOP:Stopped, but it may start again".to_owned());
    }
    Ok(stopped())
}

fn parse_class(value: &str) -> Result<ClientClass, String> {
    match value {
        "claude" => Ok(ClientClass::Claude),
        "gemini_app" => Ok(ClientClass::GeminiApp),
        _ => Err("MP_GATEWAY_CLIENT:Unknown app type".into()),
    }
}

fn parse_mode(value: &str) -> Result<ClientMode, String> {
    match value {
        "confidential" => Ok(ClientMode::Confidential),
        "public" => Ok(ClientMode::Public),
        _ => Err("MP_GATEWAY_CLIENT:Unknown sign-in type".into()),
    }
}

/// Registers an app. The client id and secret are returned once; only
/// hashes are stored (D2). Works whether or not the gateway is running.
#[tauri::command]
pub(super) async fn register_cloud_client(
    state: State<'_, AppState>,
    display_name: String,
    class: String,
    mode: String,
) -> Result<RegisteredCloudClient, String> {
    let class = parse_class(&class)?;
    let mode = parse_mode(&mode)?;
    let display_name = display_name.trim().to_owned();
    if display_name.is_empty() || display_name.chars().count() > 64 {
        return Err("MP_GATEWAY_CLIENT:Choose a name up to 64 characters".into());
    }
    let lease = begin_unlocked(&state)?;
    super::mcp_commands::with_owner_authority(&state, lease, move |authority, security| {
        let issued = oauth::register_cloud_client(authority, security, &display_name, class, mode)
            .map_err(|_| "MP_GATEWAY_CLIENT:Cannot register app".to_owned())?;
        APP_LIST_CHANGES.fetch_add(1, Ordering::AcqRel);
        Ok(RegisteredCloudClient {
            id: issued.record.id.clone(),
            display_name: issued.record.display_name.clone(),
            class,
            mode,
            client_id: issued.client_id().to_owned(),
            client_secret: issued.client_secret().map(str::to_owned),
        })
    })
    .await
}

#[tauri::command]
pub(super) async fn list_cloud_clients(
    state: State<'_, AppState>,
) -> Result<Vec<CloudClientView>, String> {
    let lease = begin_unlocked(&state)?;
    let core = current_oauth(&state);
    let facts = core
        .as_ref()
        .and_then(|core| core.connection_facts(&state.security).ok())
        .unwrap_or_default();
    let records =
        super::mcp_commands::with_owner_authority(&state, lease, |authority, security| {
            oauth::list_cloud_clients(authority, security)
                .map_err(|_| "MP_GATEWAY_CLIENT:Could not list apps".to_owned())
        })
        .await?;
    Ok(records
        .into_iter()
        .map(|record| CloudClientView {
            paused: core
                .as_ref()
                .is_some_and(|core| core.breaker_open(&record.id)),
            facts: facts
                .iter()
                .find(|(id, _)| *id == record.id)
                .map(|(_, f)| f.clone()),
            id: record.id,
            display_name: record.display_name,
            class: record.class,
            mode: record.mode,
            state: record.state,
        })
        .collect())
}

/// A password reset happens while locked, so the sign-out it owes is noted
/// here, outside the vault, and paid before web access next starts.
/// Owner decision, 1 January 2027: remote access left on comes back after an
/// unlock. Holds `builtin` or `external`; no file means off.
fn choice_file(state: &AppState) -> std::path::PathBuf {
    data_dir(state).join("remote-access.on")
}

/// `Some(built_in)` only for an intact file written by `remember_choice`.
fn read_choice(path: &std::path::Path) -> Option<bool> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 16 {
        return None;
    }
    match std::fs::read(path).ok()?.as_slice() {
        b"builtin" => Some(true),
        b"external" => Some(false),
        _ => None,
    }
}

fn remember_choice(state: &AppState, built_in: bool) {
    let text: &[u8] = if built_in { b"builtin" } else { b"external" };
    if std::fs::write(choice_file(state), text).is_err() {
        // Remote access works; it just will not come back by itself.
        crate::app_log::record("MP_REMOTE_SAVE_FAILED", "MP_REMOTE_ON");
    }
}

/// The owner turned remote access off, or ended it. `false` if the file stays.
pub(super) fn forget_choice(state: &AppState) -> bool {
    match std::fs::remove_file(choice_file(state)) {
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
        Ok(()) => true,
    }
}

/// Brings remote access back after an unlock when the owner left it on. Runs on
/// its own, so the unlock never waits for the network, and never fails it.
pub(super) fn restore_remote(state: AppState) {
    if read_choice(&choice_file(&state)).is_none() {
        return;
    }
    RESTORING.store(true, Ordering::Release);
    tauri::async_runtime::spawn(async move {
        let result = async {
            let lease = begin_unlocked(&state)?;
            // A password reset ends it: paid first, which also forgets it.
            settle_sign_out(&state, lease).await?;
            match read_choice(&choice_file(&state)) {
                Some(built_in) => start_gateway(&state, lease, built_in).await.map(drop),
                None => Ok(()),
            }
        }
        .await;
        // Stopped by the owner while it was starting.
        if read_choice(&choice_file(&state)).is_none() {
            stop(&state);
        }
        RESTORING.store(false, Ordering::Release);
        if result.is_err() {
            crate::app_log::record("MP_REMOTE_RESTORE_FAILED", "MP_GATEWAY_START");
        }
    });
}

pub(super) fn sign_out_marker(state: &AppState) -> std::path::PathBuf {
    data_dir(state).join("web-sign-out.pending")
}

/// Notes the debt before the password changes, so a crash cannot lose it.
/// `true` when this call created the note.
fn note_sign_out(marker: &std::path::Path) -> Result<bool, String> {
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(marker)
    {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(_) => Err("MP_GATEWAY_CLIENT:Could not sign out web apps".to_owned()),
    }
}

/// Runs a password change or reset owing a sign-out of every web app. The debt
/// is dropped only when the password certainly did not change.
pub(super) fn owing_sign_out(
    marker: &std::path::Path,
    change: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let created = note_sign_out(marker)?;
    let result = change();
    let unchanged = result
        .as_ref()
        .is_err_and(|error| !error.contains("MP_SECURITY_CHANGE_PENDING"));
    if unchanged && created {
        let _ = std::fs::remove_file(marker);
    }
    result
}

/// Pays a noted sign-out: sign-ins and the tunnel's keys.
async fn settle_sign_out(
    state: &AppState,
    lease: abadika_security::UnlockLease,
) -> Result<(), String> {
    let marker = sign_out_marker(state);
    if !marker.exists() {
        return Ok(());
    }
    forget_sign_ins(state, lease).await?;
    forget_node(state, lease).await?;
    std::fs::remove_file(marker)
        .map_err(|_| "MP_GATEWAY_CLIENT:Could not sign out web apps".to_owned())
}

/// MP-ADR-018 Amendment 3: every web app has to sign in again. Kept sign-ins
/// are deleted, and the tokens in memory with them.
pub(super) async fn forget_sign_ins(
    state: &AppState,
    lease: abadika_security::UnlockLease,
) -> Result<(), String> {
    let core = current_oauth(state);
    super::mcp_commands::with_owner_authority(state, lease, move |authority, _| {
        // Memory first: nothing issued before this stays usable.
        if let Some(core) = &core {
            core.revoke_all();
        }
        authority
            .forget_remote_sign_ins()
            .map(drop)
            .map_err(|_| "MP_GATEWAY_CLIENT:Could not sign out web apps".to_owned())
    })
    .await
}

#[tauri::command]
pub(super) async fn sign_out_web_apps(state: State<'_, AppState>) -> Result<(), String> {
    let lease = begin_unlocked(&state)?;
    forget_sign_ins(&state, lease).await?;
    // "Sign out all" also takes this computer off the built-in tunnel.
    forget_node(&state, lease).await
}

async fn forget_node(state: &AppState, lease: abadika_security::UnlockLease) -> Result<(), String> {
    *NODE_GENERATION.lock().unwrap_or_else(|e| e.into_inner()) += 1;
    forget_choice(state);
    stop(state);
    super::mcp_commands::with_owner_authority(state, lease, |authority, _| {
        authority
            .forget_remote_node()
            .map(drop)
            .map_err(|_| "MP_GATEWAY_CLIENT:Could not disconnect Tailscale".to_owned())
    })
    .await
}

/// Terminal revoke: the registration, and every token, code and pending
/// sign-in it holds, end at once.
#[tauri::command]
pub(super) async fn revoke_cloud_client(
    state: State<'_, AppState>,
    client_id: String,
) -> Result<(), String> {
    if registry::parse_state_id(&client_id).is_none() {
        return Err("MP_GATEWAY_CLIENT:Unknown app".into());
    }
    let lease = begin_unlocked(&state)?;
    let core = current_oauth(&state);
    super::mcp_commands::with_owner_authority(&state, lease, move |authority, security| {
        let revoked = match core {
            Some(core) => core.revoke_client(authority, security, &client_id),
            None => ClientAuthority::new(authority, security).revoke(&client_id),
        };
        APP_LIST_CHANGES.fetch_add(1, Ordering::AcqRel);
        revoked.map_err(|_| "MP_GATEWAY_CLIENT:Could not revoke app".to_owned())
    })
    .await
}

#[tauri::command]
pub(super) fn reset_cloud_client_pause(
    state: State<'_, AppState>,
    client_id: String,
) -> Result<bool, String> {
    let lease = begin_unlocked(&state)?;
    let reset = match current_oauth(&state) {
        Some(core) => core
            .reset_breaker(&state.security, &client_id)
            .map_err(|_| "MP_GATEWAY_CLIENT:Could not resume app".to_owned())?,
        None => false,
    };
    finish_unlocked(&state, lease)?;
    Ok(reset)
}

fn session_oauth(state: &AppState) -> Option<Arc<OAuthCore>> {
    state
        .gateway
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|session| session.server.as_ref().map(|s| s.oauth().clone()))
}

/// Sign-ins waiting for the owner (T13). No redirect URI, challenge or
/// client id is included.
#[tauri::command]
pub(super) fn list_cloud_sign_ins(
    state: State<'_, AppState>,
) -> Result<Vec<PendingRequestView>, String> {
    let lease = begin_unlocked(&state)?;
    let list = match session_oauth(&state) {
        Some(core) => core
            .pending_requests(&state.security)
            .map_err(|_| "MP_GATEWAY_SIGN_IN:Unavailable".to_owned())?,
        None => Vec::new(),
    };
    finish_unlocked(&state, lease)?;
    Ok(list)
}

#[tauri::command]
pub(super) async fn approve_cloud_sign_in(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    let lease = begin_unlocked(&state)?;
    let core = session_oauth(&state)
        .ok_or_else(|| "MP_GATEWAY_SIGN_IN:Remote access is off".to_owned())?;
    super::mcp_commands::with_owner_authority(&state, lease, move |authority, security| {
        core.approve(authority, security, &request_id)
            .map_err(|_| "MP_GATEWAY_SIGN_IN:This sign-in is no longer waiting".to_owned())
    })
    .await
}

#[tauri::command]
pub(super) fn deny_cloud_sign_in(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    let lease = begin_unlocked(&state)?;
    if let Some(core) = session_oauth(&state) {
        core.deny(&state.security, &request_id)
            .map_err(|_| "MP_GATEWAY_SIGN_IN:This sign-in is no longer waiting".to_owned())?;
    }
    finish_unlocked(&state, lease)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_intact_choice_brings_remote_access_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("remote-access.on");
        assert_eq!(read_choice(&file), None);
        std::fs::write(&file, b"builtin").unwrap();
        assert_eq!(read_choice(&file), Some(true));
        std::fs::write(&file, b"external").unwrap();
        assert_eq!(read_choice(&file), Some(false));
        std::fs::write(&file, b"built").unwrap();
        assert_eq!(read_choice(&file), None);
    }

    #[test]
    fn a_password_change_keeps_owing_the_sign_out_unless_it_did_not_happen() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("web-sign-out.pending");
        let wrong = || Err("MP_SECURITY_WRONG_SECRET:no".to_owned());
        assert!(owing_sign_out(&marker, wrong).is_err());
        assert!(!marker.exists(), "a typo signs nobody out");
        let pending = || Err("MP_SECURITY_CHANGE_PENDING:later".to_owned());
        assert!(owing_sign_out(&marker, pending).is_err());
        assert!(marker.exists(), "a decided change still owes it");
        assert!(owing_sign_out(&marker, wrong).is_err());
        assert!(marker.exists(), "an earlier debt is not dropped");
        std::fs::remove_file(&marker).unwrap();
        owing_sign_out(&marker, || Ok(())).unwrap();
        assert!(marker.exists());
    }
}
