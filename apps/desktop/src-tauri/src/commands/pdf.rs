use crate::print::{self, PdfPrintResult, PrintRasterPage};
use crate::state::AppState;
use omniview_core::{AppError, CancelToken};
use omniview_engine::OmniViewEngine;
use omniview_vfs::uri_from_local_path;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct PdfAttachmentArgs {
    pub doc_id: u64,
    pub index: u32,
}

impl PdfAttachmentArgs {
    #[cfg(feature = "ipc-contract")]
    pub const SAVE_COMMAND: &'static str = "pdf_save_attachment";
    #[cfg(feature = "ipc-contract")]
    pub const OPEN_COMMAND: &'static str = "pdf_open_attachment";
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct PdfPrintDocumentArgs {
    pub doc_id: u64,
    pub current_page: u32,
}

impl PdfPrintDocumentArgs {
    #[cfg(feature = "ipc-contract")]
    pub const COMMAND: &'static str = "pdf_print_document";
}

pub(crate) fn decode_attachment_payload(raw: &[u8]) -> Result<(String, Vec<u8>), AppError> {
    if raw.len() < 4 {
        return Err(AppError::internal("malformed attachment payload"));
    }
    let name_len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    let end = 4usize
        .checked_add(name_len)
        .filter(|&end| end <= raw.len())
        .ok_or_else(|| AppError::internal("truncated attachment name"))?;
    let name = std::str::from_utf8(&raw[4..end])
        .map_err(|e| AppError::internal(format!("utf8 attachment name: {e}")))?
        .to_string();
    Ok((name, raw[end..].to_vec()))
}

pub(crate) fn decode_print_page_payload(raw: &[u8]) -> Result<PrintRasterPage, AppError> {
    if raw.len() < 8 {
        return Err(AppError::internal("malformed print raster payload"));
    }
    let width = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
    let height = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .filter(|&len| len > 0)
        .ok_or_else(|| AppError::internal("invalid print raster dimensions"))?;
    if raw.len() - 8 < expected {
        return Err(AppError::internal("truncated print raster payload"));
    }
    Ok(PrintRasterPage {
        width,
        height,
        bgra: raw[8..8 + expected].to_vec(),
    })
}

pub(crate) fn save_attachment_with(
    engine: &OmniViewEngine,
    args: PdfAttachmentArgs,
    pick: impl FnOnce(&str) -> Result<Option<PathBuf>, AppError>,
) -> Result<bool, AppError> {
    let payload =
        engine.read_doc_asset(args.doc_id, &format!("attachment/{}", args.index), None, 0)?;
    let (safe_name, bytes) = decode_attachment_payload(&payload.bytes)?;
    let Some(os_path) = pick(&safe_name)? else {
        return Ok(false);
    };
    std::fs::write(&os_path, &bytes)
        .map_err(|e| AppError::internal(format!("write attachment: {e}")))?;
    Ok(true)
}

pub(crate) fn open_attachment_in_dir(
    engine: &OmniViewEngine,
    args: PdfAttachmentArgs,
    base_temp_dir: &Path,
) -> Result<(PathBuf, String), AppError> {
    let payload =
        engine.read_doc_asset(args.doc_id, &format!("attachment/{}", args.index), None, 0)?;
    let (safe_name, bytes) = decode_attachment_payload(&payload.bytes)?;
    let dir = base_temp_dir.join(format!(
        "pid-{}-doc-{}-att-{}",
        std::process::id(),
        args.doc_id,
        args.index
    ));
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::internal(format!("create attachment temp dir: {e}")))?;
    let target = dir.join(&safe_name);
    std::fs::write(&target, &bytes)
        .map_err(|e| AppError::internal(format!("write temp attachment: {e}")))?;
    let uri = uri_from_local_path(&target)?;
    Ok((dir, uri.as_str().to_string()))
}

