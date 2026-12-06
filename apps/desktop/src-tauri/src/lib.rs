mod host;
mod hotkey;
mod print;
mod snapshot;

use host::{TauriEventSink, WindowsDesktopHost};
use hotkey::{GlobalHotkeyManager, GlobalHotkeyStatus, DEFAULT_SNAPSHOT_HOTKEY};
use omniview_core::{AdSlotConfig, AnchorCoordinate, AppError, EntitlementStatus, ResourceUri};
use omniview_engine::{
    DocBookmarkItem, DocOpenResponse, EpubBookInfo, EpubChapterContent, EpubResolvedLocation,
    FilterCombineMode, ImageAssetKind, ImageDocumentInfo, ImageSiblingItem, OfficeDocumentInfo,
    OmniViewEngine, PdfContentBox, PdfDocumentAnnotationItem, PdfDocumentInfo, PdfPageAnnotation,
    PdfPageLink, PdfRenderCrop, PdfRenderRequest, PdfSearchResponse, PdfTextSpan, PluginStatus,
    PptxSlideContent, RenderPriority, SheetRangeResponse, TextDocumentInfo, TextExcerptFormat,
    TextExcerptOptions, TextExcerptSource, TextExportExcerptResponse, TextFilterQuery,
    TextFilterSummary, TextFilteredViewportResponse, TextJsonChildrenResponse,
    TextJsonNodeSliceResponse, TextLineSlice, TextMinimapResponse, TextTailPollResponse,
    TextTimeHistogramResponse, TextTimestampJumpResponse, TextViewportResponse,
};
use omniview_vfs::{uri_from_local_path, uri_to_local_path};
use print::PdfPrintResult;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{http::Response, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

const SNAPSHOT_OVERLAY_LABEL: &str = "snapshot-overlay";
const SNAPSHOT_HOTKEY_PREF_KEY: &str = "snapshot_global_hotkey";

struct PendingScreenSnapshot {
    payload: Vec<u8>,
}

struct AppState {
    engine: Arc<OmniViewEngine>,
    launch_uri: Mutex<Option<String>>,
    allow_close: AtomicBool,
    attachment_temp_dirs: Mutex<HashMap<u64, Vec<PathBuf>>>,
    pending_screen_snapshot: Mutex<Option<PendingScreenSnapshot>>,
    snapshot_overlay_active: AtomicBool,
    snapshot_seq: AtomicU64,
    hotkey_manager: Arc<GlobalHotkeyManager>,
}

fn cleanup_attachment_temp_dirs(state: &AppState, doc_id: Option<u64>) {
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

async fn spawn_engine<T, F>(state: &State<'_, AppState>, f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce(&OmniViewEngine) -> Result<T, AppError> + Send + 'static,
{
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || f(&engine))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[tauri::command]
async fn doc_open(state: State<'_, AppState>, uri: String) -> Result<DocOpenResponse, AppError> {
    spawn_engine(&state, move |engine| engine.doc_open(&uri)).await
}

#[tauri::command]
async fn doc_close(state: State<'_, AppState>, doc_id: u64) -> Result<(), AppError> {
    cleanup_attachment_temp_dirs(&state, Some(doc_id));
    spawn_engine(&state, move |engine| engine.doc_close(doc_id)).await
}

#[tauri::command]
async fn doc_save_reading_state(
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
async fn doc_list_recent(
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
async fn doc_list_bookmarks(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<Vec<DocBookmarkItem>, AppError> {
    spawn_engine(&state, move |engine| engine.doc_list_bookmarks(doc_id)).await
}

#[tauri::command]
async fn doc_upsert_bookmark(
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
async fn doc_delete_bookmark(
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
async fn doc_clear_bookmarks(state: State<'_, AppState>, doc_id: u64) -> Result<usize, AppError> {
    spawn_engine(&state, move |engine| engine.doc_clear_bookmarks(doc_id)).await
}

#[tauri::command]
fn request_cancel(state: State<'_, AppState>, request_id: u64) {
    state.engine.request_cancel(request_id);
}

#[tauri::command]
async fn text_get_info(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<TextDocumentInfo, AppError> {
    spawn_engine(&state, move |engine| engine.text_get_info(doc_id)).await
}

#[tauri::command]
async fn text_read_viewport(
    state: State<'_, AppState>,
    doc_id: u64,
    start_line: u64,
    line_count: usize,
    col_start: usize,
    max_cols: usize,
) -> Result<TextViewportResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_read_viewport(doc_id, start_line, line_count, col_start, max_cols)
    })
    .await
}

#[tauri::command]
async fn text_set_encoding(
    state: State<'_, AppState>,
    doc_id: u64,
    encoding_name: String,
) -> Result<TextDocumentInfo, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_set_encoding(doc_id, &encoding_name)
    })
    .await
}

#[tauri::command]
async fn text_render_markdown(state: State<'_, AppState>, doc_id: u64) -> Result<String, AppError> {
    spawn_engine(&state, move |engine| engine.text_render_markdown(doc_id)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn text_search(
    state: State<'_, AppState>,
    doc_id: u64,
    query: String,
    case_sensitive: bool,
    request_id: u64,
    use_regex: Option<bool>,
    exclude: Option<String>,
    include_terms: Option<Vec<String>>,
    exclude_terms: Option<Vec<String>>,
    include_mode: Option<FilterCombineMode>,
) -> Result<(), AppError> {
    let use_regex = use_regex.unwrap_or(false);
    let exclude = exclude.unwrap_or_default();
    let include_terms = include_terms.unwrap_or_default();
    let exclude_terms = exclude_terms.unwrap_or_default();
    let include_mode = include_mode.unwrap_or_default();
    spawn_engine(&state, move |engine| {
        engine.text_search_multi(
            doc_id,
            query,
            include_terms,
            exclude,
            exclude_terms,
            include_mode,
            case_sensitive,
            use_regex,
            request_id,
        )
    })
    .await
}

#[tauri::command]
async fn text_filter_apply(
    state: State<'_, AppState>,
    doc_id: u64,
    query: TextFilterQuery,
    request_id: u64,
) -> Result<TextFilterSummary, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_filter_apply(doc_id, query, request_id)
    })
    .await
}

#[tauri::command]
async fn text_filter_status(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<TextFilterSummary, AppError> {
    spawn_engine(&state, move |engine| engine.text_filter_status(doc_id)).await
}

#[tauri::command]
async fn text_read_filtered_viewport(
    state: State<'_, AppState>,
    doc_id: u64,
    start_index: u64,
    line_count: usize,
    col_start: usize,
    max_cols: usize,
) -> Result<TextFilteredViewportResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_read_filtered_viewport(doc_id, start_index, line_count, col_start, max_cols)
    })
    .await
}

