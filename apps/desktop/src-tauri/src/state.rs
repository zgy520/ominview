use crate::hotkey::GlobalHotkeyManager;
use omniview_core::AppError;
use omniview_engine::OmniViewEngine;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};
use tauri::State;

pub(crate) const SNAPSHOT_OVERLAY_LABEL: &str = "snapshot-overlay";
pub(crate) const SNAPSHOT_HOTKEY_PREF_KEY: &str = "snapshot_global_hotkey";

pub(crate) struct PendingScreenSnapshot {
    pub(crate) payload: Vec<u8>,
}

pub(crate) struct AppState {
    pub(crate) engine: Arc<OmniViewEngine>,
    pub(crate) launch_uri: Mutex<Option<String>>,
    pub(crate) allow_close: AtomicBool,
    pub(crate) attachment_temp_dirs: Mutex<HashMap<u64, Vec<PathBuf>>>,
    pub(crate) pending_screen_snapshot: Mutex<Option<PendingScreenSnapshot>>,
    pub(crate) snapshot_overlay_bounds: Mutex<Option<(i32, i32, u32, u32)>>,
    pub(crate) snapshot_overlay_active: AtomicBool,
    pub(crate) snapshot_seq: AtomicU64,
    pub(crate) hotkey_manager: Arc<GlobalHotkeyManager>,
}

pub(crate) fn cleanup_attachment_temp_dirs(state: &AppState, doc_id: Option<u64>) {
    let dirs: Vec<PathBuf> = {
        let mut guard = state
            .attachment_temp_dirs
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        match doc_id {
            Some(id) => guard.remove(&id).unwrap_or_default(),
            None => guard.drain().flat_map(|(_, v)| v).collect(),
        }
    };
    for dir in dirs {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

pub(crate) async fn spawn_engine<T, F>(state: &State<'_, AppState>, f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce(&OmniViewEngine) -> Result<T, AppError> + Send + 'static,
{
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || f(&engine))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}