pub(crate) fn sweep_stale_attachment_dirs(base_temp_dir: &Path, current_pid: u32) {
    let Ok(entries) = std::fs::read_dir(base_temp_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(ToString::to_string) else {
            continue;
        };
        let is_stale = if name.starts_with("doc-") {
            true
        } else if let Some(rest) = name.strip_prefix("pid-") {
            rest.split('-')
                .next()
                .and_then(|pid_str| pid_str.parse::<u32>().ok())
                .is_some_and(|pid| pid != current_pid)
        } else {
            false
        };
        if is_stale {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

pub(crate) fn record_attachment_temp_dir(
    map: &Mutex<HashMap<u64, Vec<PathBuf>>>,
    doc_id: u64,
    dir: PathBuf,
) {
    let mut guard = map.lock().unwrap_or_else(|p| p.into_inner());
    let entry = guard.entry(doc_id).or_default();
    if !entry.contains(&dir) {
        entry.push(dir);
    }
}

pub(crate) fn print_document_with<F>(
    engine: &OmniViewEngine,
    args: PdfPrintDocumentArgs,
    print_fn: F,
) -> Result<PdfPrintResult, AppError>
where
    F: FnOnce(
        &str,
        u32,
        u32,
        &mut dyn FnMut(u32, u32, &CancelToken) -> Result<PrintRasterPage, AppError>,
    ) -> Result<PdfPrintResult, AppError>,
{
    let info = engine.doc_invoke(args.doc_id, "pdf.get_info", serde_json::Value::Null, 0)?;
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
    let doc_id = args.doc_id;
    let mut render_page = |p_idx: u32, max_dim: u32, cancel: &CancelToken| {
        if cancel.is_cancelled() {
            return Err(AppError::internal("print cancelled"));
        }
        let asset = engine.read_doc_asset(
            doc_id,
            &format!("print/page/{p_idx}"),
            Some(&format!("max_dim={max_dim}")),
            0,
        )?;
        decode_print_page_payload(&asset.bytes)
    };
    print_fn(&title, page_count, args.current_page, &mut render_page)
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
        save_attachment_with(&engine, PdfAttachmentArgs { doc_id, index }, |safe_name| {
            app.dialog()
                .file()
                .set_file_name(safe_name)
                .blocking_save_file()
                .map(|file_path| {
                    file_path
                        .into_path()
                        .map_err(|e| AppError::internal(format!("save attachment path: {e}")))
                })
                .transpose()
        })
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
    let (dir, uri_str) = tauri::async_runtime::spawn_blocking(move || {
        let base_dir = std::env::temp_dir().join("omniview-attachments");
        open_attachment_in_dir(&engine, PdfAttachmentArgs { doc_id, index }, &base_dir)
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))??;
    record_attachment_temp_dir(&state.attachment_temp_dirs, doc_id, dir);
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
        print_document_with(
            &engine,
            PdfPrintDocumentArgs {
                doc_id,
                current_page,
            },
            |title, page_count, cur, render| {
                print::show_print_dialog_and_print(title, page_count, cur, render)
            },
        )
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_attachment_header_and_rejects_truncated_or_invalid_utf8_payloads() {
        let name = "发票-report.csv".as_bytes();
        let mut valid = Vec::new();
        valid.extend_from_slice(&(name.len() as u32).to_le_bytes());
        valid.extend_from_slice(name);
        valid.extend_from_slice(b"a,b\n1,2\n");
        let (decoded_name, decoded_bytes) = decode_attachment_payload(&valid).unwrap();
        assert_eq!(decoded_name, "发票-report.csv");
        assert_eq!(decoded_bytes, b"a,b\n1,2\n");

        assert!(decode_attachment_payload(&[1, 0, 0]).is_err());
        let mut truncated_name = Vec::new();
        truncated_name.extend_from_slice(&10u32.to_le_bytes());
        truncated_name.extend_from_slice(b"abc");
        assert!(decode_attachment_payload(&truncated_name).is_err());

        let mut bad_utf8 = Vec::new();
        bad_utf8.extend_from_slice(&2u32.to_le_bytes());
        bad_utf8.extend_from_slice(&[0xFF, 0xFE]);
        assert!(decode_attachment_payload(&bad_utf8).is_err());
    }

    #[test]
    fn decodes_print_raster_dimensions_and_rejects_truncated_bgra_buffers() {
        let mut valid = Vec::new();
        valid.extend_from_slice(&2u32.to_le_bytes());
        valid.extend_from_slice(&1u32.to_le_bytes());
        valid.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        let page = decode_print_page_payload(&valid).unwrap();
        assert_eq!((page.width, page.height), (2, 1));
        assert_eq!(page.bgra, vec![1, 2, 3, 4, 5, 6, 7, 8]);

        assert!(decode_print_page_payload(&[1, 0, 0, 0, 1, 0, 0]).is_err());
        let mut zero_dim = Vec::new();
        zero_dim.extend_from_slice(&0u32.to_le_bytes());
        zero_dim.extend_from_slice(&2u32.to_le_bytes());
        assert!(decode_print_page_payload(&zero_dim).is_err());

        let mut truncated_bgra = Vec::new();
        truncated_bgra.extend_from_slice(&2u32.to_le_bytes());
        truncated_bgra.extend_from_slice(&2u32.to_le_bytes());
        truncated_bgra.extend_from_slice(&[0u8; 12]);
        assert!(decode_print_page_payload(&truncated_bgra).is_err());
    }

    #[test]
    fn sweeps_legacy_and_stale_pid_attachment_temp_dirs_only() {
        let root = std::env::temp_dir().join(format!(
            "omniview-att-sweep-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let legacy = root.join("doc-1-att-0");
        let stale = root.join("pid-999999-doc-2-att-0");
        let current = root.join("pid-4242-doc-3-att-1");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::create_dir_all(&current).unwrap();
        std::fs::write(legacy.join("old.txt"), b"x").unwrap();
        std::fs::write(stale.join("stale.txt"), b"y").unwrap();
        std::fs::write(current.join("live.txt"), b"z").unwrap();

        sweep_stale_attachment_dirs(&root, 4242);

        assert!(!legacy.exists());
        assert!(!stale.exists());
        assert!(current.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