#[tauri::command]
async fn text_read_context_lines(
    state: State<'_, AppState>,
    doc_id: u64,
    center_line: u64,
    before: usize,
    after: usize,
    col_start: usize,
    max_cols: usize,
) -> Result<Vec<TextLineSlice>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_read_context_lines(doc_id, center_line, before, after, col_start, max_cols)
    })
    .await
}

#[tauri::command]
async fn text_read_lines(
    state: State<'_, AppState>,
    doc_id: u64,
    line_numbers: Vec<u64>,
    col_start: usize,
    max_cols: usize,
) -> Result<Vec<TextLineSlice>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_read_lines(doc_id, &line_numbers, col_start, max_cols)
    })
    .await
}

#[tauri::command]
async fn text_read_full_line(
    state: State<'_, AppState>,
    doc_id: u64,
    line_number: u64,
    max_bytes: Option<usize>,
) -> Result<Option<TextLineSlice>, AppError> {
    let budget = max_bytes.unwrap_or(512 * 1024);
    spawn_engine(&state, move |engine| {
        engine.text_read_full_line(doc_id, line_number, budget)
    })
    .await
}

#[tauri::command]
async fn text_json_inspect_children(
    state: State<'_, AppState>,
    doc_id: u64,
    start_byte: u64,
    end_byte: u64,
    offset: Option<u64>,
    limit: Option<usize>,
) -> Result<TextJsonChildrenResponse, AppError> {
    let off = offset.unwrap_or(0);
    let lim = limit.unwrap_or(200);
    spawn_engine(&state, move |engine| {
        engine.text_json_inspect_children(doc_id, start_byte, end_byte, off, lim)
    })
    .await
}

#[tauri::command]
async fn text_json_read_node(
    state: State<'_, AppState>,
    doc_id: u64,
    start_byte: u64,
    end_byte: u64,
    max_bytes: Option<usize>,
) -> Result<TextJsonNodeSliceResponse, AppError> {
    let budget = max_bytes.unwrap_or(512 * 1024);
    spawn_engine(&state, move |engine| {
        engine.text_json_read_node(doc_id, start_byte, end_byte, budget)
    })
    .await
}

#[tauri::command]
async fn text_poll_tail(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<TextTailPollResponse, AppError> {
    spawn_engine(&state, move |engine| engine.text_poll_tail(doc_id)).await
}

#[tauri::command]
async fn text_jump_timestamp(
    state: State<'_, AppState>,
    doc_id: u64,
    query: String,
) -> Result<TextTimestampJumpResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_jump_timestamp(doc_id, &query)
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
struct TextSaveExcerptResponse {
    saved: bool,
    line_count: usize,
    redacted_count: usize,
    truncated: bool,
}

#[tauri::command]
async fn text_get_minimap(
    state: State<'_, AppState>,
    doc_id: u64,
    bucket_count: usize,
    request_id: u64,
) -> Result<TextMinimapResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_get_minimap(doc_id, bucket_count, request_id)
    })
    .await
}

