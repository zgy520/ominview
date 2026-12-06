use crate::print::{self, PdfPrintResult, PrintRasterPage};
use crate::state::AppState;
use omniview_core::AppError;
use omniview_vfs::uri_from_local_path;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

fn decode_attachment_payload(raw: &[u8]) -> Result<(String, Vec<u8>), AppError> {
    if raw.len() < 4 {
        return Err(AppError::internal("malformed attachment payload"));
    }
    let name_len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    if raw.len() < 4 + name_len {
        return Err(AppError::internal("truncated attachment name"));
    }
    let name = std::str::from_utf8(&raw[4..4 + name_len])
        .map_err(|e| AppError::internal(format!("utf8 attachment name: {e}")))?
        .to_string();
    Ok((name, raw[4 + name_len..].to_vec()))
}

fn decode_print_page_payload(raw: &[u8]) -> Result<PrintRasterPage, AppError> {
    if raw.len() < 8 {
        return Err(AppError::internal("malformed print raster payload"));
    }
    let width = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
    let height = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
    Ok(PrintRasterPage {
        width,
        height,
        bgra: raw[8..].to_vec(),
    })
}

/// OS save-file dialog wrapper for saving a PDF embedded attachment.
#[tauri::command]
pub(crate) async fn pdf_save_attachment(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    doc_id: u64,
    index: u32,
) -> Result<bool, AppError> {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || {
        let payload = engine.read_doc_asset(doc_id, &format!("attachment/{index}"), None, 0)?;
        let (safe_name, bytes) = decode_attachment_payload(&payload.bytes)?;
        let picked = app
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .blocking_save_file();
        let Some(file_path) = picked else {
            return Ok(false);
        };
        let os_path = file_path
            .into_path()
            .map_err(|e| AppError::internal(format!("save attachment path: {e}")))?;
        std::fs::write(&os_path, &bytes)
            .map_err(|e| AppError::internal(format!("write attachment: {e}")))?;
        Ok(true)
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

/// OS temp-file extraction wrapper so an embedded PDF attachment can be opened in a new OmniView tab.
#[tauri::command]
pub(crate) async fn pdf_open_attachment(
    state: State<'_, AppState>,
    doc_id: u64,
    index: u32,
) -> Result<String, AppError> {
    let engine = Arc::clone(&state.engine);
    let extracted: (PathBuf, String) = tauri::async_runtime::spawn_blocking(move || {
        let payload = engine.read_doc_asset(doc_id, &format!("attachment/{index}"), None, 0)?;
        let (safe_name, bytes) = decode_attachment_payload(&payload.bytes)?;
        let dir = std::env::temp_dir()
            .join("omniview-attachments")
            .join(format!("doc-{doc_id}-att-{index}"));
        std::fs::create_dir_all(&dir)
            .map_err(|e| AppError::internal(format!("create attachment temp dir: {e}")))?;
        let target = dir.join(&safe_name);
        std::fs::write(&target, &bytes)
            .map_err(|e| AppError::internal(format!("write temp attachment: {e}")))?;
        let uri = uri_from_local_path(&target)?;
        Ok((dir, uri.as_str().to_string()))
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))??;
    let (dir, uri_str) = extracted;
    {
        let mut guard = state
            .attachment_temp_dirs
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let entry = guard.entry(doc_id).or_default();
        if !entry.contains(&dir) {
            entry.push(dir);
        }
    }
    Ok(uri_str)
}

/// OS native Win32 print dialog bridge for PDF documents.
#[tauri::command]
pub(crate) async fn pdf_print_document(
    state: State<'_, AppState>,
    doc_id: u64,
    current_page: u32,
) -> Result<PdfPrintResult, AppError> {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || {
        let info = engine.doc_invoke(doc_id, "pdf.get_info", serde_json::Value::Null, 0)?;
        let encrypted = info["metadata"]["encrypted"].as_bool().unwrap_or(false);
        let permissions = info["metadata"]["permissions"].as_u64().unwrap_or(0) as u32;
        if print::is_print_restricted(encrypted, permissions) {
            return Ok(PdfPrintResult {
                printed: false,
                pages_printed: 0,
                restricted: true,
            });
        }
        let title = info["title"].as_str().unwrap_or("Document").to_string();
        let page_count = info["page_count"].as_u64().unwrap_or(0) as u32;
        print::show_print_dialog_and_print(
            &title,
            page_count,
            current_page,
            |p_idx, max_dim, _cancel| {
                let asset = engine.read_doc_asset(
                    doc_id,
                    &format!("print/page/{p_idx}"),
                    Some(&format!("max_dim={max_dim}")),
                    0,
                )?;
                decode_print_page_payload(&asset.bytes)
            },
        )
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}
