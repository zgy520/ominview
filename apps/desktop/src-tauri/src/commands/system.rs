use crate::shell::{launch_external_url, launch_reveal_in_file_manager};
use crate::state::{cleanup_attachment_temp_dirs, spawn_engine, AppState, SNAPSHOT_OVERLAY_LABEL};
use omniview_core::{AdSlotConfig, AppError, EntitlementStatus};
use omniview_engine::PluginStatus;
use omniview_vfs::uri_from_local_path;
use std::sync::atomic::Ordering;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub(crate) async fn plugin_status(
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<PluginStatus, AppError> {
    spawn_engine(&state, move |engine| Ok(engine.plugin_status(&plugin_id))).await
}

#[tauri::command]
pub(crate) async fn plugin_install(
    state: State<'_, AppState>,
    plugin_id: String,
    local_source_uri: Option<String>,
) -> Result<PluginStatus, AppError> {
    spawn_engine(&state, move |engine| {
        engine.plugin_install(&plugin_id, local_source_uri.as_deref())
    })
    .await
}

#[tauri::command]
pub(crate) fn entitlement_status(state: State<'_, AppState>) -> EntitlementStatus {
    state.engine.entitlement_status()
}

#[tauri::command]
pub(crate) async fn entitlement_apply_token(
    state: State<'_, AppState>,
    token_json: String,
) -> Result<EntitlementStatus, AppError> {
    spawn_engine(&state, move |engine| {
        engine.entitlement_apply_token(&token_json)
    })
    .await
}

#[tauri::command]
pub(crate) async fn entitlement_clear_token(
    state: State<'_, AppState>,
) -> Result<EntitlementStatus, AppError> {
    spawn_engine(&state, move |engine| engine.entitlement_clear_token()).await
}

#[tauri::command]
pub(crate) async fn prefs_get(
    state: State<'_, AppState>,
    key: String,
) -> Result<Option<serde_json::Value>, AppError> {
    spawn_engine(&state, move |engine| engine.prefs_get(&key)).await
}

#[tauri::command]
pub(crate) async fn prefs_set(
    state: State<'_, AppState>,
    key: String,
    value: serde_json::Value,
) -> Result<(), AppError> {
    spawn_engine(&state, move |engine| engine.prefs_set(&key, value)).await
}

#[tauri::command]
pub(crate) fn ad_slot_config(state: State<'_, AppState>) -> AdSlotConfig {
    state.engine.ad_slot_config()
}

/// OS boundary file picker: returns canonical `ResourceUri`, never exposing raw OS paths to UI.
#[tauri::command]
pub(crate) async fn pick_file_uri(app: tauri::AppHandle) -> Result<Option<String>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().blocking_pick_file();
        match picked {
            Some(file_path) => {
                let os_path = file_path
                    .into_path()
                    .map_err(|e| AppError::internal(format!("dialog path: {e}")))?;
                let uri = uri_from_local_path(&os_path)?;
                Ok(Some(uri.as_str().to_string()))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

/// Multi-file OS picker: returns normalized `ResourceUri`s without leaking OS paths.
#[tauri::command]
pub(crate) async fn pick_file_uris(app: tauri::AppHandle) -> Result<Vec<String>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().blocking_pick_files();
        let mut uris = Vec::new();
        if let Some(files) = picked {
            for file_path in files {
                if let Ok(os_path) = file_path.into_path() {
                    if let Ok(uri) = uri_from_local_path(&os_path) {
                        uris.push(uri.as_str().to_string());
                    }
                }
            }
        }
        Ok(uris)
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

/// Returns and consumes the initial file URI passed via CLI / OS "Open with", if any.
#[tauri::command]
pub(crate) fn take_launch_file_uri(state: State<'_, AppState>) -> Option<String> {
    state
        .launch_uri
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take()
}

/// Opens validated external `http`/`https`/`mailto` URLs in the system default browser/handler.
#[tauri::command]
pub(crate) async fn open_external_url(url: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || launch_external_url(&url))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

/// Reveals a `file://` resource in the OS file manager, selecting the file when present.
#[tauri::command]
pub(crate) async fn reveal_in_file_manager(uri: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || launch_reveal_in_file_manager(&uri))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[tauri::command]
pub(crate) fn window_minimize(window: tauri::Window) -> Result<(), AppError> {
    window
        .minimize()
        .map_err(|e| AppError::internal(format!("window minimize: {e}")))
}

#[tauri::command]
pub(crate) fn window_toggle_maximize(window: tauri::Window) -> Result<bool, AppError> {
    let is_max = window
        .is_maximized()
        .map_err(|e| AppError::internal(format!("window state: {e}")))?;
    if is_max {
        window
            .unmaximize()
            .map_err(|e| AppError::internal(format!("window unmaximize: {e}")))?;
        Ok(false)
    } else {
        window
            .maximize()
            .map_err(|e| AppError::internal(format!("window maximize: {e}")))?;
        Ok(true)
    }
}

#[tauri::command]
pub(crate) fn window_close(window: tauri::Window) -> Result<(), AppError> {
    let state = window.state::<AppState>();
    cleanup_attachment_temp_dirs(&state, None);
    state.allow_close.store(true, Ordering::SeqCst);
    state.hotkey_manager.shutdown();
    if let Some(overlay) = window
        .app_handle()
        .get_webview_window(SNAPSHOT_OVERLAY_LABEL)
    {
        let _ = overlay.destroy();
    }
    window
        .close()
        .map_err(|e| AppError::internal(format!("window close: {e}")))
}