#[tauri::command]
async fn text_get_time_histogram(
    state: State<'_, AppState>,
    doc_id: u64,
    bucket_count: usize,
    request_id: u64,
    start_ts_ms: Option<i64>,
    end_ts_ms: Option<i64>,
    use_active_filter: Option<bool>,
) -> Result<TextTimeHistogramResponse, AppError> {
    let use_active_filter = use_active_filter.unwrap_or(false);
    spawn_engine(&state, move |engine| {
        engine.text_get_time_histogram_with_options(
            doc_id,
            bucket_count,
            start_ts_ms,
            end_ts_ms,
            use_active_filter,
            request_id,
        )
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn text_build_excerpt(
    state: State<'_, AppState>,
    doc_id: u64,
    source: TextExcerptSource,
    bookmark_lines: Vec<u64>,
    sanitize: bool,
    max_lines: usize,
    options: Option<TextExcerptOptions>,
) -> Result<TextExportExcerptResponse, AppError> {
    let options = options.unwrap_or_default();
    spawn_engine(&state, move |engine| {
        engine.text_build_excerpt_with_options(
            doc_id,
            source,
            &bookmark_lines,
            sanitize,
            max_lines,
            &options,
        )
    })
    .await
}

#[tauri::command]
async fn text_find_next(
    state: State<'_, AppState>,
    doc_id: u64,
    query: String,
    from_line: u64,
    backward: bool,
    case_sensitive: bool,
) -> Result<Option<u64>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.text_find_next(doc_id, &query, from_line, backward, case_sensitive)
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn text_save_excerpt_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    doc_id: u64,
    source: TextExcerptSource,
    bookmark_lines: Vec<u64>,
    sanitize: bool,
    max_lines: usize,
    default_name: String,
    options: Option<TextExcerptOptions>,
) -> Result<TextSaveExcerptResponse, AppError> {
    let options = options.unwrap_or_default();
    let is_markdown = options.format == TextExcerptFormat::Markdown;
    let source_uri = spawn_engine(&state, move |engine| engine.doc_uri(doc_id)).await?;
    let excerpt = spawn_engine(&state, move |engine| {
        engine.text_build_excerpt_with_options(
            doc_id,
            source,
            &bookmark_lines,
            sanitize,
            max_lines,
            &options,
        )
    })
    .await?;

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
        std::fs::write(&os_path, excerpt.content.as_bytes())
            .map_err(|e| AppError::internal(format!("write excerpt file: {e}")))?;
        Ok(TextSaveExcerptResponse {
            saved: true,
            line_count: excerpt.line_count,
            redacted_count: excerpt.redacted_count,
            truncated: excerpt.truncated,
        })
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?;
    engine_res
}

#[tauri::command]
async fn image_get_info(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<ImageDocumentInfo, AppError> {
    spawn_engine(&state, move |engine| engine.image_get_info(doc_id)).await
}

#[tauri::command]
async fn image_list_siblings(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<Vec<ImageSiblingItem>, AppError> {
    spawn_engine(&state, move |engine| engine.image_list_siblings(doc_id)).await
}

#[tauri::command]
fn image_prefetch(state: State<'_, AppState>, uris: Vec<String>) {
    state.engine.image_prefetch(uris);
}

#[tauri::command]
async fn epub_get_book_info(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<EpubBookInfo, AppError> {
    spawn_engine(&state, move |engine| engine.epub_get_book_info(doc_id)).await
}

#[tauri::command]
async fn epub_read_chapter(
    state: State<'_, AppState>,
    doc_id: u64,
    spine_index: usize,
) -> Result<EpubChapterContent, AppError> {
    spawn_engine(&state, move |engine| {
        engine.epub_read_chapter(doc_id, spine_index)
    })
    .await
}

#[tauri::command]
async fn epub_resolve_cfi(
    state: State<'_, AppState>,
    doc_id: u64,
    cfi: String,
) -> Result<EpubResolvedLocation, AppError> {
    spawn_engine(&state, move |engine| engine.epub_resolve_cfi(doc_id, &cfi)).await
}

#[tauri::command]
async fn plugin_status(
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<PluginStatus, AppError> {
    spawn_engine(&state, move |engine| Ok(engine.plugin_status(&plugin_id))).await
}

#[tauri::command]
async fn plugin_install(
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
async fn pdf_get_info(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<PdfDocumentInfo, AppError> {
    spawn_engine(&state, move |engine| engine.pdf_get_info(doc_id)).await
}

#[tauri::command]
async fn pdf_unlock(
    state: State<'_, AppState>,
    doc_id: u64,
    password: String,
) -> Result<PdfDocumentInfo, AppError> {
    spawn_engine(&state, move |engine| engine.pdf_unlock(doc_id, &password)).await
}

#[tauri::command]
fn pdf_prefetch_pages(
    state: State<'_, AppState>,
    doc_id: u64,
    page_indices: Vec<u32>,
    scale: f32,
    rotation_deg: Option<u16>,
) {
    state
        .engine
        .pdf_prefetch_pages(doc_id, page_indices, scale, rotation_deg.unwrap_or(0));
}

#[tauri::command]
async fn pdf_get_page_text(
    state: State<'_, AppState>,
    doc_id: u64,
    page_index: u32,
) -> Result<Vec<PdfTextSpan>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_get_page_text(doc_id, page_index)
    })
    .await
}

#[tauri::command]
async fn pdf_get_page_content_box(
    state: State<'_, AppState>,
    doc_id: u64,
    page_index: u32,
) -> Result<PdfContentBox, AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_get_page_content_box(doc_id, page_index)
    })
    .await
}

#[tauri::command]
async fn pdf_get_page_links(
    state: State<'_, AppState>,
    doc_id: u64,
    page_index: u32,
) -> Result<Vec<PdfPageLink>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_get_page_links(doc_id, page_index)
    })
    .await
}

#[tauri::command]
async fn pdf_get_page_annotations(
    state: State<'_, AppState>,
    doc_id: u64,
    page_index: u32,
) -> Result<Vec<PdfPageAnnotation>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_get_page_annotations(doc_id, page_index)
    })
    .await
}

#[tauri::command]
async fn pdf_list_all_annotations(
    state: State<'_, AppState>,
    doc_id: u64,
    request_id: u64,
) -> Result<Vec<PdfDocumentAnnotationItem>, AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_list_all_annotations(doc_id, request_id)
    })
    .await
}

