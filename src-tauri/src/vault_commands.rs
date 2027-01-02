//! Owner-local MP-9B recovery ceremony for *new synthetic/empty installs*.
//! This does not enable legacy archive, native capture or plaintext fallback.
//! No remote MCP endpoints call these commands.
use super::AppState;
use abadika_security::vault::RecoverySecret;
use abadika_security::{vault_first_run::FirstRunJournal, SecurityError};
use abadika_state::vault_bootstrap::PreparedFirstRunVault;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use zeroize::Zeroizing;

pub(super) type PendingVault = Arc<Mutex<Option<PreparedFirstRunVault>>>;

/// Engine-owned status for the single online backup job (WP50b).
/// Only the new folder's name and a stable `MP_*` error code are ever stored.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(crate) enum BackupStatus {
    Idle,
    Running {
        name: String,
        seq: u64,
    },
    Succeeded {
        name: String,
        finished_at: u64,
        seq: u64,
    },
    Failed {
        error_code: String,
        finished_at: u64,
        seq: u64,
    },
}

struct BackupRecord {
    status: BackupStatus,
    next_seq: u64,
}

pub(crate) struct BackupState {
    inner: Mutex<BackupRecord>,
}

/// One vault backup may run per process.
pub(crate) static BACKUP: BackupState = BackupState::new();

impl BackupState {
    const fn new() -> Self {
        Self {
            inner: Mutex::new(BackupRecord {
                status: BackupStatus::Idle,
                next_seq: 1,
            }),
        }
    }

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs())
    }

    fn try_begin(&self, name: &str) -> Option<u64> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(guard.status, BackupStatus::Running { .. }) {
            return None;
        }
        let seq = guard.next_seq;
        guard.next_seq = guard.next_seq.saturating_add(1);
        guard.status = BackupStatus::Running {
            name: name.to_owned(),
            seq,
        };
        Some(seq)
    }

    fn finish_ok(&self, seq: u64, name: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(guard.status, BackupStatus::Running { seq: current, .. } if current == seq) {
            guard.status = BackupStatus::Succeeded {
                name: name.to_owned(),
                finished_at: Self::now_secs(),
                seq,
            };
        }
    }

    fn finish_err(&self, seq: u64, error: &str) {
        let code = stable_backup_error_code(error);
        crate::app_log::record("MP_BACKUP_FAILED", &code);
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(guard.status, BackupStatus::Running { seq: current, .. } if current == seq) {
            guard.status = BackupStatus::Failed {
                error_code: code,
                finished_at: Self::now_secs(),
                seq,
            };
        }
    }

    fn snapshot(&self) -> BackupStatus {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .status
            .clone()
    }

    fn acknowledge(&self, seq: u64) -> BackupStatus {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match &guard.status {
            BackupStatus::Succeeded { seq: current, .. }
            | BackupStatus::Failed { seq: current, .. }
                if *current == seq =>
            {
                guard.status = BackupStatus::Idle;
            }
            _ => {}
        }
        guard.status.clone()
    }
}

struct BackupGuard<'a> {
    state: &'a BackupState,
    seq: u64,
    finished: bool,
}

impl Drop for BackupGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.state
                .finish_err(self.seq, "MP_VAULT_BACKUP_WORKER_FAILED");
        }
    }
}

fn backup_folder_name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn stable_backup_error_code(message: &str) -> String {
    let head = message.split(':').next().unwrap_or_default();
    if head.starts_with("MP_")
        && head.len() <= 64
        && head
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    {
        head.to_owned()
    } else {
        "MP_BACKUP_FAILED".to_owned()
    }
}

