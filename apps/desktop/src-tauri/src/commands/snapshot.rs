use crate::hotkey::GlobalHotkeyStatus;
use crate::snapshot;
use crate::state::{
    AppState, PendingScreenSnapshot, SNAPSHOT_HOTKEY_PREF_KEY, SNAPSHOT_OVERLAY_LABEL,
};
use omniview_core::AppError;
use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

pub(crate) fn launch_system_snapshot_overlay(app: &tauri::AppHandle) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    if state
        .snapshot_overlay_active
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        if let Some(win) = app.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
            if win.is_visible().unwrap_or(false) {
                let _ = win.set_focus();
                return Ok(());
            }
        }
        // Stale active flag (e.g. window was destroyed externally); recover cleanly.
        state.snapshot_overlay_active.store(true, Ordering::SeqCst);
    }

    let captured = match snapshot::capture_monitor_at_cursor_rgba() {
        Ok(c) => c,
        Err(err) => {
            state.snapshot_overlay_active.store(false, Ordering::SeqCst);
            return Err(err);
        }
    };

    let cap_x = captured.x;
    let cap_y = captured.y;
    let cap_w = captured.width;
    let cap_h = captured.height;
    let seq = state.snapshot_seq.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut guard = state
            .pending_screen_snapshot
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *guard = Some(PendingScreenSnapshot {
            payload: captured.payload,
        });
    }
    {
        let mut bounds_guard = state
            .snapshot_overlay_bounds
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *bounds_guard = Some((cap_x, cap_y, cap_w, cap_h));
    }

    let app_handle = app.clone();
    let app_for_ui = app.clone();
    if app
        .run_on_main_thread(move || {
            let win_res =
                if let Some(existing) = app_for_ui.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
                    Ok(existing)
                } else {
                    tauri::WebviewWindowBuilder::new(
                        &app_for_ui,
                        SNAPSHOT_OVERLAY_LABEL,
                        tauri::WebviewUrl::App("index.html?mode=snapshot-overlay".into()),
                    )
                    .title("OmniView Snapshot")
                    .decorations(false)
                    .transparent(true)
                    .shadow(false)
                    .skip_taskbar(true)
                    .always_on_top(true)
                    .resizable(false)
                    .visible(false)
                    .focused(false)
                    .build()
                };

            match win_res {
                Ok(win) => {
                    let _ = win.set_always_on_top(true);
                    // Position the overlay while keeping it hidden until the frontend paints the
                    // captured frame onto <canvas>, eliminating the blank white flash on launch.
                    #[cfg(target_os = "windows")]
                    if let Ok(hwnd) = win.hwnd() {
                        snapshot::position_topmost_overlay_hwnd(
                            hwnd.0, cap_x, cap_y, cap_w, cap_h, false,
                        );
                    }
                    let _ = app_for_ui.emit_to(
                        SNAPSHOT_OVERLAY_LABEL,
                        "omniview://screen-snapshot-ready",
                        seq,
                    );
                }
                Err(_) => {
                    let st = app_for_ui.state::<AppState>();
                    st.snapshot_overlay_active.store(false, Ordering::SeqCst);
                    let mut guard = st
                        .pending_screen_snapshot
                        .lock()
                        .unwrap_or_else(|p| p.into_inner());
                    *guard = None;
                    let mut bounds_guard = st
                        .snapshot_overlay_bounds
                        .lock()
                        .unwrap_or_else(|p| p.into_inner());
                    *bounds_guard = None;
                }
            }
        })
        .is_err()
    {
        let st = app_handle.state::<AppState>();
        st.snapshot_overlay_active.store(false, Ordering::SeqCst);
        let mut guard = st
            .pending_screen_snapshot
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *guard = None;
        let mut bounds_guard = st
            .snapshot_overlay_bounds
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *bounds_guard = None;
        return Err(AppError::internal(
            "failed to schedule snapshot overlay on main thread",
        ));
    }

    Ok(())
}

/// Captures the full monitor under the cursor and opens the topmost frameless overlay window.
#[tauri::command]
pub(crate) async fn trigger_system_snapshot(app: tauri::AppHandle) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || launch_system_snapshot_overlay(&app))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

/// Transfers the pending system screen capture as raw `[u32 w][u32 h][RGBA]` bytes and clears memory.
#[tauri::command]
pub(crate) fn take_pending_screen_snapshot(
    state: State<'_, AppState>,
) -> Result<tauri::ipc::Response, AppError> {
    let payload = {
        let mut guard = state
            .pending_screen_snapshot
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        guard.take().map(|p| p.payload).unwrap_or_default()
    };
    Ok(tauri::ipc::Response::new(payload))
}