#[tauri::command]
async fn pdf_save_attachment(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    doc_id: u64,
    index: u32,
) -> Result<bool, AppError> {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || {
        let (safe_name, bytes) = engine.pdf_extract_attachment(doc_id, index)?;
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

#[tauri::command]
async fn pdf_open_attachment(
    state: State<'_, AppState>,
    doc_id: u64,
    index: u32,
) -> Result<String, AppError> {
    let engine = Arc::clone(&state.engine);
    let extracted: (PathBuf, String) = tauri::async_runtime::spawn_blocking(move || {
        let (safe_name, bytes) = engine.pdf_extract_attachment(doc_id, index)?;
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

#[tauri::command]
async fn pdf_print_document(
    state: State<'_, AppState>,
    doc_id: u64,
    current_page: u32,
) -> Result<PdfPrintResult, AppError> {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || {
        let info = engine.pdf_get_info(doc_id)?;
        if print::is_print_restricted(info.metadata.encrypted, info.metadata.permissions) {
            return Ok(PdfPrintResult {
                printed: false,
                pages_printed: 0,
                restricted: true,
            });
        }
        print::show_print_dialog_and_print(
            &info.title,
            info.page_count,
            current_page,
            |p_idx, max_dim, cancel| {
                engine.pdf_render_page_for_print(doc_id, p_idx, max_dim, cancel)
            },
        )
    })
    .await
    .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[tauri::command]
async fn pdf_search_detailed(
    state: State<'_, AppState>,
    doc_id: u64,
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    request_id: u64,
) -> Result<PdfSearchResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_search_detailed(doc_id, query, case_sensitive, whole_word, request_id)
    })
    .await
}

#[tauri::command]
async fn pdf_search(
    state: State<'_, AppState>,
    doc_id: u64,
    query: String,
    case_sensitive: bool,
    request_id: u64,
) -> Result<(), AppError> {
    spawn_engine(&state, move |engine| {
        engine.pdf_search(doc_id, query, case_sensitive, request_id)
    })
    .await
}

#[tauri::command]
async fn office_get_info(
    state: State<'_, AppState>,
    doc_id: u64,
) -> Result<OfficeDocumentInfo, AppError> {
    spawn_engine(&state, move |engine| engine.office_get_info(doc_id)).await
}

#[tauri::command]
async fn office_sheet_range(
    state: State<'_, AppState>,
    doc_id: u64,
    sheet_index: usize,
    row_start: usize,
    row_count: usize,
    col_start: usize,
    col_count: usize,
) -> Result<SheetRangeResponse, AppError> {
    spawn_engine(&state, move |engine| {
        engine.office_sheet_range(
            doc_id,
            sheet_index,
            row_start,
            row_count,
            col_start,
            col_count,
        )
    })
    .await
}

#[tauri::command]
async fn office_get_slide(
    state: State<'_, AppState>,
    doc_id: u64,
    slide_index: u32,
) -> Result<PptxSlideContent, AppError> {
    spawn_engine(&state, move |engine| {
        engine.office_get_slide(doc_id, slide_index)
    })
    .await
}

#[tauri::command]
fn entitlement_status(state: State<'_, AppState>) -> EntitlementStatus {
    state.engine.entitlement_status()
}

#[tauri::command]
async fn entitlement_apply_token(
    state: State<'_, AppState>,
    token_json: String,
) -> Result<EntitlementStatus, AppError> {
    spawn_engine(&state, move |engine| {
        engine.entitlement_apply_token(&token_json)
    })
    .await
}

#[tauri::command]
async fn entitlement_clear_token(
    state: State<'_, AppState>,
) -> Result<EntitlementStatus, AppError> {
    spawn_engine(&state, move |engine| engine.entitlement_clear_token()).await
}

#[tauri::command]
async fn prefs_get(
    state: State<'_, AppState>,
    key: String,
) -> Result<Option<serde_json::Value>, AppError> {
    spawn_engine(&state, move |engine| engine.prefs_get(&key)).await
}

#[tauri::command]
async fn prefs_set(
    state: State<'_, AppState>,
    key: String,
    value: serde_json::Value,
) -> Result<(), AppError> {
    spawn_engine(&state, move |engine| engine.prefs_set(&key, value)).await
}

#[tauri::command]
fn ad_slot_config(state: State<'_, AppState>) -> AdSlotConfig {
    state.engine.ad_slot_config()
}

/// OS boundary file picker: returns canonical `ResourceUri`, never exposing raw OS paths to UI.
#[tauri::command]
async fn pick_file_uri(app: tauri::AppHandle) -> Result<Option<String>, AppError> {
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
async fn pick_file_uris(app: tauri::AppHandle) -> Result<Vec<String>, AppError> {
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
fn take_launch_file_uri(state: State<'_, AppState>) -> Option<String> {
    state
        .launch_uri
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take()
}

fn is_allowed_webview_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "omniview-asset" | "omniview-epub" | "about" | "data" | "blob" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some(
                "tauri.localhost"
                    | "localhost"
                    | "127.0.0.1"
                    | "omniview-asset.localhost"
                    | "omniview-epub.localhost"
            )
        ),
        _ => false,
    }
}

fn validate_external_url(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let parsed = tauri::Url::parse(trimmed).map_err(|_| AppError::invalid_uri("external"))?;
    match parsed.scheme() {
        "http" | "https" | "mailto" => Ok(parsed.as_str().to_string()),
        scheme => Err(AppError::unsupported_scheme(scheme)),
    }
}

fn launch_external_url(raw: &str) -> Result<(), AppError> {
    let safe_url = validate_external_url(raw)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &safe_url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| AppError::internal(format!("open external url: {e}")))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| AppError::internal(format!("open external url: {e}")))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| AppError::internal(format!("open external url: {e}")))?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

/// Opens validated external `http`/`https`/`mailto` URLs in the system default browser/handler.
#[tauri::command]
async fn open_external_url(url: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || launch_external_url(&url))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[derive(Debug, PartialEq, Eq)]
enum RevealTarget {
    SelectFile(PathBuf),
    OpenDirectory(PathBuf),
}

