//! MP-4F: owner-opted-in, bounded document refresh schedule.
//! A root is polled only after the owner explicitly indexes it. No boot scans,
//! implicit client grants, persistent background work, or MCP exposure.
use crate::AppState;
use abadika_index::{documents::DocumentIndexReport, IndexError};
use abadika_security::UnlockLease;
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::Duration,
};

const MAX_ACTIVE_ROOTS: usize = 16;
const POLL_PERIOD: Duration = Duration::from_secs(300);

struct Worker {
    active: Arc<AtomicBool>,
    thread: thread::Thread,
}

/// Coordinates one in-flight scan per root so a second start joins the first (WP50a).
pub(crate) struct ActiveScan {
    result: Mutex<Option<Result<DocumentIndexReport, String>>>,
    done: Condvar,
}

impl ActiveScan {
    fn new() -> Self {
        Self {
            result: Mutex::new(None),
            done: Condvar::new(),
        }
    }

    fn complete(&self, outcome: Result<DocumentIndexReport, String>) {
        let mut slot = self.result.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() {
            *slot = Some(outcome);
            self.done.notify_all();
        }
    }

    pub(crate) fn wait(&self) -> Result<DocumentIndexReport, String> {
        let mut slot = self.result.lock().unwrap_or_else(|e| e.into_inner());
        while slot.is_none() {
            slot = self.done.wait(slot).unwrap_or_else(|e| e.into_inner());
        }
        slot.clone()
            .unwrap_or_else(|| Err("MP_INDEX_WORKER_FAILED".to_owned()))
    }
}

pub(crate) enum ScanSlot<'a> {
    Owner(ScanGuard<'a>),
    Join(Arc<ActiveScan>),
}

pub(crate) struct ScanGuard<'a> {
    registry: &'a DocumentRefreshRegistry,
    root_id: String,
    scan: Arc<ActiveScan>,
    finished: bool,
}

impl ScanGuard<'_> {
    pub(crate) fn finish(mut self, outcome: Result<DocumentIndexReport, String>) {
        self.registry.remove_scan(&self.root_id, &self.scan);
        self.scan.complete(outcome);
        self.finished = true;
    }
}

impl Drop for ScanGuard<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.registry.remove_scan(&self.root_id, &self.scan);
            self.scan.complete(Err("MP_INDEX_WORKER_FAILED".to_owned()));
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub(crate) struct DocumentRootStatusResponse {
    pub(crate) root_id: String,
    pub(crate) state: String,
    pub(crate) indexed_files: usize,
    pub(crate) skipped_files: usize,
    pub(crate) finished_at_ms: Option<i64>,
    pub(crate) watch_state: &'static str,
}

#[derive(Default)]
pub(crate) struct DocumentRefreshRegistry {
    workers: Mutex<BTreeMap<String, Worker>>,
    paused: Mutex<BTreeSet<String>>,
    scans: Mutex<BTreeMap<String, Arc<ActiveScan>>>,
}