#[tauri::command]
pub(super) async fn begin_vault_setup(
    state: State<'_, AppState>,
    secret: String,
) -> Result<String, String> {
    if state.store.is_some() {
        return Err("MP_VAULT_LEGACY_MIGRATION_REQUIRED".into());
    }
    let security = state.security.clone();
    let pending = state.pending_vault.clone();
    let vault_root = state.vault_root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let secret = Zeroizing::new(secret);
        let mut slot = pending.lock().unwrap_or_else(|error| error.into_inner());
        if slot.is_some() {
            return Err("MP_VAULT_CEREMONY_ALREADY_ACTIVE".to_owned());
        }
        if vault_root.exists() {
            return Err("MP_VAULT_EXISTS:never overwrite an existing vault".to_owned());
        }
        // A durable authenticated intent MUST precede the verifier. Otherwise
        // a crash creates an indistinguishable orphan verifier and missing vault.
        let configured = security.status().configured;
        // Checked before anything is written, so a short password cannot
        // leave an intent that only it could resume.
        if !configured && secret.chars().count() < abadika_security::MIN_NEW_SECRET_CHARS {
            return Err(super::security_error(SecurityError::WeakSecret));
        }
        if configured {
            security
                .unlock(secret.as_bytes())
                .map_err(|error| format!("{}:{}", error.code(), error))?;
        }
        if let Err(error) =
            FirstRunJournal::ensure_start(&vault_root, secret.as_bytes(), configured)
        {
            security.lock();
            return Err(format!("{}:{}", error.code(), error));
        }
        if !configured {
            if let Err(error) = security.initialize(secret.as_bytes()) {
                security.lock();
                return Err(format!("{}:{}", error.code(), error));
            }
        }
        let lease = security
            .require_unlocked()
            .map_err(|error| format!("{}:{}", error.code(), error))?;
        let prepared = match PreparedFirstRunVault::prepare(
            &vault_root,
            &security,
            lease,
            secret.as_bytes(),
        ) {
            Ok(prepared) => prepared,
            Err(error) => {
                security.lock();
                return Err(format!("{}:{}", error.code(), error));
            }
        };
        let display_only = prepared.recovery_code();
        *slot = Some(prepared);
        Ok(display_only.as_str().to_owned())
    })
    .await
    .map_err(|_| "MP_VAULT_SETUP_WORKER_FAILED".to_owned())?
}

#[tauri::command]
pub(super) fn resume_vault_setup(state: State<'_, AppState>) -> Result<String, String> {
    state
        .security
        .require_unlocked()
        .map_err(|error| format!("{}:{}", error.code(), error))?;
    let guard = state
        .pending_vault
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let prepared = guard
        .as_ref()
        .ok_or_else(|| "MP_VAULT_CEREMONY_NOT_STARTED".to_owned())?;
    Ok(prepared.recovery_code().as_str().to_owned())
}

#[tauri::command]
pub(super) async fn confirm_vault_setup(
    state: State<'_, AppState>,
    code: String,
) -> Result<(), String> {
    let security = state.security.clone();
    let pending = state.pending_vault.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let code = Zeroizing::new(code);
        let mut slot = pending.lock().unwrap_or_else(|error| error.into_inner());
        let setup = slot
            .as_ref()
            .ok_or_else(|| "MP_VAULT_CEREMONY_NOT_STARTED".to_owned())?;
        let lease = security
            .require_unlocked()
            .map_err(|error| format!("{}:{}", error.code(), error))?;
        // Wrong code leaves the in-memory proposal intact. Successful
        // publication clears the secret by dropping PreparedFirstRunVault.
        setup
            .confirm_and_provision(code.as_str(), &security, lease)
            .map_err(|error| format!("{}:{}", error.code(), error))?;
        slot.take();
        // Until *all* production adapters are ported to the keyed vault,
        // never signal authority_ready or allow legacy archive access.
        security.lock();
        Ok(())
    })
    .await
    .map_err(|_| "MP_VAULT_SETUP_WORKER_FAILED".to_owned())?
}