/// Reveals and focuses the topmost snapshot overlay once the frontend has painted the frame.
#[tauri::command]
pub(crate) fn show_snapshot_overlay(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    if !state.snapshot_overlay_active.load(Ordering::SeqCst) {
        return Ok(());
    }
    let bounds = {
        *state
            .snapshot_overlay_bounds
            .lock()
            .unwrap_or_else(|p| p.into_inner())
    };
    if let Some(win) = app.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
        let _ = win.set_always_on_top(true);
        #[cfg(target_os = "windows")]
        if let (Some((x, y, w, h)), Ok(hwnd)) = (bounds, win.hwnd()) {
            snapshot::position_topmost_overlay_hwnd(hwnd.0, x, y, w, h, true);
        }
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

/// Hides the system snapshot overlay and immediately frees any retained pixel buffer.
#[tauri::command]
pub(crate) fn close_snapshot_overlay(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    {
        let mut guard = state
            .pending_screen_snapshot
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *guard = None;
    }
    {
        let mut bounds_guard = state
            .snapshot_overlay_bounds
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *bounds_guard = None;
    }
    state.snapshot_overlay_active.store(false, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
        let _ = win.set_always_on_top(false);
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn snapshot_hotkey_status(state: State<'_, AppState>) -> GlobalHotkeyStatus {
    state.hotkey_manager.status()
}

#[tauri::command]
pub(crate) fn snapshot_set_hotkey(
    state: State<'_, AppState>,
    shortcut: String,
) -> Result<GlobalHotkeyStatus, AppError> {
    let status = state
        .hotkey_manager
        .set_shortcut(&shortcut)
        .map_err(AppError::internal)?;
    let stored = if status.enabled {
        status.shortcut.clone()
    } else {
        "off".to_string()
    };
    let _ = state
        .engine
        .prefs_set(SNAPSHOT_HOTKEY_PREF_KEY, serde_json::Value::String(stored));
    Ok(status)
}

/// Captures the app window client area as raw `[u32 w][u32 h][RGBA]` binary bytes (zero Base64).
#[tauri::command]
pub(crate) fn capture_window_snapshot(
    window: tauri::Window,
) -> Result<tauri::ipc::Response, AppError> {
    #[cfg(target_os = "windows")]
    {
        let hwnd = window
            .hwnd()
            .map_err(|e| AppError::internal(format!("window hwnd: {e}")))?;
        let raw = snapshot::capture_hwnd_client_rgba(hwnd.0)?;
        Ok(tauri::ipc::Response::new(raw))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        Err(AppError::internal(
            "capture_window_snapshot is only supported on Windows desktop",
        ))
    }
}

/// Extracts raw binary bytes from a Tauri v2 IPC request.
/// Supports the zero-copy `InvokeBody::Raw` fast path (`http://ipc.localhost`) as well as
/// `InvokeBody::Json` byte-array fallback when a WebView falls back to `window.ipc.postMessage`.
fn extract_binary_request_body(body: &tauri::ipc::InvokeBody) -> Result<Vec<u8>, AppError> {
    match body {
        tauri::ipc::InvokeBody::Raw(raw) => Ok(raw.clone()),
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let n = item
                    .as_u64()
                    .ok_or_else(|| AppError::internal("invalid byte in binary IPC array"))?;
                let byte = u8::try_from(n)
                    .map_err(|_| AppError::internal("byte out of range in binary IPC array"))?;
                out.push(byte);
            }
            Ok(out)
        }
        _ => Err(AppError::internal("expected raw binary snapshot payload")),
    }
}

/// Writes an annotated `[u32 w][u32 h][RGBA]` snapshot directly into the native OS image clipboard.
#[tauri::command]
pub(crate) fn copy_snapshot_to_clipboard(request: tauri::ipc::Request<'_>) -> Result<(), AppError> {
    let bytes = extract_binary_request_body(request.body())?;
    let (width, height, rgba) = snapshot::decode_rgba_payload(&bytes)?;
    snapshot::write_rgba_to_clipboard(width, height, rgba)
}

/// Opens a native OS Save dialog and writes raw PNG bytes for an annotated snapshot.
#[tauri::command]
pub(crate) async fn save_snapshot_png(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, AppError> {
    let png_bytes = extract_binary_request_body(request.body())?;
    if png_bytes.len() < 8 || &png_bytes[..4] != b"\x89PNG" {
        return Err(AppError::internal("invalid PNG payload"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        // Temporarily drop always-on-top on the snapshot overlay so the native OS Save dialog
        // never opens behind it.
        let overlay_was_visible = app
            .get_webview_window(SNAPSHOT_OVERLAY_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if overlay_was_visible {
            if let Some(win) = app.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
                let _ = win.set_always_on_top(false);
            }
        }
        let picked = app
            .dialog()
            .file()
            .set_file_name("omniview-snapshot.png")
            .add_filter("PNG", &["png"])
            .blocking_save_file();
        let Some(file_path) = picked else {
            if overlay_was_visible {
                if let Some(win) = app.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
                    let _ = win.set_always_on_top(true);
                    let _ = win.set_focus();
                }
            }
            return Ok(false);
        };
        let os_path = file_path
            .into_path()
            .map_err(|e| AppError::internal(format!("save snapshot path: {e}")))?;
        std::fs::write(&os_path, &png_bytes)
            .map_err(|e| AppError::internal(format!("write snapshot png: {e}")))?;
        Ok(true)
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::extract_binary_request_body;

    #[test]
    fn extracts_binary_request_body_from_raw_and_json_array_fallback() {
        let raw = tauri::ipc::InvokeBody::Raw(vec![137, 80, 78, 71]);
        assert_eq!(
            extract_binary_request_body(&raw).expect("raw body"),
            vec![137, 80, 78, 71]
        );

        let json_arr = tauri::ipc::InvokeBody::Json(serde_json::json!([137, 80, 78, 71]));
        assert_eq!(
            extract_binary_request_body(&json_arr).expect("json fallback"),
            vec![137, 80, 78, 71]
        );

        let bad_val = tauri::ipc::InvokeBody::Json(serde_json::json!([256]));
        assert!(extract_binary_request_body(&bad_val).is_err());
    }
}