impl DocumentRefreshRegistry {
    pub(crate) fn begin_or_join<'a>(&'a self, root_id: &str) -> ScanSlot<'a> {
        let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = scans.get(root_id) {
            return ScanSlot::Join(existing.clone());
        }
        let scan = Arc::new(ActiveScan::new());
        scans.insert(root_id.to_owned(), scan.clone());
        ScanSlot::Owner(ScanGuard {
            registry: self,
            root_id: root_id.to_owned(),
            scan,
            finished: false,
        })
    }

    fn try_begin_poll<'a>(&'a self, root_id: &str) -> Option<ScanGuard<'a>> {
        let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
        if scans.contains_key(root_id) {
            return None;
        }
        let scan = Arc::new(ActiveScan::new());
        scans.insert(root_id.to_owned(), scan.clone());
        Some(ScanGuard {
            registry: self,
            root_id: root_id.to_owned(),
            scan,
            finished: false,
        })
    }

    fn remove_scan(&self, root_id: &str, scan: &Arc<ActiveScan>) {
        let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
        if scans
            .get(root_id)
            .is_some_and(|existing| Arc::ptr_eq(existing, scan))
        {
            scans.remove(root_id);
        }
    }

    pub(crate) fn is_indexing(&self, root_id: &str) -> bool {
        self.scans
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(root_id)
    }

    pub(crate) fn watch_state(&self, root_id: &str) -> &'static str {
        if self
            .workers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(root_id)
        {
            "checking"
        } else if self
            .paused
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(root_id)
        {
            "paused"
        } else {
            "off"
        }
    }

    pub(crate) fn activate(
        self: &Arc<Self>,
        app: &AppState,
        root_id: &str,
        lease: UnlockLease,
    ) -> bool {
        self.paused
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(root_id);
        let mut workers = self.workers.lock().unwrap_or_else(|e| e.into_inner());
        if workers.contains_key(root_id) {
            return true;
        }
        if workers.len() >= MAX_ACTIVE_ROOTS {
            return false;
        }
        let token = Arc::new(AtomicBool::new(true));
        let active = token.clone();
        let id = root_id.to_owned();
        let state_path = app.state_path.clone();
        let index_path = app.index_path.with_file_name("document-index.sqlite3");
        let vault = crate::owner_vault(app);
        let security = app.security.clone();
        let ready = app.authority_ready.clone();
        let registry = self.clone();

        let spawned = thread::Builder::new()
            .name("mp-document-refresh".into())
            .spawn(move || {
                loop {
                    thread::park_timeout(POLL_PERIOD);
                    if !active.load(Ordering::Acquire)
                        || !ready.load(Ordering::Acquire)
                        || security.validate_lease(lease).is_err()
                    {
                        break;
                    }
                    // Failure leaves the previous published generation intact.
                    // Search independently verifies every candidate against native
                    // bytes; a failed/incomplete refresh cannot expose stale data.
                    let Some(guard) = registry.try_begin_poll(&id) else {
                        continue;
                    };
                    let attempt = (|| -> Result<DocumentIndexReport, IndexError> {
                        let authority = crate::open_owner_state(&vault, &state_path)?;
                        let index = crate::open_owner_document_index(&vault, &index_path)?;
                        let result = index.refresh_root(&authority, &id, || {
                            if !active.load(Ordering::Acquire)
                                || !ready.load(Ordering::Acquire)
                                || security.validate_lease(lease).is_err()
                            {
                                Err(IndexError::Revoked)
                            } else {
                                Ok(())
                            }
                        });
                        if let Err(err) = &result {
                            if !matches!(
                                err,
                                IndexError::Revoked
                                    | IndexError::State(abadika_state::StateError::DocumentDenied)
                            ) {
                                let _ = index.record_root_failure(&authority, &id);
                            }
                        }
                        result
                    })();
                    let is_err = attempt.is_err();
                    guard.finish(attempt.map_err(|e| format!("{}:{}", e.code(), e)));
                    if is_err {
                        if !active.load(Ordering::Acquire)
                            || !ready.load(Ordering::Acquire)
                            || security.validate_lease(lease).is_err()
                            || crate::open_owner_state(&vault, &state_path)
                                .and_then(|s| s.document_root(&id).map_err(IndexError::from))
                                .ok()
                                .flatten()
                                .is_none_or(|r| !r.is_approved())
                        {
                            break;
                        }
                    }
                }
                // An older worker must not erase a newly registered successor.
                registry.deactivate_matching(&id, &active);
            });
        match spawned {
            Ok(handle) => {
                workers.insert(
                    root_id.to_owned(),
                    Worker {
                        active: token,
                        thread: handle.thread().clone(),
                    },
                );
                true
            }
            Err(_) => false,
        }
    }

    fn deactivate_matching(&self, root_id: &str, token: &Arc<AtomicBool>) {
        let mut workers = self.workers.lock().unwrap_or_else(|e| e.into_inner());
        if workers
            .get(root_id)
            .is_some_and(|w| Arc::ptr_eq(&w.active, token))
        {
            workers.remove(root_id);
        }
    }

    pub(crate) fn deactivate(&self, root_id: &str) {
        self.paused
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(root_id.to_owned());
        if let Some(worker) = self
            .workers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(root_id)
        {
            worker.active.store(false, Ordering::Release);
            worker.thread.unpark();
        }
    }

    pub(crate) fn forget_root(&self, root_id: &str) {
        self.paused
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(root_id);
        if let Some(worker) = self
            .workers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(root_id)
        {
            worker.active.store(false, Ordering::Release);
            worker.thread.unpark();
        }
    }

    pub(crate) fn deactivate_all(&self) {
        let mut workers = self.workers.lock().unwrap_or_else(|e| e.into_inner());
        for worker in workers.values() {
            worker.active.store(false, Ordering::Release);
            worker.thread.unpark();
        }
        workers.clear();
        self.paused
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }
}