/// Forgotten password, or this vault moved to another computer: the offline
/// recovery code sets a new password. Locked gate only; it does not unlock.
#[tauri::command]
pub(super) async fn reset_password_with_recovery(
    state: State<'_, AppState>,
    code: String,
    new_password: String,
) -> Result<(), String> {
    let code = Zeroizing::new(code);
    let new_password = Zeroizing::new(new_password);
    if state.store.is_some() {
        return Err("MP_VAULT_LEGACY_MIGRATION_REQUIRED".into());
    }
    let security = state.security.clone();
    let owner_unlock_gate = state.owner_unlock_gate.clone();
    let root = state.vault_root.clone();
    let holder = state.vault.clone();
    let native_capture = state.native_capture.clone();
    // MP-ADR-018 Amendment 3: a reset also ends web sign-ins and the tunnel.
    let sign_out = super::cloud_gateway::sign_out_marker(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let _attempt = owner_unlock_gate
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if !security.status().locked || super::owner_session_present(&native_capture, &holder) {
            return Err("MP_VAULT_IPC_SESSION_ALREADY_PRESENT".to_owned());
        }
        let recovery = RecoverySecret::from_export_code(code.as_str())
            .map_err(|_| "MP_VAULT_RECOVERY_CODE".to_owned())?;
        super::cloud_gateway::owing_sign_out(&sign_out, || {
            security
                .reset_password_with_recovery(&recovery, new_password.as_bytes(), &root)
                .map_err(super::security_error)
        })
    })
    .await
    .map_err(|_| "MP_VAULT_RECOVERY_WORKER_FAILED".to_owned())?
}

/// Change the password from Settings. The session stays open.
#[tauri::command]
pub(super) async fn change_password(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<(), String> {
    let current = Zeroizing::new(current_password);
    let new = Zeroizing::new(new_password);
    let lease = super::begin_unlocked(&state)?;
    // MP-ADR-018 Amendment 3: a password change ends every web sign-in. The
    // debt is noted first, so a change can never leave an old sign-in behind.
    let sign_out = super::cloud_gateway::sign_out_marker(&state);
    let note = sign_out.clone();
    let security = state.security.clone();
    let owner_unlock_gate = state.owner_unlock_gate.clone();
    // An older, unencrypted profile has only the password check.
    let root = state.store.is_none().then(|| state.vault_root.clone());
    let changed = tauri::async_runtime::spawn_blocking(move || {
        let _attempt = owner_unlock_gate
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // MP_SECURITY_CHANGE_PENDING: decided, finished at the next unlock.
        super::cloud_gateway::owing_sign_out(&note, || {
            security
                .change_password(lease, current.as_bytes(), new.as_bytes(), root.as_deref())
                .map_err(super::security_error)
        })
    })
    .await
    .map_err(|_| "MP_VAULT_PASSWORD_WORKER_FAILED".to_owned())?;
    // If this fails the note stays, and web access pays it before starting.
    if changed.is_ok()
        && super::cloud_gateway::forget_sign_ins(&state, lease)
            .await
            .is_ok()
    {
        let _ = std::fs::remove_file(&sign_out);
    }
    changed
}

#[tauri::command]
pub(super) async fn create_vault_online_backup(
    state: State<'_, AppState>,
    destination: String,
    generation: u64,
) -> Result<abadika_security::vault_backup::BackupMetadata, String> {
    if state.store.is_some() {
        return Err("MP_VAULT_ENCRYPTED_OWNER_ONLY".into());
    }
    if generation == 0 {
        return Err("MP_VAULT_INVALID_GENERATION".into());
    }
    let path = std::path::PathBuf::from(destination);
    if !path.is_absolute() {
        return Err("MP_VAULT_BACKUP_ABSOLUTE_DESTINATION_REQUIRED".into());
    }
    let lease = super::begin_unlocked(&state)?;
    let adapter = state
        .vault
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone()
        .ok_or_else(|| "MP_VAULT_NOT_READY".to_owned())?;
    let name = backup_folder_name(&path);
    let seq = BACKUP
        .try_begin(&name)
        .ok_or_else(|| "MP_VAULT_BACKUP_ALREADY_RUNNING".to_owned())?;
    let mut guard = BackupGuard {
        state: &BACKUP,
        seq,
        finished: false,
    };
    let security = state.security.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _busy = super::auto_lock::hold_idle_lock();
        security
            .validate_lease(lease)
            .map_err(|error| format!("{}:{}", error.code(), error))?;
        adapter
            .online_backup(&path, generation)
            .map_err(|error| format!("{}:{}", error.code(), error))
    })
    .await
    .map_err(|_| "MP_VAULT_BACKUP_WORKER_FAILED".to_owned())
    .and_then(|inner| inner);
    let metadata = match result {
        Ok(metadata) => metadata,
        Err(error) => {
            BACKUP.finish_err(seq, &error);
            guard.finished = true;
            return Err(error);
        }
    };
    if let Err(error) = super::finish_unlocked(&state, lease) {
        BACKUP.finish_err(seq, &error);
        guard.finished = true;
        return Err(error);
    }
    BACKUP.finish_ok(seq, &name);
    guard.finished = true;
    Ok(metadata)
}