fn resolve_reveal_target(uri_raw: &str) -> Result<RevealTarget, AppError> {
    let uri = ResourceUri::parse(uri_raw)?;
    let path = uri_to_local_path(&uri)?;
    if path.is_dir() {
        return Ok(RevealTarget::OpenDirectory(path));
    }
    if path.is_file() {
        return Ok(RevealTarget::SelectFile(path));
    }
    if let Some(parent) = path.parent() {
        if parent.is_dir() {
            return Ok(RevealTarget::OpenDirectory(parent.to_path_buf()));
        }
    }
    Err(AppError::file_not_found(uri.as_str()))
}

#[cfg(target_os = "windows")]
fn sanitize_windows_explorer_path(path: &std::path::Path) -> Result<String, AppError> {
    let raw = path.to_string_lossy();
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };
    let normalized = stripped.replace('/', "\\");
    if normalized.contains(['"', '\0', '\r', '\n']) {
        return Err(AppError::invalid_uri("reveal path"));
    }
    Ok(normalized)
}

fn launch_reveal_in_file_manager(uri_raw: &str) -> Result<(), AppError> {
    let target = resolve_reveal_target(uri_raw)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        match target {
            RevealTarget::SelectFile(file) => {
                let clean = sanitize_windows_explorer_path(&file)?;
                std::process::Command::new("explorer.exe")
                    .raw_arg(format!("/select,\"{clean}\""))
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal file: {e}")))?;
            }
            RevealTarget::OpenDirectory(dir) => {
                let clean = sanitize_windows_explorer_path(&dir)?;
                std::process::Command::new("explorer.exe")
                    .arg(clean)
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal directory: {e}")))?;
            }
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        match target {
            RevealTarget::SelectFile(file) => {
                std::process::Command::new("open")
                    .arg("-R")
                    .arg(&file)
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal file: {e}")))?;
            }
            RevealTarget::OpenDirectory(dir) => {
                std::process::Command::new("open")
                    .arg(&dir)
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal directory: {e}")))?;
            }
        }
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = match target {
            RevealTarget::SelectFile(file) => file
                .parent()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(".")),
            RevealTarget::OpenDirectory(dir) => dir,
        };
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| AppError::internal(format!("reveal directory: {e}")))?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

/// Reveals a `file://` resource in the OS file manager, selecting the file when present.
#[tauri::command]
async fn reveal_in_file_manager(uri: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || launch_reveal_in_file_manager(&uri))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

#[tauri::command]
fn window_minimize(window: tauri::Window) -> Result<(), AppError> {
    window
        .minimize()
        .map_err(|e| AppError::internal(format!("window minimize: {e}")))
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::Window) -> Result<bool, AppError> {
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
fn window_close(window: tauri::Window) -> Result<(), AppError> {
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

fn launch_system_snapshot_overlay(app: &tauri::AppHandle) -> Result<(), AppError> {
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
                    .shadow(false)
                    .skip_taskbar(true)
                    .always_on_top(true)
                    .resizable(false)
                    .visible(false)
                    .focused(true)
                    .build()
                };

            match win_res {
                Ok(win) => {
                    let _ = win.set_always_on_top(true);
                    #[cfg(target_os = "windows")]
                    if let Ok(hwnd) = win.hwnd() {
                        snapshot::position_topmost_overlay_hwnd(hwnd.0, cap_x, cap_y, cap_w, cap_h);
                    }
                    let _ = win.show();
                    let _ = win.set_focus();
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
        return Err(AppError::internal(
            "failed to schedule snapshot overlay on main thread",
        ));
    }

    Ok(())
}

/// Captures the full monitor under the cursor and opens the topmost frameless overlay window.
#[tauri::command]
async fn trigger_system_snapshot(app: tauri::AppHandle) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || launch_system_snapshot_overlay(&app))
        .await
        .map_err(|e| AppError::internal(format!("task join: {e}")))?
}

