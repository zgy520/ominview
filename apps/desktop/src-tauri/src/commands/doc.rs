use crate::state::{cleanup_attachment_temp_dirs, spawn_engine, AppState};
use omniview_core::{AnchorCoordinate, AppError};
use omniview_engine::{DocBookmarkItem, DocInvokeArgs, DocOpenArgs, DocOpenResponse};
use tauri::State;

#[tauri::command]
pub(crate) async fn doc_open(
    state: State<'_, AppState>,
    uri: String,
) -> Result<DocOpenResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.doc_open_args(DocOpenArgs { uri })
    })
    .await
}

#[tauri::command]
pub(crate) async fn doc_close(state: State<'_, AppState>, doc_id: u64) -> Result<(), AppError> {
    cleanup_attachment_temp_dirs(&state, Some(doc_id));
    spawn_engine(&state, move |engine| engine.doc_close(doc_id)).await
}

#[tauri::command]
pub(crate) async fn doc_invoke(
    state: State<'_, AppState>,
    doc_id: u64,
    action: String,
    payload: Option<serde_json::Value>,
    request_id: Option<u64>,
) -> Result<serde_json::Value, AppError> {
    spawn_engine(&state, move |engine| {
        engine.doc_invoke_args(DocInvokeArgs {
            doc_id,
            action,
            payload,
            request_id,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn provider_invoke(
    state: State<'_, AppState>,
    viewer_kind: String,
    action: String,
    payload: Option<serde_json::Value>,
    request_id: Option<u64>,
) -> Result<serde_json::Value, AppError> {
    let payload = payload.unwrap_or(serde_json::Value::Null);
    let req_id = request_id.unwrap_or(0);
    spawn_engine(&state, move |engine| {
        engine.provider_invoke(&viewer_kind, &action, payload, req_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn doc_save_reading_state(
    state: State<'_, AppState>,
    doc_id: u64,
    anchor: Option<AnchorCoordinate>,
    zoom_scale: f64,
    view_state: Option<serde_json::Value>,
) -> Result<(), AppError> {
    spawn_engine(&state, move |engine| {
        engine.doc_save_reading_state(doc_id, anchor, zoom_scale, view_state)
    })
    .await
}

#[tauri::command]
pub(crate) async fn doc_list_recent(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<serde_json::Value, AppError> {
    let items = spawn_engine(&state, move |engine| {
        engine.doc_list_recent(limit.unwrap_or(12))
    })
    .await?;
    serde_json::to_value(items).map_err(|e| AppError::internal(format!("serialize: {e}")))
}

#[tauri::command]
pub(crate) async fn doc_list_bookmarks(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<Vec<DocBookmarkItem>, AppError> {
    spawn_engine(&state, move |engine| engine.doc_list_bookmarks(doc_id)).await
}

#[tauri::command]
pub(crate) async fn doc_upsert_bookmark(
    state: State<'_, AppState>,
    doc_id: u64,
    bookmark_id: Option<String>,
    title: String,
    anchor: AnchorCoordinate,
) -> Result<DocBookmarkItem, AppError> {
    spawn_engine(&state, move |engine| {
        engine.doc_upsert_bookmark(doc_id, bookmark_id, title, anchor)
    })
    .await
}

#[tauri::command]
pub(crate) async fn doc_delete_bookmark(
    state: State<'_, AppState>,
    doc_id: u64,
    bookmark_id: String,
) -> Result<bool, AppError> {
    spawn_engine(&state, move |engine| {
        engine.doc_delete_bookmark(doc_id, bookmark_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn doc_clear_bookmarks(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<usize, AppError> {
    spawn_engine(&state, move |engine| engine.doc_clear_bookmarks(doc_id)).await
}

#[tauri::command]
pub(crate) fn request_cancel(state: State<'_, AppState>, request_id: u64) {
    state.engine.request_cancel(request_id);
}