#[tauri::command]
pub(super) fn get_vault_backup_status(state: State<'_, AppState>) -> Result<BackupStatus, String> {
    let lease = super::begin_unlocked(&state)?;
    let status = BACKUP.snapshot();
    super::finish_unlocked(&state, lease)?;
    Ok(status)
}

#[tauri::command]
pub(super) fn acknowledge_vault_backup_status(
    state: State<'_, AppState>,
    seq: u64,
) -> Result<BackupStatus, String> {
    let lease = super::begin_unlocked(&state)?;
    let status = BACKUP.acknowledge(seq);
    super::finish_unlocked(&state, lease)?;
    Ok(status)
}

#[tauri::command]
pub(super) fn cancel_vault_setup(state: State<'_, AppState>) -> Result<(), String> {
    state
        .pending_vault
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take();
    // MP-9C: any lease revocation reachable during a live vault session is
    // serialized with in-flight owner forget commits via the Lock gate.
    let _lock_authority = state
        .document_authority_gate
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    state.security.lock();
    Ok(())
}

#[cfg(test)]
mod backup_state_tests {
    use super::*;

    #[test]
    fn second_backup_is_rejected_while_running_and_outcome_persists_until_acknowledged() {
        let state = BackupState::new();
        assert_eq!(state.snapshot(), BackupStatus::Idle);

        let seq1 = state.try_begin("Abadika backup 1").unwrap();
        assert!(state.try_begin("Abadika backup 2").is_none());
        assert_eq!(
            state.snapshot(),
            BackupStatus::Running {
                name: "Abadika backup 1".to_owned(),
                seq: seq1,
            }
        );

        state.finish_err(seq1, "MP_BACKUP_IO:C:\\Users\\secret\\folder");
        assert!(matches!(
            state.snapshot(),
            BackupStatus::Failed {
                ref error_code,
                seq,
                ..
            } if error_code == "MP_BACKUP_IO" && seq == seq1
        ));

        // Wrong seq does not clear the failure.
        assert!(matches!(
            state.acknowledge(seq1 + 99),
            BackupStatus::Failed { .. }
        ));
        assert_eq!(state.acknowledge(seq1), BackupStatus::Idle);

        let seq2 = state.try_begin("Abadika backup 3").unwrap();
        assert_ne!(seq2, seq1);
        state.finish_ok(seq2, "Abadika backup 3");
        assert!(matches!(
            state.snapshot(),
            BackupStatus::Succeeded {
                ref name,
                seq,
                ..
            } if name == "Abadika backup 3" && seq == seq2
        ));
        assert_eq!(state.acknowledge(seq1), state.snapshot());
        assert_eq!(state.acknowledge(seq2), BackupStatus::Idle);
    }

    #[test]
    fn drop_guard_marks_failed_and_strips_raw_paths() {
        let state = BackupState::new();
        let seq = state.try_begin("Abadika backup drop").unwrap();
        {
            let _guard = BackupGuard {
                state: &state,
                seq,
                finished: false,
            };
        }
        assert!(matches!(
            state.snapshot(),
            BackupStatus::Failed {
                ref error_code,
                seq: found,
                ..
            } if error_code == "MP_VAULT_BACKUP_WORKER_FAILED" && found == seq
        ));
        assert_eq!(
            stable_backup_error_code("C:\\Users\\someone\\secret"),
            "MP_BACKUP_FAILED"
        );
        assert_eq!(
            stable_backup_error_code("MP_UI_SESSION_EXPIRED:details here"),
            "MP_UI_SESSION_EXPIRED"
        );
        assert_eq!(
            backup_folder_name(std::path::Path::new("C:\\Users\\someone\\Abadika backup 1")),
            "Abadika backup 1"
        );
    }
}