/// WP50a: one read command giving every non-revoked root's persisted index
/// status plus live indexing and watch state. Locked: returns nothing.
#[tauri::command]
pub(super) async fn list_document_root_statuses(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<DocumentRootStatusResponse>, String> {
    let lease = crate::begin_unlocked(&state)?;
    let state_path = state.state_path.clone();
    let index_path = state.index_path.with_file_name("document-index.sqlite3");
    let vault = crate::owner_vault(&state);
    let registry = state.document_refresh.clone();
    let rows = tauri::async_runtime::spawn_blocking(move || {
        let authority = crate::open_owner_state(&vault, &state_path)
            .map_err(|e| format!("{}:{}", e.code(), e))?;
        let roots = authority
            .list_document_roots()
            .map_err(|e| format!("{}:{}", e.code(), e))?;
        let mut stored = BTreeMap::new();
        if index_path.exists() {
            let projection = crate::open_owner_document_index(&vault, &index_path)
                .map_err(|e| format!("{}:{}", e.code(), e))?;
            let list = projection
                .list_root_statuses()
                .map_err(|e| format!("{}:{}", e.code(), e))?;
            for row in list {
                stored.insert(row.root_id.clone(), row);
            }
        }
        let mut out = Vec::new();
        for root in roots {
            if !root.is_approved() {
                continue;
            }
            let indexing = registry.is_indexing(&root.id);
            let watch_state = registry.watch_state(&root.id);
            let row = stored.remove(&root.id);
            let (mut state_label, indexed_files, skipped_files, finished_at_ms) = match row {
                Some(found) => (
                    found.state,
                    found.indexed_files,
                    found.skipped_files,
                    found.finished_at_ms,
                ),
                None => ("never".to_owned(), 0, 0, None),
            };
            if indexing {
                state_label = "indexing".to_owned();
            }
            out.push(DocumentRootStatusResponse {
                root_id: root.id,
                state: state_label,
                indexed_files,
                skipped_files,
                finished_at_ms,
                watch_state,
            });
        }
        Ok::<_, String>(out)
    })
    .await
    .map_err(|e| e.to_string())??;
    crate::finish_unlocked(&state, lease)?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_registry_is_safe_to_cancel_repeatedly() {
        let registry = DocumentRefreshRegistry::default();
        registry.deactivate("root:v1:unknown");
        registry.deactivate_all();
        registry.deactivate_all();
        assert!(registry.workers.lock().unwrap().is_empty());
    }

    #[test]
    fn old_worker_cannot_remove_successor_after_replacement() {
        let registry = DocumentRefreshRegistry::default();
        let root = "root:v1:fixture";
        let old = Arc::new(AtomicBool::new(true));
        let new = Arc::new(AtomicBool::new(true));
        let current = thread::current();
        registry.workers.lock().unwrap().insert(
            root.into(),
            Worker {
                active: new.clone(),
                thread: current,
            },
        );
        registry.deactivate_matching(root, &old);
        assert!(registry.workers.lock().unwrap().contains_key(root));
        registry.deactivate(root);
        assert!(!new.load(Ordering::Acquire));
    }

    #[test]
    fn second_start_joins_first_scan_and_pause_clears_on_lock() {
        let registry = Arc::new(DocumentRefreshRegistry::default());
        let root = "root:v1:join";

        let slot1 = registry.begin_or_join(root);
        let guard = match slot1 {
            ScanSlot::Owner(guard) => guard,
            ScanSlot::Join(_) => panic!("first caller must own the scan"),
        };
        assert!(registry.is_indexing(root));
        assert!(registry.try_begin_poll(root).is_none());

        let slot2 = registry.begin_or_join(root);
        let waiter = match slot2 {
            ScanSlot::Join(scan) => scan,
            ScanSlot::Owner(_) => panic!("second caller must join"),
        };
        let handle = thread::spawn(move || waiter.wait());

        let report = DocumentIndexReport {
            root_id: root.to_owned(),
            scanned_files: 5,
            indexed_files: 4,
            skipped_files: 1,
            indexed_chunks: 10,
            generation: 1,
            skip_breakdown: Default::default(),
        };
        guard.finish(Ok(report.clone()));
        assert_eq!(handle.join().unwrap().unwrap(), report);
        assert!(!registry.is_indexing(root));

        assert_eq!(registry.watch_state(root), "off");
        registry.deactivate(root);
        assert_eq!(registry.watch_state(root), "paused");
        registry.deactivate_all();
        assert_eq!(registry.watch_state(root), "off");
    }
}
