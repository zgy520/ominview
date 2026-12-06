use crate::state::{spawn_engine, AppState};
use omniview_core::AppError;
use omniview_vfs::uri_from_local_path;
use serde::Serialize;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Serialize)]
pub(crate) struct TextSaveExcerptResponse {
    saved: bool,
    line_count: usize,
    redacted_count: usize,
    truncated: bool,
}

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
    let is_markdown = options
        .as_ref()
        .and_then(|o| o.get("format"))
        .and_then(|f| f.as_str())
        == Some("markdown");
    let source_uri = spawn_engine(&state, move |engine| engine.doc_uri(doc_id)).await?;
    let mut payload = serde_json::json!({
        "source": source,
        "bookmark_lines": bookmark_lines,
        "sanitize": sanitize,
        "max_lines": max_lines,
    });
    if let Some(opts) = options {
        payload["options"] = opts;
    }
    let excerpt = spawn_engine(&state, move |engine| {
        engine.doc_invoke(doc_id, "text.build_excerpt", payload, 0)
    })
    .await?;

    let content = excerpt["content"].as_str().unwrap_or("").to_string();
    let line_count = excerpt["line_count"].as_u64().unwrap_or(0) as usize;
    let redacted_count = excerpt["redacted_count"].as_u64().unwrap_or(0) as usize;
    let truncated = excerpt["truncated"].as_bool().unwrap_or(false);

    let safe_default = if default_name.trim().is_empty() {
        if is_markdown {
            "excerpt-report.md".to_string()
        } else {
            "excerpt.log".to_string()
        }
    } else {
        default_name
    };

    let engine_res = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file().set_file_name(&safe_default);
        let dialog = if is_markdown {
            dialog.add_filter("Markdown", &["md", "txt"])
        } else {
            dialog.add_filter("Log", &["log", "txt"])
        };
        let picked = dialog.blocking_save_file();
        let Some(file_path) = picked else {
            return Ok(TextSaveExcerptResponse {
                saved: false,
                line_count: 0,
                redacted_count: 0,
                truncated: false,
            });
        };
        let os_path = file_path
            .into_path()
            .map_err(|e| AppError::internal(format!("save excerpt path: {e}")))?;
        let target_uri = uri_from_local_path(&os_path)?;
        if target_uri
            .as_str()
            .eq_ignore_ascii_case(source_uri.as_str())
        {
            return Err(AppError::internal("REFUSE_OVERWRITE_SOURCE".to_string()));
        }
        std::fs::write(&os_path, content.as_bytes())
            .map_err(|e| AppError::internal(format!("write excerpt file: {e}")))?;
        Ok(TextSaveExcerptResponse {
            saved: true,
            line_count,
            redacted_count,
            truncated,
        })
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?;
    engine_res
}
