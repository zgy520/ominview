use super::text_excerpt::{prepare_excerpt, TextSaveExcerptArgs, TextSaveExcerptResponse};
use crate::state::{spawn_engine, AppState};
use omniview_core::AppError;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

/// OS save-file dialog wrapper for writing a sanitized text/log excerpt without overwriting source.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn text_save_excerpt_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    doc_id: u64,
    source: serde_json::Value,
    bookmark_lines: Vec<u64>,
    sanitize: bool,
    max_lines: usize,
    default_name: String,
    options: Option<serde_json::Value>,
) -> Result<TextSaveExcerptResponse, AppError> {
    let args = TextSaveExcerptArgs {
        doc_id,
        source,
        bookmark_lines,
        sanitize,
        max_lines,
        default_name,
        options,
    };
    let prepared = spawn_engine(&state, move |engine| prepare_excerpt(engine, args)).await?;
    tauri::async_runtime::spawn_blocking(move || {
        prepared.save_with(|default_name, is_markdown| {
            let dialog = app.dialog().file().set_file_name(default_name);
            let dialog = if is_markdown {
                dialog.add_filter("Markdown", &["md", "txt"])
            } else {
                dialog.add_filter("Log", &["log", "txt"])
            };
            dialog
                .blocking_save_file()
                .map(|file_path| {
                    file_path
                        .into_path()
                        .map_err(|e| AppError::internal(format!("save excerpt path: {e}")))
                })
                .transpose()
        })
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}