/// Transfers the pending system screen capture as raw `[u32 w][u32 h][RGBA]` bytes and clears memory.
#[tauri::command]
fn take_pending_screen_snapshot(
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

/// Hides the system snapshot overlay and immediately frees any retained pixel buffer.
#[tauri::command]
fn close_snapshot_overlay(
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
    state.snapshot_overlay_active.store(false, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window(SNAPSHOT_OVERLAY_LABEL) {
        let _ = win.set_always_on_top(false);
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn snapshot_hotkey_status(state: State<'_, AppState>) -> GlobalHotkeyStatus {
    state.hotkey_manager.status()
}

#[tauri::command]
fn snapshot_set_hotkey(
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
fn capture_window_snapshot(window: tauri::Window) -> Result<tauri::ipc::Response, AppError> {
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
fn copy_snapshot_to_clipboard(request: tauri::ipc::Request<'_>) -> Result<(), AppError> {
    let bytes = extract_binary_request_body(request.body())?;
    let (width, height, rgba) = snapshot::decode_rgba_payload(&bytes)?;
    snapshot::write_rgba_to_clipboard(width, height, rgba)
}

/// Opens a native OS Save dialog and writes raw PNG bytes for an annotated snapshot.
#[tauri::command]
async fn save_snapshot_png(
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

fn normalize_arg_to_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }
    if let Ok(uri) = ResourceUri::parse(trimmed) {
        return Some(uri.into());
    }
    let path = PathBuf::from(trimmed);
    if path.is_file() {
        if let Ok(uri) = uri_from_local_path(&path) {
            return Some(uri.into());
        }
    }
    None
}

fn resolve_launch_uri() -> Option<String> {
    let arg = std::env::args_os().nth(1)?;
    let arg_str = arg.to_string_lossy();
    normalize_arg_to_uri(&arg_str)
}

enum AssetRoute {
    Image(u64, ImageAssetKind),
    PdfPage {
        doc_id: u64,
        page_index: u32,
        scale: f32,
        rotation_deg: u16,
        crop: Option<PdfRenderCrop>,
        priority: RenderPriority,
        request_id: u64,
    },
    OfficeMedia {
        doc_id: u64,
        media_id: String,
    },
    MarkdownImage {
        doc_id: u64,
        rel_path: String,
    },
}

fn parse_asset_route(uri: &tauri::http::Uri) -> Option<AssetRoute> {
    let parts: Vec<&str> = uri
        .path()
        .trim_start_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    match parts.first().copied() {
        Some("image") if parts.len() >= 3 => {
            let doc_id = parts[1].parse::<u64>().ok()?;
            match parts[2] {
                "raw" if parts.len() == 3 => Some(AssetRoute::Image(doc_id, ImageAssetKind::Raw)),
                "preview" if parts.len() == 3 => {
                    Some(AssetRoute::Image(doc_id, ImageAssetKind::Preview))
                }
                "tile" if parts.len() == 6 => {
                    let z = parts[3].parse::<u32>().ok()?;
                    let x = parts[4].parse::<u32>().ok()?;
                    let y = parts[5].parse::<u32>().ok()?;
                    Some(AssetRoute::Image(doc_id, ImageAssetKind::Tile { z, x, y }))
                }
                _ => None,
            }
        }
        Some("pdf") if parts.len() == 4 && parts[2] == "page" => {
            let doc_id = parts[1].parse::<u64>().ok()?;
            let page_index = parts[3].parse::<u32>().ok()?;
            let mut scale = 1.0f32;
            let mut rotation_deg = 0u16;
            let mut request_id = 0u64;
            let mut cx: Option<f32> = None;
            let mut cy: Option<f32> = None;
            let mut cw: Option<f32> = None;
            let mut ch: Option<f32> = None;
            let mut pri_raw: Option<&str> = None;
            if let Some(q) = uri.query() {
                for pair in q.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        match k {
                            "scale" => {
                                if let Ok(parsed) = v.parse::<f32>() {
                                    scale = parsed;
                                }
                            }
                            "rot" => {
                                if let Ok(parsed) = v.parse::<u16>() {
                                    rotation_deg = parsed;
                                }
                            }
                            "cx" => cx = v.parse::<f32>().ok(),
                            "cy" => cy = v.parse::<f32>().ok(),
                            "cw" => cw = v.parse::<f32>().ok(),
                            "ch" => ch = v.parse::<f32>().ok(),
                            "pri" => pri_raw = Some(v),
                            "req" => {
                                if let Ok(parsed) = v.parse::<u64>() {
                                    request_id = parsed;
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            let crop = match (cx, cy, cw, ch) {
                (Some(x), Some(y), Some(w), Some(h)) if w > 0.0 && h > 0.0 => {
                    Some(PdfRenderCrop { x, y, w, h })
                }
                _ => None,
            };
            let priority = match pri_raw {
                Some(raw) => RenderPriority::from_str_opt(Some(raw)),
                None if scale <= 0.35 => RenderPriority::Low,
                None => RenderPriority::High,
            };
            Some(AssetRoute::PdfPage {
                doc_id,
                page_index,
                scale,
                rotation_deg,
                crop,
                priority,
                request_id,
            })
        }
        Some("office") if parts.len() == 4 && parts[2] == "media" => {
            let doc_id = parts[1].parse::<u64>().ok()?;
            let media_id = parts[3].trim();
            if media_id.is_empty() {
                return None;
            }
            Some(AssetRoute::OfficeMedia {
                doc_id,
                media_id: media_id.to_string(),
            })
        }
        Some("md-img") if parts.len() >= 3 => {
            let doc_id = parts[1].parse::<u64>().ok()?;
            let rel_path = parts[2..].join("/");
            if rel_path.trim().is_empty() {
                return None;
            }
            Some(AssetRoute::MarkdownImage { doc_id, rel_path })
        }
        _ => None,
    }
}

fn parse_epub_resource_route(path: &str) -> Option<(u64, String)> {
    let trimmed = path.trim_start_matches('/');
    let (id_part, internal_path) = trimmed.split_once('/')?;
    let doc_id = id_part.parse::<u64>().ok()?;
    if internal_path.trim().is_empty() {
        return None;
    }
    Some((doc_id, internal_path.to_string()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("nav-guard")
                .on_navigation(|_webview, url| {
                    if is_allowed_webview_url(url) {
                        return true;
                    }
                    if matches!(url.scheme(), "http" | "https" | "mailto") {
                        let _ = launch_external_url(url.as_str());
                    }
                    false
                })
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            for arg in argv.iter().skip(1) {
                if let Some(uri) = normalize_arg_to_uri(arg) {
                    let _ = app.emit("omniview://open-external-uri", uri);
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<AppState>();
                if window.label() == SNAPSHOT_OVERLAY_LABEL {
                    api.prevent_close();
                    {
                        let mut guard = state
                            .pending_screen_snapshot
                            .lock()
                            .unwrap_or_else(|p| p.into_inner());
                        *guard = None;
                    }
                    state.snapshot_overlay_active.store(false, Ordering::SeqCst);
                    let _ = window.set_always_on_top(false);
                    let _ = window.hide();
                    return;
                }
                if !state.allow_close.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("omniview://close-requested", ());
                }
            }
            tauri::WindowEvent::DragDrop(dd_event) => match dd_event {
                tauri::DragDropEvent::Enter { .. } | tauri::DragDropEvent::Over { .. } => {
                    let _ = window.emit("omniview://drag-state", true);
                }
                tauri::DragDropEvent::Leave => {
                    let _ = window.emit("omniview://drag-state", false);
                }
                tauri::DragDropEvent::Drop { paths, .. } => {
                    let _ = window.emit("omniview://drag-state", false);
                    for path in paths {
                        if path.is_file() {
                            if let Ok(uri) = uri_from_local_path(path) {
                                let _ = window.emit("omniview://open-external-uri", uri.as_str());
                            }
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        })
        .register_asynchronous_uri_scheme_protocol("omniview-asset", |ctx, request, responder| {
            let Some(route) = parse_asset_route(request.uri()) else {
                let resp = Response::builder()
                    .status(404)
                    .body(Vec::<u8>::new())
                    .unwrap_or_else(|_| Response::new(Vec::new()));
                responder.respond(resp);
                return;
            };
            let engine = Arc::clone(&ctx.app_handle().state::<AppState>().engine);
            tauri::async_runtime::spawn_blocking(move || {
                let result = match route {
                    AssetRoute::Image(doc_id, kind) => engine.image_read_asset(doc_id, kind),
                    AssetRoute::PdfPage {
                        doc_id,
                        page_index,
                        scale,
                        rotation_deg,
                        crop,
                        priority,
                        request_id,
                    } => engine.pdf_render_page_with_options(
                        doc_id,
                        PdfRenderRequest {
                            page_index,
                            scale,
                            rotation_deg,
                            crop,
                            priority,
                        },
                        request_id,
                    ),
                    AssetRoute::OfficeMedia { doc_id, media_id } => {
                        engine.office_read_media(doc_id, &media_id)
                    }
                    AssetRoute::MarkdownImage { doc_id, rel_path } => {
                        engine.text_read_markdown_image(doc_id, &rel_path)
                    }
                };
                let resp = match result {
                    Ok((bytes, mime)) => Response::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Access-Control-Allow-Origin", "*")
                        .header("Cache-Control", "private, max-age=300")
                        .body(bytes)
                        .unwrap_or_else(|_| Response::new(Vec::new())),
                    Err(_) => Response::builder()
                        .status(404)
                        .body(Vec::<u8>::new())
                        .unwrap_or_else(|_| Response::new(Vec::new())),
                };
                responder.respond(resp);
            });
        })
        .register_asynchronous_uri_scheme_protocol("omniview-epub", |ctx, request, responder| {
            let Some((doc_id, internal_path)) = parse_epub_resource_route(request.uri().path())
            else {
                let resp = Response::builder()
                    .status(404)
                    .body(Vec::<u8>::new())
                    .unwrap_or_else(|_| Response::new(Vec::new()));
                responder.respond(resp);
                return;
            };
            let engine = Arc::clone(&ctx.app_handle().state::<AppState>().engine);
            tauri::async_runtime::spawn_blocking(move || {
                let resp = match engine.epub_read_resource(doc_id, &internal_path) {
                    Ok((bytes, mime)) => Response::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Access-Control-Allow-Origin", "*")
                        .header(
                            "Content-Security-Policy",
                            "default-src 'none'; script-src 'none';",
                        )
                        .header("Cache-Control", "private, max-age=300")
                        .body(bytes)
                        .unwrap_or_else(|_| Response::new(Vec::new())),
                    Err(_) => Response::builder()
                        .status(404)
                        .body(Vec::<u8>::new())
                        .unwrap_or_else(|_| Response::new(Vec::new())),
                };
                responder.respond(resp);
            });
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let host = Arc::new(
                WindowsDesktopHost::from_app(&handle)
                    .map_err(|e| std::io::Error::other(e.to_string()))?,
            );
            let sink = Arc::new(TauriEventSink::new(handle.clone()));
            let engine = Arc::new(
                OmniViewEngine::new(host, sink)
                    .map_err(|e| std::io::Error::other(e.to_string()))?,
            );
            let initial_hotkey = engine
                .prefs_get(SNAPSHOT_HOTKEY_PREF_KEY)
                .ok()
                .flatten()
                .and_then(|v| v.as_str().map(ToString::to_string))
                .unwrap_or_else(|| DEFAULT_SNAPSHOT_HOTKEY.to_string());
            let hotkey_app = handle.clone();
            let hotkey_manager = Arc::new(GlobalHotkeyManager::start(&initial_hotkey, move || {
                let _ = launch_system_snapshot_overlay(&hotkey_app);
            }));
            let launch_uri = resolve_launch_uri();
            app.manage(AppState {
                engine,
                launch_uri: Mutex::new(launch_uri),
                allow_close: AtomicBool::new(false),
                attachment_temp_dirs: Mutex::new(HashMap::new()),
                pending_screen_snapshot: Mutex::new(None),
                snapshot_overlay_active: AtomicBool::new(false),
                snapshot_seq: AtomicU64::new(0),
                hotkey_manager,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            doc_open,
            doc_close,
            doc_save_reading_state,
            doc_list_recent,
            doc_list_bookmarks,
            doc_upsert_bookmark,
            doc_delete_bookmark,
            doc_clear_bookmarks,
            request_cancel,
            text_get_info,
            text_read_viewport,
            text_set_encoding,
            text_render_markdown,
            text_search,
            text_filter_apply,
            text_filter_status,
            text_read_filtered_viewport,
            text_read_context_lines,
            text_read_lines,
            text_read_full_line,
            text_json_inspect_children,
            text_json_read_node,
            text_poll_tail,
            text_jump_timestamp,
            text_get_minimap,
            text_get_time_histogram,
            text_build_excerpt,
            text_find_next,
            text_save_excerpt_file,
            image_get_info,
            image_list_siblings,
            image_prefetch,
            epub_get_book_info,
            epub_read_chapter,
            epub_resolve_cfi,
            plugin_status,
            plugin_install,
            pdf_get_info,
            pdf_unlock,
            pdf_prefetch_pages,
            pdf_get_page_text,
            pdf_get_page_content_box,
            pdf_get_page_links,
            pdf_get_page_annotations,
            pdf_list_all_annotations,
            pdf_save_attachment,
            pdf_open_attachment,
            pdf_print_document,
            pdf_search,
            pdf_search_detailed,
            office_get_info,
            office_sheet_range,
            office_get_slide,
            entitlement_status,
            entitlement_apply_token,
            entitlement_clear_token,
            prefs_get,
            prefs_set,
            ad_slot_config,
            pick_file_uri,
            pick_file_uris,
            take_launch_file_uri,
            open_external_url,
            reveal_in_file_manager,
            window_minimize,
            window_toggle_maximize,
            window_close,
            capture_window_snapshot,
            trigger_system_snapshot,
            take_pending_screen_snapshot,
            close_snapshot_overlay,
            snapshot_hotkey_status,
            snapshot_set_hotkey,
            copy_snapshot_to_clipboard,
            save_snapshot_png
        ])
        .run(tauri::generate_context!())
        .expect("error while running OmniView desktop shell");
}

#[cfg(test)]
mod tests {
    use super::{
        is_allowed_webview_url, resolve_reveal_target, validate_external_url, RevealTarget,
    };
    use omniview_core::ErrorCode;
    use omniview_vfs::uri_from_local_path;

    #[test]
    fn allows_only_app_internal_webview_origins() {
        let allowed = [
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/",
            "http://omniview-asset.localhost/pdf/1/page/0",
            "omniview-epub://localhost/1/chapter1.png",
            "about:blank",
            "blob:http://tauri.localhost/1234",
        ];
        for raw in allowed {
            let url = tauri::Url::parse(raw).expect("valid internal test url");
            assert!(is_allowed_webview_url(&url), "should allow {raw}");
        }

        let blocked = [
            "https://example.com/",
            "http://github.com/tauri-apps",
            "mailto:test@example.com",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
        ];
        for raw in blocked {
            let url = tauri::Url::parse(raw).expect("valid blocked test url");
            assert!(!is_allowed_webview_url(&url), "should block {raw}");
        }
    }

    #[test]
    fn validates_only_safe_external_url_schemes() {
        assert_eq!(
            validate_external_url("  https://example.com/a?b=1&c=2  ").unwrap(),
            "https://example.com/a?b=1&c=2"
        );
        assert_eq!(
            validate_external_url("http://example.org").unwrap(),
            "http://example.org/"
        );
        assert_eq!(
            validate_external_url("mailto:a@b.com").unwrap(),
            "mailto:a@b.com"
        );

        assert!(validate_external_url("file:///C:/test.txt").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("not a url").is_err());
    }

    #[test]
    fn resolves_reveal_target_for_existing_file_missing_file_fallback_and_non_file_scheme() {
        let base_dir =
            std::env::temp_dir().join(format!("omniview_reveal_test_{}", std::process::id()));
        std::fs::create_dir_all(&base_dir).expect("create test dir");

        let file_path = base_dir.join("示例 文档,sample.txt");
        std::fs::write(&file_path, b"hello").expect("write test file");

        let file_uri = uri_from_local_path(&file_path).expect("build file uri");
        assert_eq!(
            resolve_reveal_target(file_uri.as_str()).expect("resolve existing file"),
            RevealTarget::SelectFile(file_path.clone())
        );

        let missing_in_existing_dir = base_dir.join("deleted_externally.txt");
        let missing_uri = uri_from_local_path(&missing_in_existing_dir).expect("missing file uri");
        assert_eq!(
            resolve_reveal_target(missing_uri.as_str()).expect("fallback to parent dir"),
            RevealTarget::OpenDirectory(base_dir.clone())
        );

        let missing_dir_file = base_dir.join("no_such_subdir").join("file.txt");
        let missing_dir_uri = uri_from_local_path(&missing_dir_file).expect("missing dir uri");
        let not_found_err = resolve_reveal_target(missing_dir_uri.as_str()).unwrap_err();
        assert_eq!(not_found_err.code, ErrorCode::FileNotFound);

        let remote_err = resolve_reveal_target("https://example.com/a.pdf").unwrap_err();
        assert_eq!(remote_err.code, ErrorCode::UnsupportedUriScheme);

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn extracts_binary_request_body_from_raw_and_json_array_fallback() {
        let raw = tauri::ipc::InvokeBody::Raw(vec![137, 80, 78, 71]);
        assert_eq!(
            super::extract_binary_request_body(&raw).expect("raw body"),
            vec![137, 80, 78, 71]
        );

        let json_arr = tauri::ipc::InvokeBody::Json(serde_json::json!([137, 80, 78, 71]));
        assert_eq!(
            super::extract_binary_request_body(&json_arr).expect("json fallback"),
            vec![137, 80, 78, 71]
        );

        let bad_val = tauri::ipc::InvokeBody::Json(serde_json::json!([256]));
        assert!(super::extract_binary_request_body(&bad_val).is_err());
    }
}
