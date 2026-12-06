use crate::analysis::{
    binary_search_timestamp, compute_minimap_large, compute_minimap_small,
    compute_time_histogram_large_with_options, compute_time_histogram_small_with_options,
    sanitize_log_text, ExcerptBookmarkMeta, TextExcerptFormat, TextExcerptOptions,
    TextExcerptSource, TextExportExcerptResponse, TextMinimapResponse, TextTimeHistogramResponse,
    TextTimestampJumpResponse, TimeHistogramOptions,
};
use crate::encoding::{
    canonical_selected_name, detect_encoding, normalize_encoding_name, SUPPORTED_ENCODINGS,
};
use crate::filter::{
    scan_filter_large_chunked, scan_filter_large_with_state, scan_filter_small, CompiledFilter,
    FilterScanBudget, FilterScanRequest, LogLevelCounts, StackFollowState, TextFilterQuery,
    TextFilterSummary, TextFilteredViewportResponse, BG_STAGE_BATCH_BYTES, FIRST_STAGE_MAX_BYTES,
    FIRST_STAGE_TARGET_MATCHES, MAX_FILTER_MATCHES,
};
use crate::index::{
    is_utf16_encoding, LargeTextStorage, SmallTextStorage, TextLineSlice, SMALL_FILE_THRESHOLD,
};
use crate::json_tree::{
    inspect_json_children_large, inspect_json_children_small, read_json_node_large,
    read_json_node_small, TextJsonChildrenResponse, TextJsonNodeSliceResponse,
};
use crate::markdown::render_markdown_safe;
use crate::search::{
    find_next_large_indexed, find_next_small, search_large_handle, search_small_buffer,
    SearchParams,
};
use omniview_core::{
    AppError, CancelToken, ErrorCode, EventSink, LiveResourceStat, ResourceHandle,
};
use serde::{Deserialize, Serialize};
use std::io::{Read, SeekFrom};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextDocumentInfo {
    pub encoding: String,
    pub detected_encoding: String,
    pub supported_encodings: Vec<String>,
    pub total_lines: u64,
    pub indexing_complete: bool,
    pub is_markdown: bool,
    pub is_csv: bool,
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextViewportResponse {
    pub start_line: u64,
    pub total_lines: u64,
    pub indexing_complete: bool,
    pub lines: Vec<TextLineSlice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TailPollKind {
    Unchanged,
    Appended,
    Truncated,
    Rotated,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextTailPollResponse {
    pub kind: TailPollKind,
    pub total_lines: u64,
    pub added_lines: u64,
    pub file_size: u64,
    pub filtered_total_lines: Option<u64>,
}

enum TextStorage {
    Small(SmallTextStorage),
    Large(LargeTextStorage),
}

/// Upper bound of lines returned by one viewport read; callers needing more must page.
pub const MAX_VIEWPORT_LINES: usize = 500;
/// Leading lines rendered for Markdown files that exceed the small-file threshold.
pub const LARGE_MD_PREVIEW_LINES: usize = 2_000;
const LARGE_MD_PREVIEW_COLS: usize = 4096;
const LARGE_MD_PREVIEW_LINE_BYTES: usize = 256 * 1024;

struct MarkdownPreview {
    text: String,
    rendered_lines: usize,
    has_more: bool,
}

struct ActiveFilterState {
    generation: u64,
    query: TextFilterQuery,
    compiled: CompiledFilter,
    matched_lines: Vec<u64>,
    matched_offsets: Vec<u64>,
    scanned_lines: u64,
    level_counts: LogLevelCounts,
    truncated: bool,
    attached_stack_lines: u64,
    tail_stack_state: StackFollowState,
    pre_last_stack_state: StackFollowState,
    last_line_attached_stack: bool,
    scanning: bool,
    cancel: CancelToken,
}

pub struct ProgressiveFilterJob {
    generation: u64,
    compiled: CompiledFilter,
    encoding: String,
    next_byte: u64,
    next_line: u64,
    stack_state: StackFollowState,
}

pub struct TextViewerSession {
    handle: Arc<dyn ResourceHandle>,
    storage: RwLock<TextStorage>,
    detected_encoding: String,
    is_markdown: bool,
    is_csv: bool,
    last_stat: Mutex<Option<LiveResourceStat>>,
    active_filter: Mutex<Option<ActiveFilterState>>,
    filter_generation: AtomicU64,
}

impl TextViewerSession {
    pub fn open(handle: Arc<dyn ResourceHandle>, mime_or_ext: &str) -> Result<Self, AppError> {
        let ext_lower = mime_or_ext.to_ascii_lowercase();
        let is_markdown = matches!(ext_lower.as_str(), "md" | "markdown");
        let is_csv = matches!(ext_lower.as_str(), "csv" | "tsv");

        let live_stat = handle.live_stat().ok().flatten();
        let size_hint = live_stat
            .map(|s| s.size_bytes)
            .or_else(|| handle.size_bytes());
        let sample = read_sample(handle.as_ref(), 64 * 1024)?;
        let detected_encoding = detect_encoding(&sample).to_string();

        let is_small = size_hint
            .map(|sz| sz < SMALL_FILE_THRESHOLD)
            .unwrap_or_else(|| sample.len() < 64 * 1024);

        if is_small {
            let already_complete = size_hint
                .map(|sz| sz <= (64 * 1024) && sz as usize == sample.len())
                .unwrap_or_else(|| sample.len() < 64 * 1024);
            let all_bytes = if already_complete {
                sample
            } else {
                let mut reader = handle.open_reader()?;
                let mut buf = Vec::with_capacity(size_hint.unwrap_or(4096) as usize);
                reader
                    .read_to_end(&mut buf)
                    .map_err(|e| AppError::internal(format!("read small text: {e}")))?;
                buf
            };
            // File handle is dropped immediately -> zero Windows file lock!
            let actual_size = all_bytes.len() as u64;
            let initial_stat = live_stat.unwrap_or(LiveResourceStat {
                size_bytes: actual_size,
                modified_unix_nanos: None,
                created_unix_nanos: None,
            });
            let small = SmallTextStorage::from_bytes(all_bytes, detected_encoding.clone());
            return Ok(Self {
                handle,
                storage: RwLock::new(TextStorage::Small(small)),
                detected_encoding,
                is_markdown,
                is_csv,
                last_stat: Mutex::new(Some(initial_stat)),
                active_filter: Mutex::new(None),
                filter_generation: AtomicU64::new(0),
            });
        }

        let file_size = size_hint.unwrap_or(0);
        let initial_stat = live_stat.unwrap_or(LiveResourceStat {
            size_bytes: file_size,
            modified_unix_nanos: None,
            created_unix_nanos: None,
        });
        let large =
            LargeTextStorage::open(Arc::clone(&handle), file_size, detected_encoding.clone())?;
        Ok(Self {
            handle,
            storage: RwLock::new(TextStorage::Large(large)),
            detected_encoding,
            is_markdown,
            is_csv,
            last_stat: Mutex::new(Some(initial_stat)),
            active_filter: Mutex::new(None),
            filter_generation: AtomicU64::new(0),
        })
    }

    pub fn info(&self) -> TextDocumentInfo {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        let (total_lines, indexing_complete, encoding, file_size) = match &*storage {
            TextStorage::Small(small) => (
                small.total_lines(),
                true,
                small.encoding().to_string(),
                small.byte_len(),
            ),
            TextStorage::Large(large) => {
                let (lines, complete, enc) = large.snapshot_stats();
                (lines, complete, enc, large.file_size())
            }
        };

        let mut supported_encodings: Vec<String> = SUPPORTED_ENCODINGS
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        if !supported_encodings
            .iter()
            .any(|item| item.eq_ignore_ascii_case(&encoding))
        {
            supported_encodings.insert(0, encoding.clone());
        }

        TextDocumentInfo {
            encoding,
            detected_encoding: self.detected_encoding.clone(),
            supported_encodings,
            total_lines,
            indexing_complete,
            is_markdown: self.is_markdown,
            is_csv: self.is_csv,
            file_size,
        }
    }

    pub fn read_viewport(
        &self,
        start_line: u64,
        line_count: usize,
        col_start: usize,
        max_cols: usize,
    ) -> Result<TextViewportResponse, AppError> {
        let clamped_count = line_count.clamp(1, MAX_VIEWPORT_LINES);
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => {
                let lines = small.read_viewport(start_line, clamped_count, col_start, max_cols);
                Ok(TextViewportResponse {
                    start_line,
                    total_lines: small.total_lines(),
                    indexing_complete: true,
                    lines,
                })
            }
            TextStorage::Large(large) => {
                let (mut total_lines, mut indexing_complete, _) = large.snapshot_stats();
                if !indexing_complete
                    && start_line.saturating_add(clamped_count as u64) > total_lines
                {
                    total_lines = large.complete_background_index(&CancelToken::new())?;
                    indexing_complete = true;
                }
                let lines = large.read_viewport(start_line, clamped_count, col_start, max_cols)?;
                Ok(TextViewportResponse {
                    start_line,
                    total_lines,
                    indexing_complete,
                    lines,
                })
            }
        }
    }

    pub fn set_encoding(&self, encoding_name: &str) -> Result<TextDocumentInfo, AppError> {
        let Some(enc) = normalize_encoding_name(encoding_name) else {
            return Err(AppError::new(
                ErrorCode::EncodingDetectionFailed,
                serde_json::json!({ "encoding": encoding_name }),
                true,
            ));
        };
        let canonical = canonical_selected_name(encoding_name, enc);

        {
            let mut storage = self.storage.write().unwrap_or_else(|p| p.into_inner());
            match &mut *storage {
                TextStorage::Small(small) => {
                    small.set_encoding(canonical);
                }
                TextStorage::Large(large) => {
                    let _ = large.set_encoding(canonical)?;
                }
            }
        }

        let existing_query = {
            let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            guard.as_ref().map(|f| f.query.clone())
        };
        if let Some(q) = existing_query {
            let _ = self.apply_filter(q, &CancelToken::new())?;
        }

        Ok(self.info())
    }

    /// Reads line previews at `(line_number, byte_offset)` anchors in O(1) for large files without blocking.
    /// Returns `None` for any anchor whose line/offset is out of bounds (e.g. file truncated externally).
    pub fn read_lines_at_anchors(
        &self,
        anchors: &[(u64, u64)],
        max_cols: usize,
    ) -> Result<Vec<Option<TextLineSlice>>, AppError> {
        if anchors.is_empty() {
            return Ok(Vec::new());
        }
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => {
                let total = small.total_lines();
                let mut out = Vec::with_capacity(anchors.len());
                for &(line_number, _) in anchors {
                    if line_number < total {
                        out.push(
                            small
                                .read_viewport(line_number, 1, 0, max_cols)
                                .into_iter()
                                .next(),
                        );
                    } else {
                        out.push(None);
                    }
                }
                Ok(out)
            }
            TextStorage::Large(large) => {
                let file_size = large.file_size();
                let (total_lines, _, _) = large.snapshot_stats();
                let mut out = Vec::with_capacity(anchors.len());
                for &(line_number, byte_offset) in anchors {
                    if byte_offset >= file_size {
                        out.push(None);
                    } else if line_number > 0 && byte_offset == 0 {
                        if line_number < total_lines {
                            out.push(
                                large
                                    .read_lines_by_numbers(&[line_number], 0, max_cols)?
                                    .into_iter()
                                    .next(),
                            );
                        } else {
                            out.push(None);
                        }
                    } else {
                        out.push(
                            large
                                .read_lines_at_offsets(&[(line_number, byte_offset)], 0, max_cols)?
                                .into_iter()
                                .next(),
                        );
                    }
                }
                Ok(out)
            }
        }
    }

    pub fn complete_background_index(&self, cancel: &CancelToken) -> Result<(u64, bool), AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => Ok((small.total_lines(), true)),
            TextStorage::Large(large) => {
                let total = large.complete_background_index(cancel)?;
                let (_, complete, _) = large.snapshot_stats();
                Ok((total, complete))
            }
        }
    }

    pub fn render_markdown(&self) -> Result<String, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => Ok(render_markdown_safe(&small.full_decoded_text())),
            TextStorage::Large(_) => {
                drop(storage);
                let preview = self.read_markdown_preview_lines(LARGE_MD_PREVIEW_LINES)?;
                let mut html = render_markdown_safe(&preview.text);
                if preview.has_more {
                    // The marker is appended after sanitization; it carries the real rendered line count
                    // so the UI never claims more coverage than was actually rendered.
                    html.push_str(&format!(
                        r#"<div data-testid="md-large-truncated-marker" data-md-truncated="true" data-md-preview-lines="{}"></div>"#,
                        preview.rendered_lines
                    ));
                }
                Ok(html)
            }
        }
    }

    /// Reads up to `limit` leading lines in viewport-sized pages (the viewport is clamped to
    /// `MAX_VIEWPORT_LINES`), restoring over-long lines so the preview is a faithful prefix.
    fn read_markdown_preview_lines(&self, limit: usize) -> Result<MarkdownPreview, AppError> {
        let mut parts: Vec<String> = Vec::with_capacity(limit.min(4096));
        let mut next: u64 = 0;
        let mut has_more = false;
        loop {
            let remaining = limit - parts.len();
            if remaining == 0 {
                let vp = self.read_viewport(next, 1, 0, 1)?;
                has_more = has_more || !vp.lines.is_empty();
                break;
            }
            let vp = self.read_viewport(
                next,
                remaining.min(MAX_VIEWPORT_LINES),
                0,
                LARGE_MD_PREVIEW_COLS,
            )?;
            if vp.lines.is_empty() {
                break;
            }
            next += vp.lines.len() as u64;
            for line in vp.lines {
                if line.truncated {
                    let full =
                        self.read_full_line(line.line_number, LARGE_MD_PREVIEW_LINE_BYTES)?;
                    match full {
                        Some(full) if !full.truncated => parts.push(full.text),
                        _ => {
                            // A single line beyond the byte budget cannot be rendered faithfully.
                            parts.push(line.text);
                            has_more = true;
                        }
                    }
                } else {
                    parts.push(line.text);
                }
            }
            if vp.indexing_complete && next >= vp.total_lines {
                break;
            }
        }
        let rendered_lines = parts.len();
        Ok(MarkdownPreview {
            text: parts.join("\n"),
            rendered_lines,
            has_more,
        })
    }

    pub fn validate_search(
        query: &str,
        exclude: &str,
        case_sensitive: bool,
        use_regex: bool,
    ) -> Result<(), AppError> {
        Self::validate_search_multi(
            query,
            &[],
            exclude,
            &[],
            crate::filter::FilterCombineMode::All,
            case_sensitive,
            use_regex,
        )
    }

    pub fn validate_search_multi(
        query: &str,
        include_terms: &[String],
        exclude: &str,
        exclude_terms: &[String],
        include_mode: crate::filter::FilterCombineMode,
        case_sensitive: bool,
        use_regex: bool,
    ) -> Result<(), AppError> {
        let _ = CompiledFilter::compile_search_multi(
            query,
            include_terms,
            exclude,
            exclude_terms,
            include_mode,
            case_sensitive,
            use_regex,
        )?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn search(
        &self,
        query: &str,
        exclude: &str,
        case_sensitive: bool,
        use_regex: bool,
        doc_id: u64,
        request_id: u64,
        cancel: &CancelToken,
        sink: &dyn EventSink,
    ) -> Result<usize, AppError> {
        self.search_multi(
            query,
            &[],
            exclude,
            &[],
            crate::filter::FilterCombineMode::All,
            case_sensitive,
            use_regex,
            doc_id,
            request_id,
            cancel,
            sink,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn search_multi(
        &self,
        query: &str,
        include_terms: &[String],
        exclude: &str,
        exclude_terms: &[String],
        include_mode: crate::filter::FilterCombineMode,
        case_sensitive: bool,
        use_regex: bool,
        doc_id: u64,
        request_id: u64,
        cancel: &CancelToken,
        sink: &dyn EventSink,
    ) -> Result<usize, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => {
                let params = SearchParams {
                    encoding: small.encoding(),
                    query,
                    include_terms,
                    exclude,
                    exclude_terms,
                    include_mode,
                    case_sensitive,
                    use_regex,
                    doc_id,
                    request_id,
                };
                search_small_buffer(small.raw_bytes(), &params, cancel, sink)
            }
            TextStorage::Large(large) => {
                let (_, _, encoding) = large.snapshot_stats();
                let params = SearchParams {
                    encoding: &encoding,
                    query,
                    include_terms,
                    exclude,
                    exclude_terms,
                    include_mode,
                    case_sensitive,
                    use_regex,
                    doc_id,
                    request_id,
                };
                search_large_handle(large.handle().as_ref(), &params, cancel, sink)
            }
        }
    }

    pub fn apply_filter(
        &self,
        query: TextFilterQuery,
        cancel: &CancelToken,
    ) -> Result<TextFilterSummary, AppError> {
        let gen = self.filter_generation.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(prev) = guard.as_ref() {
                prev.cancel.cancel();
            }
            if query.is_empty() {
                *guard = None;
                drop(guard);
                let info = self.info();
                return Ok(TextFilterSummary {
                    active: false,
                    matched_lines: info.total_lines,
                    scanned_lines: info.total_lines,
                    level_counts: LogLevelCounts::default(),
                    truncated: false,
                    attached_stack_lines: 0,
                    scanning: false,
                });
            }
        }

        let compiled = CompiledFilter::compile(&query)?;
        let scan_out = {
            let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
            match &*storage {
                TextStorage::Small(small) => {
                    scan_filter_small(small.raw_bytes(), small.encoding(), &compiled, cancel)
                }
                TextStorage::Large(large) => {
                    let (_, _, encoding) = large.snapshot_stats();
                    scan_filter_large_with_state(
                        large.handle().as_ref(),
                        &encoding,
                        &compiled,
                        0,
                        0,
                        StackFollowState::default(),
                        cancel,
                    )?
                }
            }
        };

        if cancel.is_cancelled() || self.filter_generation.load(Ordering::Acquire) != gen {
            let info = self.info();
            return Ok(TextFilterSummary {
                active: false,
                matched_lines: info.total_lines,
                scanned_lines: scan_out.scanned_lines,
                level_counts: scan_out.level_counts,
                truncated: scan_out.truncated,
                attached_stack_lines: 0,
                scanning: false,
            });
        }

        let summary = TextFilterSummary {
            active: true,
            matched_lines: scan_out.matched_lines.len() as u64,
            scanned_lines: scan_out.scanned_lines,
            level_counts: scan_out.level_counts.clone(),
            truncated: scan_out.truncated,
            attached_stack_lines: scan_out.attached_stack_lines,
            scanning: false,
        };

        let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(ActiveFilterState {
            generation: gen,
            query,
            compiled,
            matched_lines: scan_out.matched_lines,
            matched_offsets: scan_out.matched_offsets,
            scanned_lines: scan_out.scanned_lines,
            level_counts: scan_out.level_counts,
            truncated: scan_out.truncated,
            attached_stack_lines: scan_out.attached_stack_lines,
            tail_stack_state: scan_out.end_stack_state,
            pre_last_stack_state: scan_out.pre_last_stack_state,
            last_line_attached_stack: scan_out.last_line_attached_stack,
            scanning: false,
            cancel: cancel.clone(),
        });

        Ok(summary)
    }

    pub fn start_filter_progressive(
        &self,
        query: TextFilterQuery,
        cancel: &CancelToken,
    ) -> Result<(TextFilterSummary, Option<ProgressiveFilterJob>), AppError> {
        let gen = self.filter_generation.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(prev) = guard.as_ref() {
                prev.cancel.cancel();
            }
            if query.is_empty() {
                *guard = None;
                drop(guard);
                let info = self.info();
                return Ok((
                    TextFilterSummary {
                        active: false,
                        matched_lines: info.total_lines,
                        scanned_lines: info.total_lines,
                        level_counts: LogLevelCounts::default(),
                        truncated: false,
                        attached_stack_lines: 0,
                        scanning: false,
                    },
                    None,
                ));
            }
        }

        let compiled = CompiledFilter::compile(&query)?;
        let large_encoding_opt = {
            let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
            match &*storage {
                TextStorage::Small(small) => {
                    let scan_out =
                        scan_filter_small(small.raw_bytes(), small.encoding(), &compiled, cancel);
                    if cancel.is_cancelled()
                        || self.filter_generation.load(Ordering::Acquire) != gen
                    {
                        let info = self.info();
                        return Ok((
                            TextFilterSummary {
                                active: false,
                                matched_lines: info.total_lines,
                                scanned_lines: scan_out.scanned_lines,
                                level_counts: scan_out.level_counts,
                                truncated: scan_out.truncated,
                                attached_stack_lines: 0,
                                scanning: false,
                            },
                            None,
                        ));
                    }
                    let summary = TextFilterSummary {
                        active: true,
                        matched_lines: scan_out.matched_lines.len() as u64,
                        scanned_lines: scan_out.scanned_lines,
                        level_counts: scan_out.level_counts.clone(),
                        truncated: scan_out.truncated,
                        attached_stack_lines: scan_out.attached_stack_lines,
                        scanning: false,
                    };
                    let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
                    *guard = Some(ActiveFilterState {
                        generation: gen,
                        query,
                        compiled,
                        matched_lines: scan_out.matched_lines,
                        matched_offsets: scan_out.matched_offsets,
                        scanned_lines: scan_out.scanned_lines,
                        level_counts: scan_out.level_counts,
                        truncated: scan_out.truncated,
                        attached_stack_lines: scan_out.attached_stack_lines,
                        tail_stack_state: scan_out.end_stack_state,
                        pre_last_stack_state: scan_out.pre_last_stack_state,
                        last_line_attached_stack: scan_out.last_line_attached_stack,
                        scanning: false,
                        cancel: cancel.clone(),
                    });
                    return Ok((summary, None));
                }
                TextStorage::Large(large) => Some(large.snapshot_stats().2),
            }
        };

        let encoding = large_encoding_opt.unwrap_or_else(|| "UTF-8".to_string());
        let budget = if is_utf16_encoding(&encoding) {
            FilterScanBudget::UNBOUNDED
        } else {
            FilterScanBudget {
                max_matches: Some(FIRST_STAGE_TARGET_MATCHES),
                max_bytes: Some(FIRST_STAGE_MAX_BYTES),
            }
        };

        let scan_out = scan_filter_large_chunked(
            self.handle.as_ref(),
            &encoding,
            &compiled,
            FilterScanRequest {
                start_byte: 0,
                start_line_number: 0,
                initial_stack_state: StackFollowState::default(),
                budget,
            },
            cancel,
        )?;

        if cancel.is_cancelled() || self.filter_generation.load(Ordering::Acquire) != gen {
            let info = self.info();
            return Ok((
                TextFilterSummary {
                    active: false,
                    matched_lines: info.total_lines,
                    scanned_lines: scan_out.scanned_lines,
                    level_counts: scan_out.level_counts,
                    truncated: scan_out.truncated,
                    attached_stack_lines: 0,
                    scanning: false,
                },
                None,
            ));
        }

        let scanning = !scan_out.reached_eof && !scan_out.truncated;
        let summary = TextFilterSummary {
            active: true,
            matched_lines: scan_out.matched_lines.len() as u64,
            scanned_lines: scan_out.scanned_lines,
            level_counts: scan_out.level_counts.clone(),
            truncated: scan_out.truncated,
            attached_stack_lines: scan_out.attached_stack_lines,
            scanning,
        };

        let job = if scanning {
            Some(ProgressiveFilterJob {
                generation: gen,
                compiled: compiled.clone(),
                encoding,
                next_byte: scan_out.next_byte_offset,
                next_line: scan_out.next_line_number,
                stack_state: scan_out.end_stack_state,
            })
        } else {
            None
        };

        let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(ActiveFilterState {
            generation: gen,
            query,
            compiled,
            matched_lines: scan_out.matched_lines,
            matched_offsets: scan_out.matched_offsets,
            scanned_lines: scan_out.scanned_lines,
            level_counts: scan_out.level_counts,
            truncated: scan_out.truncated,
            attached_stack_lines: scan_out.attached_stack_lines,
            tail_stack_state: scan_out.end_stack_state,
            pre_last_stack_state: scan_out.pre_last_stack_state,
            last_line_attached_stack: scan_out.last_line_attached_stack,
            scanning,
            cancel: cancel.clone(),
        });

        Ok((summary, job))
    }

    pub fn run_progressive_filter_job(
        &self,
        mut job: ProgressiveFilterJob,
        cancel: &CancelToken,
    ) -> Result<(), AppError> {
        loop {
            if cancel.is_cancelled()
                || self.filter_generation.load(Ordering::Acquire) != job.generation
            {
                break;
            }

            let out = match scan_filter_large_chunked(
                self.handle.as_ref(),
                &job.encoding,
                &job.compiled,
                FilterScanRequest {
                    start_byte: job.next_byte,
                    start_line_number: job.next_line,
                    initial_stack_state: job.stack_state,
                    budget: FilterScanBudget {
                        max_matches: None,
                        max_bytes: Some(BG_STAGE_BATCH_BYTES),
                    },
                },
                cancel,
            ) {
                Ok(out) => out,
                Err(err) => {
                    let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
                    if let Some(state) = guard.as_mut() {
                        if state.generation == job.generation {
                            state.scanning = false;
                        }
                    }
                    return Err(err);
                }
            };

            if cancel.is_cancelled()
                || self.filter_generation.load(Ordering::Acquire) != job.generation
            {
                break;
            }

            let mut done = false;
            {
                let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
                let Some(state) = guard.as_mut() else {
                    break;
                };
                if state.generation != job.generation {
                    break;
                }

                let track_offsets = state.matched_offsets.len() == state.matched_lines.len()
                    && out.matched_offsets.len() == out.matched_lines.len();
                for (i, ln) in out.matched_lines.into_iter().enumerate() {
                    if state.matched_lines.len() < MAX_FILTER_MATCHES {
                        state.matched_lines.push(ln);
                        if track_offsets {
                            state.matched_offsets.push(out.matched_offsets[i]);
                        }
                        if out.matched_is_attached.get(i).copied().unwrap_or(false) {
                            state.attached_stack_lines += 1;
                        }
                    } else {
                        state.truncated = true;
                        break;
                    }
                }
                state.scanned_lines += out.scanned_lines;
                state.level_counts.error += out.level_counts.error;
                state.level_counts.warn += out.level_counts.warn;
                state.level_counts.info += out.level_counts.info;
                state.level_counts.debug += out.level_counts.debug;
                state.level_counts.other += out.level_counts.other;
                state.truncated = state.truncated || out.truncated;
                state.tail_stack_state = out.end_stack_state;
                state.pre_last_stack_state = out.pre_last_stack_state;
                state.last_line_attached_stack = out.last_line_attached_stack;

                if out.reached_eof || state.truncated {
                    state.scanning = false;
                    done = true;
                }
            }

            if done {
                return Ok(());
            }

            job.next_byte = out.next_byte_offset;
            job.next_line = out.next_line_number;
            job.stack_state = out.end_stack_state;
        }

        let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(state) = guard.as_mut() {
            if state.generation == job.generation {
                state.scanning = false;
            }
        }
        Ok(())
    }

    pub fn filter_status(&self) -> TextFilterSummary {
        let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(state) = guard.as_ref() {
            return TextFilterSummary {
                active: true,
                matched_lines: state.matched_lines.len() as u64,
                scanned_lines: state.scanned_lines,
                level_counts: state.level_counts.clone(),
                truncated: state.truncated,
                attached_stack_lines: state.attached_stack_lines,
                scanning: state.scanning,
            };
        }
        drop(guard);
        let info = self.info();
        TextFilterSummary {
            active: false,
            matched_lines: info.total_lines,
            scanned_lines: info.total_lines,
            level_counts: LogLevelCounts::default(),
            truncated: false,
            attached_stack_lines: 0,
            scanning: false,
        }
    }

    pub fn read_filtered_viewport(
        &self,
        start_index: u64,
        line_count: usize,
        col_start: usize,
        max_cols: usize,
    ) -> Result<TextFilteredViewportResponse, AppError> {
        let clamped_count = line_count.clamp(1, MAX_VIEWPORT_LINES);
        let (slice_nums, slice_pairs, total_matched) = {
            let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            let Some(state) = guard.as_ref() else {
                drop(guard);
                let vp = self.read_viewport(start_index, clamped_count, col_start, max_cols)?;
                return Ok(TextFilteredViewportResponse {
                    start_index,
                    total_matched: vp.total_lines,
                    total_lines: vp.total_lines,
                    lines: vp.lines,
                });
            };
            let total = state.matched_lines.len();
            let s = (start_index as usize).min(total);
            let e = (s.saturating_add(clamped_count)).min(total);
            let nums = state.matched_lines[s..e].to_vec();
            let pairs = if state.matched_offsets.len() == state.matched_lines.len() {
                Some(
                    nums.iter()
                        .copied()
                        .zip(state.matched_offsets[s..e].iter().copied())
                        .collect::<Vec<_>>(),
                )
            } else {
                None
            };
            (nums, pairs, total as u64)
        };

        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        let (total_lines, lines) = match &*storage {
            TextStorage::Small(small) => (
                small.total_lines(),
                small.read_lines_by_numbers(&slice_nums, col_start, max_cols),
            ),
            TextStorage::Large(large) => {
                if let Some(pairs) = slice_pairs {
                    let (total, _, _) = large.snapshot_stats();
                    (
                        total,
                        large.read_lines_at_offsets(&pairs, col_start, max_cols)?,
                    )
                } else {
                    let (mut total, complete, _) = large.snapshot_stats();
                    if !complete && slice_nums.iter().any(|&n| n >= total) {
                        total = large.complete_background_index(&CancelToken::new())?;
                    }
                    (
                        total,
                        large.read_lines_by_numbers(&slice_nums, col_start, max_cols)?,
                    )
                }
            }
        };

        Ok(TextFilteredViewportResponse {
            start_index,
            total_matched,
            total_lines,
            lines,
        })
    }

    pub fn read_context_lines(
        &self,
        center_line: u64,
        before: usize,
        after: usize,
        col_start: usize,
        max_cols: usize,
    ) -> Result<Vec<TextLineSlice>, AppError> {
        let before_clamped = before.min(100) as u64;
        let after_clamped = after.min(100) as u64;
        let start = center_line.saturating_sub(before_clamped);
        let count = (before_clamped + 1 + after_clamped).min(201) as usize;
        let vp = self.read_viewport(start, count, col_start, max_cols)?;
        Ok(vp.lines)
    }

    pub fn read_lines_by_numbers(
        &self,
        line_numbers: &[u64],
        col_start: usize,
        max_cols: usize,
    ) -> Result<Vec<TextLineSlice>, AppError> {
        if line_numbers.is_empty() {
            return Ok(Vec::new());
        }
        let capped_len = line_numbers.len().min(200);
        let target_nums = &line_numbers[..capped_len];
        let clamped_cols = max_cols.clamp(16, 4096);
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => {
                Ok(small.read_lines_by_numbers(target_nums, col_start, clamped_cols))
            }
            TextStorage::Large(large) => {
                let (total, complete, _) = large.snapshot_stats();
                if !complete && target_nums.iter().any(|&n| n >= total) {
                    let _ = large.complete_background_index(&CancelToken::new())?;
                }
                large.read_lines_by_numbers(target_nums, col_start, clamped_cols)
            }
        }
    }

    pub fn read_full_line(
        &self,
        line_number: u64,
        max_bytes: usize,
    ) -> Result<Option<TextLineSlice>, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => Ok(small.read_full_line(line_number, max_bytes)),
            TextStorage::Large(large) => {
                let (total, complete, _) = large.snapshot_stats();
                if !complete && line_number >= total {
                    let _ = large.complete_background_index(&CancelToken::new())?;
                }
                large.read_full_line(line_number, max_bytes)
            }
        }
    }

    pub fn inspect_json_children(
        &self,
        start_byte: u64,
        end_byte: u64,
        offset: u64,
        limit: usize,
    ) -> Result<TextJsonChildrenResponse, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => {
                inspect_json_children_small(small.raw_bytes(), start_byte, end_byte, offset, limit)
            }
            TextStorage::Large(large) => inspect_json_children_large(
                large.handle().as_ref(),
                large.file_size(),
                start_byte,
                end_byte,
                offset,
                limit,
            ),
        }
    }

    pub fn read_json_node(
        &self,
        start_byte: u64,
        end_byte: u64,
        max_bytes: usize,
    ) -> Result<TextJsonNodeSliceResponse, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => Ok(read_json_node_small(
                small.raw_bytes(),
                start_byte,
                end_byte,
                max_bytes,
            )),
            TextStorage::Large(large) => read_json_node_large(
                large.handle().as_ref(),
                large.file_size(),
                start_byte,
                end_byte,
                max_bytes,
            ),
        }
    }

    pub fn poll_tail(&self) -> Result<TextTailPollResponse, AppError> {
        let stat_res = self.handle.live_stat();
        let new_stat = match stat_res {
            Ok(Some(st)) => st,
            Ok(None) => {
                let info = self.info();
                return Ok(TextTailPollResponse {
                    kind: TailPollKind::Unchanged,
                    total_lines: info.total_lines,
                    added_lines: 0,
                    file_size: info.file_size,
                    filtered_total_lines: self.current_filtered_total(),
                });
            }
            Err(err) if err.code == ErrorCode::FileNotFound => {
                // Transient gap during log rotation
                let info = self.info();
                return Ok(TextTailPollResponse {
                    kind: TailPollKind::Unchanged,
                    total_lines: info.total_lines,
                    added_lines: 0,
                    file_size: info.file_size,
                    filtered_total_lines: self.current_filtered_total(),
                });
            }
            Err(err) => return Err(err),
        };

        let prev_stat = *self.last_stat.lock().unwrap_or_else(|p| p.into_inner());
        let prev_size = prev_stat.map(|s| s.size_bytes).unwrap_or(0);
        let created_changed = matches!(
            (prev_stat.and_then(|s| s.created_unix_nanos), new_stat.created_unix_nanos),
            (Some(a), Some(b)) if a != b
        );
        let modified_changed = matches!(
            (prev_stat.and_then(|s| s.modified_unix_nanos), new_stat.modified_unix_nanos),
            (Some(a), Some(b)) if a != b
        );

        let mut kind = if created_changed {
            TailPollKind::Rotated
        } else if new_stat.size_bytes < prev_size {
            TailPollKind::Truncated
        } else if new_stat.size_bytes > prev_size || (modified_changed && prev_size > 0) {
            TailPollKind::Appended
        } else {
            TailPollKind::Unchanged
        };

        // Verify tail-byte continuity to catch Windows NTFS file rotation (creation-time tunneling)
        if kind == TailPollKind::Appended && prev_size > 0 {
            let check_len = prev_size.min(64);
            let check_start = prev_size - check_len;
            let expected_tail = {
                let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
                match &*storage {
                    TextStorage::Small(small) => {
                        small.raw_bytes()[check_start as usize..prev_size as usize].to_vec()
                    }
                    TextStorage::Large(large) => {
                        large.read_cached_tail(check_start, check_len as usize)?
                    }
                }
            };
            let actual_tail = read_range_from_handle(self.handle.as_ref(), check_start, check_len)?;
            if actual_tail != expected_tail {
                kind = TailPollKind::Rotated;
            } else if new_stat.size_bytes == prev_size {
                kind = TailPollKind::Unchanged;
            }
        }

        if kind == TailPollKind::Unchanged {
            let info = self.info();
            return Ok(TextTailPollResponse {
                kind: TailPollKind::Unchanged,
                total_lines: info.total_lines,
                added_lines: 0,
                file_size: info.file_size,
                filtered_total_lines: self.current_filtered_total(),
            });
        }

        if matches!(kind, TailPollKind::Rotated | TailPollKind::Truncated) {
            let encoding = self.info().encoding;
            {
                let mut storage = self.storage.write().unwrap_or_else(|p| p.into_inner());
                if new_stat.size_bytes < SMALL_FILE_THRESHOLD {
                    let all_bytes = read_full_handle(self.handle.as_ref())?;
                    match &mut *storage {
                        TextStorage::Small(small) => small.replace_bytes(all_bytes),
                        TextStorage::Large(_) => {
                            *storage = TextStorage::Small(SmallTextStorage::from_bytes(
                                all_bytes,
                                encoding.clone(),
                            ));
                        }
                    }
                } else {
                    match &mut *storage {
                        TextStorage::Large(large) => {
                            let _ = large.reset_for_new_size(new_stat.size_bytes)?;
                        }
                        TextStorage::Small(_) => {
                            let large = LargeTextStorage::open(
                                Arc::clone(&self.handle),
                                new_stat.size_bytes,
                                encoding.clone(),
                            )?;
                            let _ = large.complete_background_index(&CancelToken::new())?;
                            *storage = TextStorage::Large(large);
                        }
                    }
                }
            }

            *self.last_stat.lock().unwrap_or_else(|p| p.into_inner()) = Some(new_stat);

            let active_query = {
                let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
                guard.as_ref().map(|f| f.query.clone())
            };
            if let Some(q) = active_query {
                let _ = self.apply_filter(q, &CancelToken::new())?;
            }

            let info = self.info();
            return Ok(TextTailPollResponse {
                kind,
                total_lines: info.total_lines,
                added_lines: info.total_lines,
                file_size: info.file_size,
                filtered_total_lines: self.current_filtered_total(),
            });
        }

        // TailPollKind::Appended
        let old_total_lines = self.info().total_lines;
        let encoding = self.info().encoding;
        let added_lines = {
            let mut storage = self.storage.write().unwrap_or_else(|p| p.into_inner());
            if new_stat.size_bytes >= SMALL_FILE_THRESHOLD
                && matches!(&*storage, TextStorage::Small(_))
            {
                let large = LargeTextStorage::open(
                    Arc::clone(&self.handle),
                    new_stat.size_bytes,
                    encoding.clone(),
                )?;
                let new_total = large.complete_background_index(&CancelToken::new())?;
                *storage = TextStorage::Large(large);
                new_total.saturating_sub(old_total_lines)
            } else {
                match &mut *storage {
                    TextStorage::Small(small) => {
                        let extra = read_range_from_handle(
                            self.handle.as_ref(),
                            prev_size,
                            new_stat.size_bytes - prev_size,
                        )?;
                        small.append_bytes(&extra)
                    }
                    TextStorage::Large(large) => large.sync_appended(new_stat.size_bytes)?,
                }
            }
        };

        *self.last_stat.lock().unwrap_or_else(|p| p.into_inner()) = Some(new_stat);
        self.refresh_filter_after_append(old_total_lines)?;

        let info = self.info();
        Ok(TextTailPollResponse {
            kind: TailPollKind::Appended,
            total_lines: info.total_lines,
            added_lines,
            file_size: info.file_size,
            filtered_total_lines: self.current_filtered_total(),
        })
    }

    fn current_filtered_total(&self) -> Option<u64> {
        let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
        guard.as_ref().map(|f| f.matched_lines.len() as u64)
    }

    fn refresh_filter_after_append(&self, old_total_lines: u64) -> Result<(), AppError> {
        let filter_snapshot = {
            let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            guard.as_ref().map(|f| {
                (
                    f.compiled.clone(),
                    if old_total_lines > 0 {
                        f.pre_last_stack_state
                    } else {
                        f.tail_stack_state
                    },
                )
            })
        };
        let Some((compiled, initial_stack_state)) = filter_snapshot else {
            return Ok(());
        };

        // Re-evaluate from the previously last line (in case a partial line was completed) onwards.
        let start_line = old_total_lines.saturating_sub(1);
        let tail_start_byte = {
            let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
            match &*storage {
                TextStorage::Small(small) => {
                    let slices = small.read_lines_by_numbers(&[start_line], 0, 16);
                    slices.first().map(|s| s.byte_offset).unwrap_or(0)
                }
                TextStorage::Large(large) => large.line_start_offset(start_line)?,
            }
        };

        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        let tail_out = match &*storage {
            TextStorage::Small(small) => {
                // Re-scan only lines from start_line in small buffer
                let total = small.total_lines();
                let nums: Vec<u64> = (start_line..total).collect();
                let slices = small.read_lines_by_numbers(&nums, 0, 1024);
                let mut matched = Vec::new();
                let mut matched_offsets = Vec::new();
                let mut matched_is_attached = Vec::new();
                let mut counts = LogLevelCounts::default();
                let mut stack_state = initial_stack_state;
                let mut pre_last_stack_state = stack_state;
                let mut last_line_attached_stack = false;
                let mut attached_stack_lines = 0u64;
                for slice in slices {
                    pre_last_stack_state = stack_state;
                    let (ok, is_attached, counts_for_facet, lvl) =
                        stack_state.eval_line(&slice.text, &compiled);
                    if counts_for_facet {
                        counts.record(lvl);
                    }
                    last_line_attached_stack = false;
                    if ok {
                        matched.push(slice.line_number);
                        matched_offsets.push(slice.byte_offset);
                        matched_is_attached.push(is_attached);
                        if is_attached {
                            attached_stack_lines += 1;
                            last_line_attached_stack = true;
                        }
                    }
                }
                crate::filter::FilterScanOutput {
                    matched_lines: matched,
                    matched_offsets,
                    matched_is_attached,
                    scanned_lines: nums.len() as u64,
                    level_counts: counts,
                    truncated: false,
                    attached_stack_lines,
                    end_stack_state: stack_state,
                    pre_last_stack_state,
                    last_line_attached_stack,
                    next_byte_offset: small.byte_len(),
                    next_line_number: total,
                    reached_eof: true,
                }
            }
            TextStorage::Large(large) => {
                let (_, _, encoding) = large.snapshot_stats();
                scan_filter_large_with_state(
                    large.handle().as_ref(),
                    &encoding,
                    &compiled,
                    tail_start_byte,
                    start_line,
                    initial_stack_state,
                    &CancelToken::new(),
                )?
            }
        };
        drop(storage);

        // Also determine previous boundary line's level if we overlapped by 1 line so level_counts stays exact
        let mut guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(state) = guard.as_mut() {
            let mut removed_attached = false;
            let track_offsets = state.matched_offsets.len() == state.matched_lines.len()
                && tail_out.matched_offsets.len() == tail_out.matched_lines.len();
            while state.matched_lines.last().copied() >= Some(start_line) {
                let popped = state.matched_lines.pop();
                if state.matched_offsets.len() > state.matched_lines.len() {
                    let _ = state.matched_offsets.pop();
                }
                if popped == Some(start_line) && state.last_line_attached_stack {
                    removed_attached = true;
                }
            }
            if removed_attached {
                state.attached_stack_lines = state.attached_stack_lines.saturating_sub(1);
            }
            for (i, ln) in tail_out.matched_lines.into_iter().enumerate() {
                if state.matched_lines.len() < MAX_FILTER_MATCHES {
                    state.matched_lines.push(ln);
                    if track_offsets {
                        state.matched_offsets.push(tail_out.matched_offsets[i]);
                    }
                    if tail_out
                        .matched_is_attached
                        .get(i)
                        .copied()
                        .unwrap_or(false)
                    {
                        state.attached_stack_lines += 1;
                    }
                } else {
                    state.truncated = true;
                    break;
                }
            }
            state.tail_stack_state = tail_out.end_stack_state;
            state.pre_last_stack_state = tail_out.pre_last_stack_state;
            state.last_line_attached_stack = tail_out.last_line_attached_stack;
            // Note: level_counts on tail append accumulates new lines; subtract 1 overlap if start_line was already counted
            if old_total_lines > 0 && state.scanned_lines >= 1 {
                let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
                let prev_slice = match &*storage {
                    TextStorage::Small(small) => small.read_lines_by_numbers(&[start_line], 0, 512),
                    TextStorage::Large(large) => {
                        large.read_lines_by_numbers(&[start_line], 0, 512)?
                    }
                };
                if let Some(first_re) = prev_slice.first() {
                    let (was_counted, lvl) = compiled.matches_non_level_criteria(&first_re.text);
                    if was_counted {
                        match lvl {
                            crate::filter::LogLevel::Error if state.level_counts.error > 0 => {
                                state.level_counts.error -= 1;
                            }
                            crate::filter::LogLevel::Warn if state.level_counts.warn > 0 => {
                                state.level_counts.warn -= 1;
                            }
                            crate::filter::LogLevel::Info if state.level_counts.info > 0 => {
                                state.level_counts.info -= 1;
                            }
                            crate::filter::LogLevel::Debug if state.level_counts.debug > 0 => {
                                state.level_counts.debug -= 1;
                            }
                            crate::filter::LogLevel::Other if state.level_counts.other > 0 => {
                                state.level_counts.other -= 1;
                            }
                            _ => {}
                        }
                    }
                }
                state.scanned_lines = state.scanned_lines.saturating_sub(1);
            }
            state.level_counts.error += tail_out.level_counts.error;
            state.level_counts.warn += tail_out.level_counts.warn;
            state.level_counts.info += tail_out.level_counts.info;
            state.level_counts.debug += tail_out.level_counts.debug;
            state.level_counts.other += tail_out.level_counts.other;
            state.scanned_lines += tail_out.scanned_lines;
            state.truncated = state.truncated || tail_out.truncated;
        }
        Ok(())
    }

    pub fn jump_to_timestamp(&self, query: &str) -> Result<TextTimestampJumpResponse, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        let total_lines = match &*storage {
            TextStorage::Small(small) => small.total_lines(),
            TextStorage::Large(large) => {
                let (total, complete, _) = large.snapshot_stats();
                if !complete {
                    large.complete_background_index(&CancelToken::new())?
                } else {
                    total
                }
            }
        };
        binary_search_timestamp(total_lines, query, |line_no| match &*storage {
            TextStorage::Small(small) => {
                let slices = small.read_lines_by_numbers(&[line_no], 0, 256);
                Ok(slices.into_iter().next().map(|s| s.text))
            }
            TextStorage::Large(large) => {
                let slices = large.read_lines_by_numbers(&[line_no], 0, 256)?;
                Ok(slices.into_iter().next().map(|s| s.text))
            }
        })
    }

    pub fn compute_minimap(
        &self,
        bucket_count: usize,
        cancel: &CancelToken,
    ) -> Result<TextMinimapResponse, AppError> {
        let matched_snapshot = {
            let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            guard.as_ref().map(|f| f.matched_lines.clone())
        };
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => Ok(compute_minimap_small(
                small.raw_bytes(),
                small.encoding(),
                small.total_lines(),
                bucket_count,
                matched_snapshot.as_deref(),
                cancel,
            )),
            TextStorage::Large(large) => {
                let (mut total_lines, complete, encoding) = large.snapshot_stats();
                if !complete && large.file_size() <= 16 * 1024 * 1024 {
                    total_lines = large.complete_background_index(&CancelToken::new())?;
                }
                compute_minimap_large(
                    large.handle().as_ref(),
                    &encoding,
                    large.file_size(),
                    total_lines,
                    bucket_count,
                    matched_snapshot.as_deref(),
                    cancel,
                )
            }
        }
    }

    pub fn compute_time_histogram(
        &self,
        bucket_count: usize,
        cancel: &CancelToken,
    ) -> Result<TextTimeHistogramResponse, AppError> {
        self.compute_time_histogram_with_options(bucket_count, None, None, false, cancel)
    }

    pub fn compute_time_histogram_with_options(
        &self,
        bucket_count: usize,
        start_ts_ms: Option<i64>,
        end_ts_ms: Option<i64>,
        use_active_filter: bool,
        cancel: &CancelToken,
    ) -> Result<TextTimeHistogramResponse, AppError> {
        let compiled_filter: Option<CompiledFilter> = if use_active_filter {
            let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
            guard.as_ref().and_then(|state| {
                if state.query.has_non_time_criteria() {
                    Some(state.compiled.clone())
                } else {
                    None
                }
            })
        } else {
            None
        };
        let opts = TimeHistogramOptions {
            bucket_count,
            zoom_start_ms: start_ts_ms,
            zoom_end_ms: end_ts_ms,
            filter: compiled_filter.as_ref(),
        };
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => Ok(compute_time_histogram_small_with_options(
                small.raw_bytes(),
                small.encoding(),
                small.total_lines(),
                &opts,
                cancel,
            )),
            TextStorage::Large(large) => {
                let (total_lines, _, encoding) = large.snapshot_stats();
                compute_time_histogram_large_with_options(
                    large.handle().as_ref(),
                    &encoding,
                    large.file_size(),
                    total_lines,
                    &opts,
                    cancel,
                )
            }
        }
    }

    pub fn build_excerpt(
        &self,
        source: TextExcerptSource,
        bookmark_lines: &[u64],
        sanitize: bool,
        max_lines: usize,
    ) -> Result<TextExportExcerptResponse, AppError> {
        self.build_excerpt_with_options(
            source,
            bookmark_lines,
            sanitize,
            max_lines,
            &TextExcerptOptions::default(),
        )
    }

    pub fn build_excerpt_with_options(
        &self,
        source: TextExcerptSource,
        bookmark_lines: &[u64],
        sanitize: bool,
        max_lines: usize,
        opts: &TextExcerptOptions,
    ) -> Result<TextExportExcerptResponse, AppError> {
        let cap = max_lines.clamp(1, 50_000);
        let ensure_total_lines = |max_needed: Option<u64>| -> Result<u64, AppError> {
            let guard = self.storage.read().unwrap_or_else(|p| p.into_inner());
            match &*guard {
                TextStorage::Small(s) => Ok(s.total_lines()),
                TextStorage::Large(l) => {
                    let (t, complete, _) = l.snapshot_stats();
                    if !complete && max_needed.is_none_or(|m| m >= t) {
                        l.complete_background_index(&CancelToken::new())
                    } else {
                        Ok(t)
                    }
                }
            }
        };

        let mut sorted_bookmarks = bookmark_lines.to_vec();
        sorted_bookmarks.sort_unstable();
        sorted_bookmarks.dedup();

        let (target_lines, truncated) = match source {
            TextExcerptSource::Bookmarks => {
                if sorted_bookmarks.is_empty() {
                    (Vec::new(), false)
                } else if opts.context_radius == 0 {
                    let trunc = sorted_bookmarks.len() > cap;
                    sorted_bookmarks.truncate(cap);
                    (sorted_bookmarks.clone(), trunc)
                } else {
                    let max_bm = *sorted_bookmarks.last().unwrap_or(&0);
                    let r = opts.context_radius as u64;
                    let total = ensure_total_lines(Some(max_bm.saturating_add(r)))?;
                    if total == 0 {
                        (Vec::new(), false)
                    } else {
                        let max_line = total - 1;
                        let mut intervals: Vec<(u64, u64)> = Vec::new();
                        for &ln in &sorted_bookmarks {
                            let lo = ln.saturating_sub(r).min(max_line);
                            let hi = ln.saturating_add(r).min(max_line);
                            if let Some(last) = intervals.last_mut() {
                                if lo <= last.1.saturating_add(1) {
                                    last.1 = last.1.max(hi);
                                    continue;
                                }
                            }
                            intervals.push((lo, hi));
                        }
                        let mut out = Vec::new();
                        let mut trunc = false;
                        for (lo, hi) in intervals {
                            for ln in lo..=hi {
                                if out.len() >= cap {
                                    trunc = true;
                                    break;
                                }
                                out.push(ln);
                            }
                            if trunc {
                                break;
                            }
                        }
                        (out, trunc)
                    }
                }
            }
            TextExcerptSource::BookmarkSpan => {
                if sorted_bookmarks.is_empty() {
                    (Vec::new(), false)
                } else {
                    let first = sorted_bookmarks[0];
                    let last = *sorted_bookmarks.last().unwrap_or(&first);
                    let total = ensure_total_lines(Some(last))?;
                    if total == 0 {
                        (Vec::new(), false)
                    } else {
                        let end = last.min(total - 1);
                        let start = first.min(end);
                        let span_len = end - start + 1;
                        let take = (span_len as usize).min(cap) as u64;
                        ((start..start + take).collect(), span_len > cap as u64)
                    }
                }
            }
            TextExcerptSource::Filtered => {
                let guard = self.active_filter.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(state) = guard.as_ref() {
                    let trunc = state.matched_lines.len() > cap;
                    (
                        state.matched_lines.iter().copied().take(cap).collect(),
                        trunc,
                    )
                } else {
                    drop(guard);
                    let total = ensure_total_lines(None)?;
                    let take = total.min(cap as u64);
                    ((0..take).collect(), total > cap as u64)
                }
            }
        };

        if target_lines.is_empty() {
            return Ok(TextExportExcerptResponse {
                content: String::new(),
                line_count: 0,
                redacted_count: 0,
                truncated: false,
            });
        }

        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        let slices = match &*storage {
            TextStorage::Small(small) => small.read_lines_by_numbers(&target_lines, 0, 16_384),
            TextStorage::Large(large) => {
                let (total, complete, _) = large.snapshot_stats();
                if !complete && target_lines.iter().any(|&n| n >= total) {
                    let _ = large.complete_background_index(&CancelToken::new())?;
                }
                large.read_lines_by_numbers(&target_lines, 0, 16_384)?
            }
        };
        drop(storage);

        let line_count = slices.len();
        let bookmark_set: std::collections::HashSet<u64> = sorted_bookmarks
            .iter()
            .copied()
            .chain(opts.bookmark_meta.iter().map(|m| m.line_number))
            .collect();
        let width = slices
            .last()
            .map(|s| (s.line_number + 1).to_string().len())
            .unwrap_or(1);

        let insert_gap_markers = matches!(source, TextExcerptSource::Bookmarks)
            && (opts.context_radius > 0
                || opts.include_line_numbers
                || matches!(opts.format, TextExcerptFormat::Markdown));

        let mut body_lines = Vec::with_capacity(slices.len() + 8);
        let mut prev_ln: Option<u64> = None;
        for slice in &slices {
            if insert_gap_markers {
                if let Some(prev) = prev_ln {
                    if slice.line_number > prev + 1 {
                        let gap = slice.line_number - prev - 1;
                        body_lines.push(format!("--- ... omitted {gap} lines ... ---"));
                    }
                }
            }
            if opts.include_line_numbers {
                let star = if bookmark_set.contains(&slice.line_number) {
                    '★'
                } else {
                    ' '
                };
                body_lines.push(format!(
                    "L{:>width$} {star} | {}",
                    slice.line_number + 1,
                    slice.text
                ));
            } else {
                body_lines.push(slice.text.clone());
            }
            prev_ln = Some(slice.line_number);
        }

        let joined = body_lines.join("\n");
        let (sanitized_body, mut redacted_count) = if sanitize {
            sanitize_log_text(&joined)
        } else {
            (joined, 0)
        };

        let final_content = match opts.format {
            TextExcerptFormat::Plain => sanitized_body,
            TextExcerptFormat::Markdown => {
                let title_str = opts
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("OmniView Log");
                let mut md = String::new();
                md.push_str(&format!("# Log Excerpt: {title_str}\n\n"));
                let trunc_note = if truncated { " (truncated)" } else { "" };
                md.push_str(&format!("- Exported lines: {line_count}{trunc_note}\n"));

                let mut metas: Vec<ExcerptBookmarkMeta> = if !opts.bookmark_meta.is_empty() {
                    opts.bookmark_meta.clone()
                } else {
                    sorted_bookmarks
                        .iter()
                        .map(|&ln| ExcerptBookmarkMeta {
                            line_number: ln,
                            note: None,
                            delta_label: None,
                        })
                        .collect()
                };
                metas.sort_by_key(|m| m.line_number);

                if !metas.is_empty() {
                    let preview_map: std::collections::HashMap<u64, &str> = slices
                        .iter()
                        .map(|s| (s.line_number, s.text.as_str()))
                        .collect();
                    md.push_str("\n## Bookmarks Timeline\n");
                    md.push_str("| Line | Delta | Note | Preview |\n");
                    md.push_str("| :--- | :--- | :--- | :--- |\n");
                    for meta in metas {
                        let delta = meta
                            .delta_label
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("-");
                        let note = meta
                            .note
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("-");
                        let raw_prev: String = preview_map
                            .get(&meta.line_number)
                            .copied()
                            .unwrap_or("")
                            .chars()
                            .take(96)
                            .collect();
                        let clean_prev = if sanitize && !raw_prev.is_empty() {
                            let (clean, r_cnt) = sanitize_log_text(&raw_prev);
                            redacted_count += r_cnt;
                            clean
                        } else {
                            raw_prev
                        };
                        let esc = |s: &str| s.replace('\n', " ").replace('|', "\\|");
                        md.push_str(&format!(
                            "| #{} | {} | {} | `{}` |\n",
                            meta.line_number + 1,
                            esc(delta),
                            esc(note),
                            esc(&clean_prev).replace('`', "'")
                        ));
                    }
                }

                md.push_str("\n## Log Excerpt\n```log\n");
                md.push_str(&sanitized_body);
                if !sanitized_body.ends_with('\n') {
                    md.push('\n');
                }
                md.push_str("```\n");
                md
            }
        };

        Ok(TextExportExcerptResponse {
            content: final_content,
            line_count,
            redacted_count,
            truncated,
        })
    }

    pub fn find_next_occurrence(
        &self,
        query: &str,
        from_line: u64,
        backward: bool,
        case_sensitive: bool,
    ) -> Result<Option<u64>, AppError> {
        let storage = self.storage.read().unwrap_or_else(|p| p.into_inner());
        match &*storage {
            TextStorage::Small(small) => find_next_small(
                small.raw_bytes(),
                small.encoding(),
                query,
                from_line,
                backward,
                case_sensitive,
            ),
            TextStorage::Large(large) => {
                let (total_lines, complete, _) = large.snapshot_stats();
                let found =
                    find_next_large_indexed(large, query, from_line, backward, case_sensitive)?;
                if let Some(target_line) = found {
                    if !complete && target_line >= total_lines {
                        let _ = large.complete_background_index(&CancelToken::new())?;
                    }
                }
                Ok(found)
            }
        }
    }
}

fn read_sample(handle: &dyn ResourceHandle, max_bytes: usize) -> Result<Vec<u8>, AppError> {
    let mut reader = handle.open_reader()?;
    let mut buf = vec![0u8; max_bytes];
    let mut total = 0usize;
    while total < max_bytes {
        let n = reader
            .read(&mut buf[total..])
            .map_err(|e| AppError::internal(format!("sample read: {e}")))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

fn read_full_handle(handle: &dyn ResourceHandle) -> Result<Vec<u8>, AppError> {
    let mut reader = handle.open_reader()?;
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .map_err(|e| AppError::internal(format!("tail full read: {e}")))?;
    Ok(buf)
}

fn read_range_from_handle(
    handle: &dyn ResourceHandle,
    offset: u64,
    len: u64,
) -> Result<Vec<u8>, AppError> {
    let mut reader = handle.open_seekable_reader()?;
    reader
        .seek(SeekFrom::Start(offset))
        .map_err(|e| AppError::internal(format!("tail range seek: {e}")))?;
    let mut buf = vec![0u8; len as usize];
    let mut total = 0usize;
    while total < buf.len() {
        let n = reader
            .read(&mut buf[total..])
            .map_err(|e| AppError::internal(format!("tail range read: {e}")))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use omniview_core::{EngineEvent, ReadSeek, ResourceUri};
    use std::fs;
    use std::io::{Cursor, Write};
    use std::path::Path;
    use std::sync::Mutex;

    struct MemHandle {
        uri: ResourceUri,
        data: Arc<Vec<u8>>,
    }

    impl ResourceHandle for MemHandle {
        fn uri(&self) -> &ResourceUri {
            &self.uri
        }
        fn try_local_path(&self) -> Option<&Path> {
            None
        }
        fn size_bytes(&self) -> Option<u64> {
            Some(self.data.len() as u64)
        }
        fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
            Ok(Box::new(Cursor::new(Arc::clone(&self.data).to_vec())))
        }
        fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
            Ok(Box::new(Cursor::new(Arc::clone(&self.data).to_vec())))
        }
    }

    struct DynamicFileHandle {
        uri: ResourceUri,
        path: std::path::PathBuf,
    }

    impl ResourceHandle for DynamicFileHandle {
        fn uri(&self) -> &ResourceUri {
            &self.uri
        }
        fn try_local_path(&self) -> Option<&Path> {
            Some(&self.path)
        }
        fn size_bytes(&self) -> Option<u64> {
            fs::metadata(&self.path).ok().map(|m| m.len())
        }
        fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
            let f = fs::File::open(&self.path).map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    AppError::file_not_found(self.uri.as_str())
                } else {
                    AppError::internal(e.to_string())
                }
            })?;
            Ok(Box::new(f))
        }
        fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
            let f = fs::File::open(&self.path).map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    AppError::file_not_found(self.uri.as_str())
                } else {
                    AppError::internal(e.to_string())
                }
            })?;
            Ok(Box::new(f))
        }
        fn live_stat(&self) -> Result<Option<LiveResourceStat>, AppError> {
            let meta = fs::metadata(&self.path).map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    AppError::file_not_found(self.uri.as_str())
                } else {
                    AppError::internal(e.to_string())
                }
            })?;
            Ok(Some(LiveResourceStat {
                size_bytes: meta.len(),
                modified_unix_nanos: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos()),
                created_unix_nanos: meta
                    .created()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos()),
            }))
        }
    }

    struct SinkCollector(Mutex<Vec<EngineEvent>>);
    impl EventSink for SinkCollector {
        fn emit(&self, event: EngineEvent) {
            self.0.lock().unwrap().push(event);
        }
    }

    #[test]
    fn detects_and_decodes_cjk_and_utf16le_encodings() {
        let uri = ResourceUri::parse("file:///D:/sample.txt").unwrap();

        let (gb_bytes, _, _) = encoding_rs::GB18030.encode("简体中文编码探测测试\n第二行");
        let s_gb = TextViewerSession::open(
            Arc::new(MemHandle {
                uri: uri.clone(),
                data: Arc::new(gb_bytes.into_owned()),
            }),
            "txt",
        )
        .unwrap();
        assert_eq!(s_gb.info().encoding, "GB18030");
        let vp = s_gb.read_viewport(0, 10, 0, 120).unwrap();
        assert_eq!(vp.lines[0].text, "简体中文编码探测测试");
        assert_eq!(vp.lines[1].text, "第二行");

        let (sjis_bytes, _, _) = encoding_rs::SHIFT_JIS.encode("日本語テスト\n二行目");
        let s_sjis = TextViewerSession::open(
            Arc::new(MemHandle {
                uri: uri.clone(),
                data: Arc::new(sjis_bytes.into_owned()),
            }),
            "txt",
        )
        .unwrap();
        assert_eq!(s_sjis.info().encoding, "Shift_JIS");
        assert_eq!(
            s_sjis.read_viewport(0, 5, 0, 120).unwrap().lines[0].text,
            "日本語テスト"
        );

        let mut u16_bytes = vec![0xFFu8, 0xFE];
        for unit in "Hello\n中文".encode_utf16() {
            u16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let s_u16 = TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(u16_bytes),
            }),
            "txt",
        )
        .unwrap();
        assert_eq!(s_u16.info().encoding, "UTF-16LE");
        let vp16 = s_u16.read_viewport(0, 5, 0, 120).unwrap();
        assert_eq!(vp16.lines[0].text, "Hello");
        assert_eq!(vp16.lines[1].text, "中文");
    }

    #[test]
    fn guards_against_huge_single_line_and_supports_streaming_search() {
        let uri = ResourceUri::parse("file:///D:/huge_single.json").unwrap();
        let mut big = vec![b'['];
        big.extend(std::iter::repeat_n(b'x', 5 * 1024 * 1024));
        big.push(b']');
        let session = TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(big),
            }),
            "json",
        )
        .unwrap();
        let vp = session.read_viewport(0, 5, 0, 128).unwrap();
        assert_eq!(vp.lines.len(), 1);
        assert!(vp.lines[0].truncated);
        assert_eq!(vp.lines[0].text.chars().count(), 128);

        let small_uri = ResourceUri::parse("file:///D:/notes.md").unwrap();
        let small = TextViewerSession::open(
            Arc::new(MemHandle {
                uri: small_uri,
                data: Arc::new(b"alpha\nbeta alpha\ngamma".to_vec()),
            }),
            "md",
        )
        .unwrap();
        let sink = SinkCollector(Mutex::new(Vec::new()));
        let cancel = CancelToken::new();
        let hits = small
            .search("alpha", "", false, false, 1, 99, &cancel, &sink)
            .unwrap();
        assert_eq!(hits, 2);

        let cancelled = CancelToken::new();
        cancelled.cancel();
        let zero_hits = small
            .search("alpha", "", false, false, 1, 100, &cancelled, &sink)
            .unwrap();
        assert_eq!(zero_hits, 0);
    }

    #[test]
    fn small_file_releases_handle_for_external_write() {
        let dir = std::env::temp_dir().join("omniview_text_zerolock_test");
        let _ = fs::create_dir_all(&dir);
        let p = dir.join("small.txt");
        fs::write(&p, b"initial line\n").unwrap();
        let bytes = fs::read(&p).unwrap();
        let uri = ResourceUri::parse("file:///D:/small.txt").unwrap();
        let _session = TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(bytes),
            }),
            "txt",
        )
        .unwrap();
        fs::write(&p, b"overwritten externally\n").unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn supports_all_31_global_encodings_and_preserves_explicit_selection() {
        assert_eq!(SUPPORTED_ENCODINGS.len(), 31);
        let mut unique = std::collections::HashSet::new();
        for &name in SUPPORTED_ENCODINGS {
            assert!(unique.insert(name), "duplicate encoding: {name}");
            assert!(
                normalize_encoding_name(name).is_some(),
                "encoding_rs rejected {name}"
            );
        }

        let uri = ResourceUri::parse("file:///D:/global.txt").unwrap();
        let cases: &[(&str, &'static encoding_rs::Encoding, &str)] = &[
            ("Big5", encoding_rs::BIG5, "繁體中文測試"),
            ("EUC-JP", encoding_rs::EUC_JP, "日本語EUCテスト"),
            ("windows-1251", encoding_rs::WINDOWS_1251, "Привет мир"),
            ("windows-1256", encoding_rs::WINDOWS_1256, "مرحبا بالعالم"),
            ("windows-874", encoding_rs::WINDOWS_874, "สวัสดีชาวโลก"),
            (
                "windows-1258",
                encoding_rs::WINDOWS_1258,
                "Xin chào Vi\u{00ea}\u{0323}t Nam",
            ),
            (
                "windows-1252",
                encoding_rs::WINDOWS_1252,
                "Café naïve résumé",
            ),
        ];

        for &(label, enc, text) in cases {
            let (raw, _, _) = enc.encode(text);
            let session = TextViewerSession::open(
                Arc::new(MemHandle {
                    uri: uri.clone(),
                    data: Arc::new(raw.into_owned()),
                }),
                "txt",
            )
            .unwrap();
            let updated = session.set_encoding(label).unwrap();
            assert_eq!(updated.encoding, label);
            assert!(updated.supported_encodings.contains(&label.to_string()));
            let vp = session.read_viewport(0, 5, 0, 120).unwrap();
            assert_eq!(vp.lines[0].text, text, "failed decoding {label}");
        }

        let (gbk_bytes, _, _) = encoding_rs::GBK.encode("简体中文");
        let gbk_session = TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(gbk_bytes.into_owned()),
            }),
            "txt",
        )
        .unwrap();
        let initial_detected = gbk_session.info().detected_encoding;
        let updated = gbk_session.set_encoding("GBK").unwrap();
        assert_eq!(updated.encoding, "GBK");
        assert_eq!(updated.detected_encoding, initial_detected);
        assert_eq!(
            gbk_session.read_viewport(0, 5, 0, 120).unwrap().lines[0].text,
            "简体中文"
        );
        let restored = gbk_session
            .set_encoding(&updated.detected_encoding)
            .unwrap();
        assert_eq!(restored.encoding, initial_detected);
    }

    #[test]
    fn finds_matches_across_256kb_chunk_boundary_and_filters_with_context() {
        let uri = ResourceUri::parse("file:///D:/logs/large_boundary.log").unwrap();
        // Construct > 4.2 MB log file (LargeTextStorage path) with a token straddling 256 KB
        let mut payload = Vec::with_capacity(4_300_000);
        let pad_line = b"2026-12-04T10:00:00Z INFO  [health] heartbeat ok\n";
        while payload.len() + 40 < 256 * 1024 {
            payload.extend_from_slice(pad_line);
        }
        // Pad to 256*1024 - 5 so "CROSS_BOUNDARY_ERR" straddles 256 KB
        while payload.len() < 256 * 1024 - 12 {
            payload.push(b' ');
        }
        payload.extend_from_slice(
            b"\n2026-12-04T10:01:00Z ERROR [checkout] CROSS_BOUNDARY_ERR trace=t-99\n",
        );
        while payload.len() < 4_250_000 {
            payload.extend_from_slice(b"2026-12-04T10:02:00Z WARN  [cache] slow lookup key=k1\n");
        }

        let session = TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(payload),
            }),
            "log",
        )
        .unwrap();
        session
            .complete_background_index(&CancelToken::new())
            .unwrap();

        let sink = SinkCollector(Mutex::new(Vec::new()));
        let hits = session
            .search(
                "CROSS_BOUNDARY_ERR",
                "",
                true,
                false,
                1,
                1,
                &CancelToken::new(),
                &sink,
            )
            .unwrap();
        assert_eq!(hits, 1);

        // Regex + exclude + level filter
        let summary = session
            .apply_filter(
                TextFilterQuery {
                    include: r"CROSS_[A-Z]+_ERR".to_string(),
                    exclude: "health".to_string(),
                    case_sensitive: true,
                    use_regex: true,
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert!(summary.active);
        assert_eq!(summary.matched_lines, 1);

        let vp = session.read_filtered_viewport(0, 10, 0, 240).unwrap();
        assert_eq!(vp.total_matched, 1);
        assert!(vp.lines[0].text.contains("CROSS_BOUNDARY_ERR"));

        let ctx = session
            .read_context_lines(vp.lines[0].line_number, 2, 2, 0, 240)
            .unwrap();
        assert_eq!(ctx.len(), 5);
        assert_eq!(ctx[2].line_number, vp.lines[0].line_number);
    }

    #[test]
    fn poll_tail_handles_append_truncate_and_rotation_without_locking() {
        let dir = std::env::temp_dir().join(format!("omniview_tail_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("service.log");
        fs::write(
            &log_path,
            b"2026-12-04T10:00:00Z INFO startup\n2026-12-04T10:00:01Z ERROR first fail\n",
        )
        .unwrap();

        let uri = omniview_core::ResourceUri::parse(&format!(
            "file:///{}",
            log_path
                .to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle {
            uri,
            path: log_path.clone(),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        let summary = session
            .apply_filter(
                TextFilterQuery {
                    include: String::new(),
                    exclude: String::new(),
                    case_sensitive: false,
                    use_regex: false,
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(summary.matched_lines, 1);

        // 1. Append new lines
        {
            let mut f = fs::OpenOptions::new().append(true).open(&log_path).unwrap();
            f.write_all(
                b"2026-12-04T10:00:02Z WARN retrying\n2026-12-04T10:00:03Z ERROR second fail\n",
            )
            .unwrap();
        }
        let poll1 = session.poll_tail().unwrap();
        assert_eq!(poll1.kind, TailPollKind::Appended);
        assert_eq!(poll1.total_lines, 4);
        assert_eq!(poll1.added_lines, 2);
        assert_eq!(poll1.filtered_total_lines, Some(2));

        // 2. Truncate file to smaller size
        fs::write(&log_path, b"2026-12-04T10:05:00Z INFO truncated\n").unwrap();
        let poll2 = session.poll_tail().unwrap();
        assert_eq!(poll2.kind, TailPollKind::Truncated);
        assert_eq!(poll2.total_lines, 1);
        assert_eq!(poll2.filtered_total_lines, Some(0));

        // 3. Rotate file (rename old and create fresh file)
        let rotated = dir.join("service.log.1");
        fs::rename(&log_path, &rotated).unwrap();
        // While file is briefly absent, poll_tail stays graceful
        let transient = session.poll_tail().unwrap();
        assert_eq!(transient.kind, TailPollKind::Unchanged);

        std::thread::sleep(std::time::Duration::from_millis(30));
        fs::write(
            &log_path,
            b"2026-12-04T10:06:00Z ERROR new rotated line\n2026-12-04T10:06:01Z INFO ok\n",
        )
        .unwrap();
        let poll3 = session.poll_tail().unwrap();
        assert_eq!(poll3.kind, TailPollKind::Rotated);
        assert_eq!(poll3.total_lines, 2);
        assert_eq!(poll3.filtered_total_lines, Some(1));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn jumps_to_timestamp_and_computes_minimap_in_session() {
        let content = concat!(
            "2026-12-04T09:59:58Z INFO init service\n",
            "2026-12-04T10:00:10Z ERROR unhandled exception\n",
            "    at app.main(App.java:12)\n",
            "    Caused by: java.io.IOException: reset\n",
            "2026-12-04T10:02:00Z WARN cache miss\n",
            "2026-12-04T10:05:00Z INFO steady\n",
        );
        let handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/p1.log").unwrap(),
            data: Arc::new(content.as_bytes().to_vec()),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();
        session
            .apply_filter(
                TextFilterQuery {
                    include: String::new(),
                    exclude: String::new(),
                    case_sensitive: false,
                    use_regex: false,
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();

        let jump = session.jump_to_timestamp("10:01:30").unwrap();
        assert!(jump.found);
        assert_eq!(jump.line_number, 4);

        let minimap = session.compute_minimap(24, &CancelToken::new()).unwrap();
        assert_eq!(minimap.total_lines, 6);
        assert_eq!(minimap.buckets.len(), 24);
        assert_eq!(
            minimap.buckets.iter().map(|b| b.error_count).sum::<u32>(),
            1
        );
        assert_eq!(
            minimap.buckets.iter().map(|b| b.match_count).sum::<u32>(),
            3
        );
    }

    #[test]
    fn builds_time_histogram_filters_time_range_and_exports_sanitized_excerpts() {
        let content = concat!(
            "2026-12-04T10:00:00Z INFO login user=alice@example.com\n",
            "2026-12-04T10:01:00Z ERROR Authorization: Bearer tok_12345678 from 10.1.2.3\n",
            "2026-12-04T10:05:00Z INFO health ok\n",
        );
        let handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/p2.log").unwrap(),
            data: Arc::new(content.as_bytes().to_vec()),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        let hist = session
            .compute_time_histogram(12, &CancelToken::new())
            .unwrap();
        assert!(hist.has_timestamps);
        assert_eq!(hist.buckets.iter().map(|b| b.error_count).sum::<u32>(), 1);

        let b0 = &hist.buckets[0];
        let b2 = &hist.buckets[2];
        let summary = session
            .apply_filter(
                TextFilterQuery {
                    include: String::new(),
                    exclude: String::new(),
                    case_sensitive: false,
                    use_regex: false,
                    levels: vec![],
                    start_ts_ms: Some(b0.start_ms),
                    end_ts_ms: Some(b2.end_ms),
                    include_stack_traces: true,
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(summary.matched_lines, 2);

        let filtered_excerpt = session
            .build_excerpt(TextExcerptSource::Filtered, &[], true, 100)
            .unwrap();
        assert_eq!(filtered_excerpt.line_count, 2);
        assert!(filtered_excerpt.content.contains("[REDACTED_EMAIL]"));
        assert!(filtered_excerpt.content.contains("[REDACTED_TOKEN]"));
        assert!(filtered_excerpt.content.contains("[REDACTED_IP]"));
        assert!(filtered_excerpt.redacted_count >= 3);

        let bm_excerpt = session
            .build_excerpt(TextExcerptSource::Bookmarks, &[1], false, 100)
            .unwrap();
        assert_eq!(bm_excerpt.line_count, 1);
        assert_eq!(bm_excerpt.redacted_count, 0);
        assert!(bm_excerpt.content.contains("10.1.2.3"));
    }

    #[test]
    fn finds_next_and_previous_occurrences_with_wrap_around() {
        let content = concat!(
            "2026-12-04T10:00:00Z INFO trace=alpha\n",
            "2026-12-04T10:00:01Z INFO idle\n",
            "2026-12-04T10:00:02Z ERROR trace=alpha\n",
            "2026-12-04T10:00:03Z INFO trace=alpha\n",
        );
        let handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/jump.log").unwrap(),
            data: Arc::new(content.as_bytes().to_vec()),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        assert_eq!(
            session
                .find_next_occurrence("alpha", 0, false, false)
                .unwrap(),
            Some(2)
        );
        assert_eq!(
            session
                .find_next_occurrence("alpha", 3, false, false)
                .unwrap(),
            Some(0)
        );
        assert_eq!(
            session
                .find_next_occurrence("alpha", 2, true, false)
                .unwrap(),
            Some(0)
        );
        assert_eq!(
            session
                .find_next_occurrence("alpha", 0, true, false)
                .unwrap(),
            Some(3)
        );
        assert_eq!(
            session
                .find_next_occurrence("missing", 0, false, false)
                .unwrap(),
            None
        );
    }

    #[test]
    fn preserves_multiline_stack_traces_when_filtering_and_respects_toggle_exclude_and_cap() {
        let content = concat!(
            "2026-12-04T10:00:00Z INFO boot complete\n",
            "2026-12-04T10:00:01Z ERROR java.lang.RuntimeException: boom\n",
            "    at com.acme.Service.run(Service.java:42)\n",
            "    at com.acme.Main.main(Main.java:10)\n",
            "Caused by: java.io.IOException: pipe broken\n",
            "    ... 14 more\n",
            "2026-12-04T10:00:02Z ERROR Traceback (most recent call last):\n",
            "  File \"/srv/app.py\", line 88, in handle\n",
            "    raise ValueError('bad input')\n",
            "ValueError: bad input\n",
            "2026-12-04T10:00:03Z INFO heartbeat\n",
            "2026-12-04T10:00:04Z ERROR goroutine 7 [running]:\n",
            "main.worker(0x1)\n",
            "\t/app/worker.go:19 +0x3c\n",
            "2026-12-04T10:00:05Z ERROR panic: index out of bounds\n",
            "   0: std::panicking::rust_panic\n",
            "             at /rustc/lib.rs:55\n",
            "2026-12-04T10:00:06Z INFO recovered\n",
        );
        let handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/stacks.log").unwrap(),
            data: Arc::new(content.as_bytes().to_vec()),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        // 1. Default include_stack_traces = true keeps Java, Python, Go, Rust stacks
        let summary = session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(summary.level_counts.error, 4);
        assert_eq!(summary.attached_stack_lines, 11);
        assert_eq!(summary.matched_lines, 15);
        let vp = session.read_filtered_viewport(0, 30, 0, 512).unwrap();
        let texts: Vec<&str> = vp.lines.iter().map(|l| l.text.as_str()).collect();
        assert!(texts.iter().any(|t| t.contains("Service.java:42")));
        assert!(texts
            .iter()
            .any(|t| t.contains("raise ValueError('bad input')")));
        assert!(texts.iter().any(|t| t.contains("ValueError: bad input")));
        assert!(texts.iter().any(|t| t.contains("/app/worker.go:19")));
        assert!(texts.iter().any(|t| t.contains("/rustc/lib.rs:55")));
        assert!(!texts.iter().any(|t| t.contains("heartbeat")));

        // 2. Disable include_stack_traces -> keeps only header lines
        let single_only = session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    include_stack_traces: false,
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(single_only.attached_stack_lines, 0);
        assert_eq!(single_only.matched_lines, 4);

        // 3. Exclude still overrides attached stack lines
        let excluded = session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    exclude: "Main.java".to_string(),
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(excluded.matched_lines, 14);
        let ex_vp = session.read_filtered_viewport(0, 30, 0, 512).unwrap();
        assert!(!ex_vp.lines.iter().any(|l| l.text.contains("Main.java")));

        // 4. Cap at MAX_STACK_FOLLOW_LINES (200)
        let mut huge_stack = String::from("2026-12-04T10:00:00Z ERROR giant\n");
        for idx in 0..250 {
            huge_stack.push_str(&format!("    at com.acme.F.m{idx}(F.java:{idx})\n"));
        }
        let cap_handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/giant-stack.log").unwrap(),
            data: Arc::new(huge_stack.into_bytes()),
        });
        let cap_session = TextViewerSession::open(cap_handle, "log").unwrap();
        let cap_summary = cap_session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(
            cap_summary.attached_stack_lines,
            crate::filter::MAX_STACK_FOLLOW_LINES as u64
        );
        assert_eq!(
            cap_summary.matched_lines,
            1 + crate::filter::MAX_STACK_FOLLOW_LINES as u64
        );
    }

    #[test]
    fn tail_append_attaches_split_stack_frames_and_batch_read_lines_works() {
        let dir = std::env::temp_dir().join(format!(
            "omniview_p3_tail_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("tail_stack.log");
        fs::write(&log_path, b"2026-12-04T10:00:00Z ERROR initial fail\n").unwrap();

        let uri = ResourceUri::parse(&format!(
            "file:///{}",
            log_path
                .to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle {
            uri,
            path: log_path.clone(),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();
        let init_summary = session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(init_summary.matched_lines, 1);

        {
            let mut f = fs::OpenOptions::new().append(true).open(&log_path).unwrap();
            f.write_all(
                b"    at com.acme.Worker.call(Worker.java:21)\n2026-12-04T10:00:02Z INFO ok\n",
            )
            .unwrap();
        }
        let poll = session.poll_tail().unwrap();
        assert_eq!(poll.kind, TailPollKind::Appended);
        assert_eq!(poll.filtered_total_lines, Some(2));

        let picked = session.read_lines_by_numbers(&[2, 0, 1], 0, 256).unwrap();
        assert_eq!(picked.len(), 3);
        assert_eq!(picked[0].line_number, 2);
        assert!(picked[0].text.contains("INFO ok"));
        assert_eq!(picked[2].line_number, 1);
        assert!(picked[2].text.contains("Worker.java:21"));

        // Large-file (> 4 MB) read_lines_by_numbers check
        let mut big = Vec::with_capacity(4 * 1024 * 1024 + 4096);
        let mut line_idx = 0u64;
        while big.len() < 4 * 1024 * 1024 + 512 {
            let entry = format!("line-{line_idx:06} payload=ok\n");
            big.extend_from_slice(entry.as_bytes());
            line_idx += 1;
        }
        let big_handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/big_batch.log").unwrap(),
            data: Arc::new(big),
        });
        let big_session = TextViewerSession::open(big_handle, "log").unwrap();
        big_session
            .complete_background_index(&CancelToken::new())
            .unwrap();
        let big_picked = big_session
            .read_lines_by_numbers(&[0, 500, line_idx - 1], 0, 128)
            .unwrap();
        assert_eq!(big_picked.len(), 3);
        assert!(big_picked[0].text.starts_with("line-000000"));
        assert!(big_picked[1].text.starts_with("line-000500"));
        assert!(big_picked[2]
            .text
            .starts_with(&format!("line-{:06}", line_idx - 1)));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn computes_disjunctive_facet_counts_and_reads_large_filtered_lines_before_bg_index_completes()
    {
        // 1. Disjunctive facet counts: include/exclude constrain level_counts
        let facet_log = concat!(
            "2026-12-04T10:00:00Z ERROR auth failed\n",
            "2026-12-04T10:00:01Z INFO checkout ok\n",
            "2026-12-04T10:00:02Z WARN checkout slow\n",
        );
        let small_handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/facet.log").unwrap(),
            data: Arc::new(facet_log.as_bytes().to_vec()),
        });
        let small_session = TextViewerSession::open(small_handle, "log").unwrap();
        let summary = small_session
            .apply_filter(
                TextFilterQuery {
                    include: "checkout".to_string(),
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(summary.level_counts.error, 0);
        assert_eq!(summary.level_counts.warn, 1);
        assert_eq!(summary.level_counts.info, 1);

        // 2. Large-file (> 4 MB) filter BEFORE complete_background_index: ERROR appears past line 2000
        let mut big = Vec::with_capacity(4 * 1024 * 1024 + 8192);
        let mut idx = 0u64;
        while big.len() < 4 * 1024 * 1024 + 2048 {
            if idx == 3500 {
                big.extend_from_slice(
                    b"2026-12-04T10:35:00Z ERROR late crash past initial 2000 scan\n",
                );
            } else {
                big.extend_from_slice(
                    format!("2026-12-04T10:00:00Z INFO padding line {idx:06}\n").as_bytes(),
                );
            }
            idx += 1;
        }
        let big_handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/late_error.log").unwrap(),
            data: Arc::new(big),
        });
        // Open without calling complete_background_index first!
        let big_session = TextViewerSession::open(big_handle, "log").unwrap();
        assert!(!big_session.info().indexing_complete);

        let err_summary = big_session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(err_summary.matched_lines, 1);
        assert_eq!(err_summary.level_counts.error, 1);

        let vp = big_session.read_filtered_viewport(0, 20, 0, 512).unwrap();
        assert_eq!(vp.total_matched, 1);
        assert_eq!(vp.lines.len(), 1);
        assert_eq!(vp.lines[0].line_number, 3500);
        assert!(vp.lines[0]
            .text
            .contains("late crash past initial 2000 scan"));
    }

    #[test]
    fn e2e_user_journey_large_log_all_features_before_and_after_bg_index() {
        let dir = std::env::temp_dir().join(format!(
            "omniview_e2e_journey_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("prod_large.log");

        let mut payload = Vec::with_capacity(4 * 1024 * 1024 + 65536);
        let mut idx = 0u64;
        let mut error_line_num = 0u64;
        let mut warn_line_num = 0u64;
        while payload.len() < 4 * 1024 * 1024 + 32768 {
            if idx == 3200 {
                error_line_num = idx;
                payload.extend_from_slice(
                    b"2026-12-04T10:40:00Z ERROR auth Authorization: Bearer secret_abc99 user=alice@acme.io ip=10.2.3.4 crash\n",
                );
                idx += 1;
                payload.extend_from_slice(
                    b"    at com.acme.AuthService.verify(AuthService.java:77)\n",
                );
                idx += 1;
                payload.extend_from_slice(b"    at com.acme.Router.handle(Router.java:19)\n");
                idx += 1;
            } else if idx == 4500 {
                warn_line_num = idx;
                payload.extend_from_slice(
                    b"2026-12-04T10:50:00Z WARN {\"service\":\"billing\",\"latency_ms\":980,\"trace\":\"tr-4500\"}\n",
                );
                idx += 1;
            } else {
                let ts_total_secs = (idx * 2400) / 3200; // monotonic 10:00:00 -> 10:39:59 before 3200, then >= 10:40:00
                let clamped_secs = if idx < 3200 {
                    ts_total_secs.min(2399)
                } else if idx < 4500 {
                    (2401 + ((idx - 3200) * 590) / 1300).min(2999)
                } else {
                    3001 + ((idx - 4500) / 200).min(590)
                };
                let min = clamped_secs / 60;
                let sec = clamped_secs % 60;
                payload.extend_from_slice(
                    format!(
                        "2026-12-04T10:{min:02}:{sec:02}Z INFO [health] heartbeat worker=0 row={idx:06}\n"
                    )
                    .as_bytes(),
                );
                idx += 1;
            }
        }
        let initial_total_lines = idx;
        fs::write(&log_path, &payload).unwrap();

        let uri = ResourceUri::parse(&format!(
            "file:///{}",
            log_path
                .to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle {
            uri,
            path: log_path.clone(),
        });

        // Open large file WITHOUT pre-running complete_background_index (exact real user open path!)
        let session = TextViewerSession::open(handle, "log").unwrap();
        assert!(!session.info().indexing_complete);

        // 1. Disjunctive facet counts under include filter
        let checkout_filter = session
            .apply_filter(
                TextFilterQuery {
                    include: "billing".to_string(),
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(checkout_filter.level_counts.error, 0);
        assert_eq!(checkout_filter.level_counts.warn, 1);

        // 2. Filter ERROR immediately on unopened background index -> keeps error + 2 Java stack frames past line 3200
        let err_filter = session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(err_filter.level_counts.error, 1);
        assert_eq!(err_filter.attached_stack_lines, 2);
        assert_eq!(err_filter.matched_lines, 3);

        let filtered_vp = session.read_filtered_viewport(0, 10, 0, 512).unwrap();
        assert_eq!(filtered_vp.lines.len(), 3);
        assert_eq!(filtered_vp.lines[0].line_number, error_line_num);
        assert!(filtered_vp.lines[1].text.contains("AuthService.java:77"));

        // 3. Context lines around filtered line past 3200
        let ctx = session
            .read_context_lines(error_line_num, 2, 3, 0, 256)
            .unwrap();
        assert_eq!(ctx.len(), 6);
        assert_eq!(ctx[2].line_number, error_line_num);

        // 4. Read viewport directly at warn_line_num (4500)
        let warn_vp = session.read_viewport(warn_line_num, 5, 0, 512).unwrap();
        assert!(warn_vp.indexing_complete);
        assert_eq!(warn_vp.total_lines, initial_total_lines);
        assert!(warn_vp.lines[0].text.contains("tr-4500"));

        // 5. Jump by timestamp past line 3200 & verify minimap + histogram + time range filter
        let fresh_handle = Arc::new(DynamicFileHandle {
            uri: ResourceUri::parse(&format!(
                "file:///{}",
                log_path
                    .to_string_lossy()
                    .replace('\\', "/")
                    .trim_start_matches('/')
            ))
            .unwrap(),
            path: log_path.clone(),
        });
        let fresh_session = TextViewerSession::open(fresh_handle, "log").unwrap();
        assert!(!fresh_session.info().indexing_complete);

        let ts_jump = fresh_session.jump_to_timestamp("10:40:00").unwrap();
        assert!(ts_jump.found);
        assert_eq!(ts_jump.line_number, error_line_num);

        let minimap = fresh_session
            .compute_minimap(32, &CancelToken::new())
            .unwrap();
        assert_eq!(minimap.total_lines, initial_total_lines);
        assert_eq!(
            minimap.buckets.iter().map(|b| b.error_count).sum::<u32>(),
            1
        );

        let hist = fresh_session
            .compute_time_histogram(12, &CancelToken::new())
            .unwrap();
        assert!(hist.has_timestamps);

        // 6. Streaming search + read_lines_by_numbers + find_next_occurrence
        let sink = SinkCollector(Mutex::new(Vec::new()));
        let hits = fresh_session
            .search(
                "tr-4500",
                "",
                false,
                false,
                99,
                1,
                &CancelToken::new(),
                &sink,
            )
            .unwrap();
        assert_eq!(hits, 1);
        let picked = fresh_session
            .read_lines_by_numbers(&[error_line_num, warn_line_num], 0, 256)
            .unwrap();
        assert_eq!(picked.len(), 2);
        assert!(picked[0].text.contains("secret_abc99"));
        assert!(picked[1].text.contains("tr-4500"));
        assert_eq!(
            fresh_session
                .find_next_occurrence("tr-4500", 0, false, false)
                .unwrap(),
            Some(warn_line_num)
        );

        // 7. Export sanitized excerpt (filtered + bookmarks past 2000)
        fresh_session
            .apply_filter(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        let ex_filtered = fresh_session
            .build_excerpt(TextExcerptSource::Filtered, &[], true, 100)
            .unwrap();
        assert_eq!(ex_filtered.line_count, 3);
        assert!(ex_filtered.content.contains("[REDACTED_TOKEN]"));
        assert!(ex_filtered.content.contains("[REDACTED_EMAIL]"));
        assert!(ex_filtered.content.contains("[REDACTED_IP]"));

        // Clear filter restores active: false
        let cleared = fresh_session
            .apply_filter(TextFilterQuery::default(), &CancelToken::new())
            .unwrap();
        assert!(!cleared.active);

        let ex_bm = fresh_session
            .build_excerpt(TextExcerptSource::Bookmarks, &[warn_line_num], true, 100)
            .unwrap();
        assert_eq!(ex_bm.line_count, 1);
        assert!(ex_bm.content.contains("tr-4500"));

        // 8. Live Tail append + encoding switch round-trip
        {
            let mut f = fs::OpenOptions::new().append(true).open(&log_path).unwrap();
            f.write_all(b"2026-12-04T10:55:00Z ERROR final tail crash\n")
                .unwrap();
        }
        let poll = fresh_session.poll_tail().unwrap();
        assert_eq!(poll.kind, TailPollKind::Appended);
        assert_eq!(poll.added_lines, 1);

        let enc_gb = fresh_session.set_encoding("GB18030").unwrap();
        assert_eq!(enc_gb.encoding, "GB18030");
        let enc_utf = fresh_session.set_encoding("UTF-8").unwrap();
        assert_eq!(enc_utf.encoding, "UTF-8");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn progressive_filter_streams_first_screen_and_cancels_superseded_jobs() {
        let dir = std::env::temp_dir().join(format!(
            "omniview_progressive_filter_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("big_progressive.log");

        // Build > 6 MiB log so LargeTextStorage activates without complete_background_index()
        {
            let mut f = fs::File::create(&log_path).unwrap();
            for i in 0..30 {
                writeln!(f, "2026-12-05T01:00:00Z ERROR stage1-hit-{i}").unwrap();
            }
            writeln!(f, "2026-12-05T01:00:01Z WARN 支付TOKEN retry-mixed").unwrap();
            let filler =
                "2026-12-05T01:00:02Z INFO normal traffic filler payload 0123456789abcdef0123456789\n";
            for _ in 0..75_000 {
                f.write_all(filler.as_bytes()).unwrap();
            }
            for i in 0..50 {
                writeln!(
                    f,
                    "2026-12-05T01:05:00Z ERROR tail-hit-{i} tail_marker_only"
                )
                .unwrap();
            }
        }

        let uri = ResourceUri::parse(&format!(
            "file:///{}",
            log_path
                .to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle {
            uri,
            path: log_path.clone(),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();
        assert!(!session.info().indexing_complete);

        // Stage 1 returns immediately at 4 MiB cap with scanning: true and first 30 ERRORs
        let cancel_1 = CancelToken::new();
        let (stage1, maybe_job1) = session
            .start_filter_progressive(
                TextFilterQuery {
                    levels: vec!["error".to_string()],
                    ..Default::default()
                },
                &cancel_1,
            )
            .unwrap();
        assert!(stage1.active);
        assert!(stage1.scanning);
        assert_eq!(stage1.matched_lines, 30);

        // O(1) offset viewport read works while sparse line index is incomplete
        let vp1 = session.read_filtered_viewport(0, 20, 0, 256).unwrap();
        assert_eq!(vp1.lines.len(), 20);
        assert!(vp1.lines[0].text.contains("stage1-hit-0"));

        // Run background Stage 2 job to completion
        let job1 = maybe_job1.expect("expected background job for > 4 MiB file");
        session.run_progressive_filter_job(job1, &cancel_1).unwrap();
        let done_status = session.filter_status();
        assert!(!done_status.scanning);
        assert_eq!(done_status.matched_lines, 80);
        assert_eq!(done_status.level_counts.error, 80);

        let vp_tail = session.read_filtered_viewport(75, 10, 0, 256).unwrap();
        assert_eq!(vp_tail.lines.len(), 5);
        assert!(vp_tail.lines[0].text.contains("tail-hit-45"));

        // Generation cancellation + mixed CJK/ASCII case-insensitive matching
        let cancel_2 = CancelToken::new();
        let (cjk_s1, maybe_job2) = session
            .start_filter_progressive(
                TextFilterQuery {
                    include: "支付token".to_string(),
                    case_sensitive: false,
                    ..Default::default()
                },
                &cancel_2,
            )
            .unwrap();
        assert_eq!(cjk_s1.matched_lines, 1);

        // Supersede job2 with job3 before running job2
        let cancel_3 = CancelToken::new();
        let (s3, maybe_job3) = session
            .start_filter_progressive(
                TextFilterQuery {
                    include: "tail_marker_only".to_string(),
                    case_sensitive: false,
                    ..Default::default()
                },
                &cancel_3,
            )
            .unwrap();
        assert_eq!(s3.matched_lines, 0);
        assert!(s3.scanning);

        if let Some(job2) = maybe_job2 {
            session.run_progressive_filter_job(job2, &cancel_2).unwrap();
        }
        // Stale job2 must not overwrite job3's state
        assert_eq!(session.filter_status().matched_lines, 0);

        let job3 = maybe_job3.expect("expected job3");
        session.run_progressive_filter_job(job3, &cancel_3).unwrap();
        let final_s3 = session.filter_status();
        assert!(!final_s3.scanning);
        assert_eq!(final_s3.matched_lines, 50);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_term_include_and_or_and_multi_exclude_filters_accurately() {
        let sample = concat!(
            "2026-12-05T01:00:00Z INFO [search-engine] [worker-01] client=10.0.0.1 ok\n",
            "2026-12-05T01:00:01Z INFO [search-engine] [worker-02] client=10.21.15.100 noise\n",
            "2026-12-05T01:00:02Z ERROR [search-engine] [worker-01] client=10.21.15.100 timeout\n",
            "2026-12-05T01:00:03Z ERROR [payment-svc] [worker-03] 支付Timeout healthcheck\n",
            "2026-12-05T01:00:04Z ERROR [payment-svc] [worker-04] 支付timeout real_issue\n",
        );
        let handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/multi_filter.log").unwrap(),
            data: Arc::new(sample.as_bytes().to_vec()),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        // 1. Multi-include ALL (AND) + multi-exclude (NOR)
        let and_summary = session
            .apply_filter(
                TextFilterQuery {
                    include_terms: vec!["search-engine".to_string(), "worker-01".to_string()],
                    exclude_terms: vec!["10.21.15.100".to_string(), "healthcheck".to_string()],
                    include_mode: crate::filter::FilterCombineMode::All,
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(and_summary.matched_lines, 1);
        let vp_and = session.read_filtered_viewport(0, 10, 0, 256).unwrap();
        assert_eq!(vp_and.lines[0].line_number, 0);

        // 2. Multi-include ANY (OR) + CJK/ASCII mixed case-insensitive + multi-exclude
        let or_summary = session
            .apply_filter(
                TextFilterQuery {
                    include_terms: vec!["search-engine".to_string(), "支付TIMEOUT".to_string()],
                    exclude_terms: vec!["10.21.15.100".to_string(), "healthcheck".to_string()],
                    include_mode: crate::filter::FilterCombineMode::Any,
                    case_sensitive: false,
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(or_summary.matched_lines, 2);
        let vp_or = session.read_filtered_viewport(0, 10, 0, 256).unwrap();
        assert_eq!(vp_or.lines[0].line_number, 0);
        assert_eq!(vp_or.lines[1].line_number, 4);

        // 3. Multi-term Find (search_multi) mirrors Filter AND/OR + multi-exclude behavior
        let sink_and = SinkCollector(Mutex::new(Vec::new()));
        let hits_and = session
            .search_multi(
                "",
                &["search-engine".to_string(), "worker-01".to_string()],
                "",
                &["10.21.15.100".to_string(), "healthcheck".to_string()],
                crate::filter::FilterCombineMode::All,
                false,
                false,
                10,
                1,
                &CancelToken::new(),
                &sink_and,
            )
            .unwrap();
        // Line 0 matches both include terms (2 hit anchors on line 0) and neither exclude term
        assert_eq!(hits_and, 2);
        let collected_and = sink_and.0.lock().unwrap();
        assert_eq!(collected_and.len(), 1);
        if let EngineEvent::SearchHitBatch { anchors, .. } = &collected_and[0] {
            assert_eq!(anchors.len(), 2);
            for a in anchors {
                if let omniview_core::AnchorCoordinate::TextByteRange { line_hint, .. } = a {
                    assert_eq!(*line_hint, Some(0));
                }
            }
        }

        let sink_or = SinkCollector(Mutex::new(Vec::new()));
        let hits_or = session
            .search_multi(
                "",
                &["search-engine".to_string(), "支付TIMEOUT".to_string()],
                "",
                &["10.21.15.100".to_string(), "healthcheck".to_string()],
                crate::filter::FilterCombineMode::Any,
                false,
                false,
                10,
                2,
                &CancelToken::new(),
                &sink_or,
            )
            .unwrap();
        // Matches line 0 (search-engine) and line 4 (支付timeout) = 2 hits
        assert_eq!(hits_or, 2);
    }

    #[test]
    fn large_file_exact_filtered_and_zoomed_histogram_streams_without_sampling() {
        let dir = std::env::temp_dir().join(format!(
            "omniview_hist_large_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("large_hist.log");

        // > 5 MiB so LargeTextStorage is active cleanly
        {
            let mut f = fs::File::create(&log_path).unwrap();
            for i in 0..70_000u64 {
                let sec = i % 60;
                let min = (i / 60) % 60;
                let hr = i / 3600;
                if i == 100 || i == 69_900 {
                    writeln!(
                        f,
                        "2026-12-05T{hr:02}:{min:02}:{sec:02}Z ERROR [payment-svc] critical_spike line={i} padding_0123456789abcdef0123456789"
                    )
                    .unwrap();
                } else {
                    writeln!(
                        f,
                        "2026-12-05T{hr:02}:{min:02}:{sec:02}Z INFO  [api-gateway] healthy traffic line={i} padding_0123456789abcdef0123456789"
                    )
                    .unwrap();
                }
            }
        }

        let uri = ResourceUri::parse(&format!(
            "file:///{}",
            log_path
                .to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle {
            uri,
            path: log_path.clone(),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        // Unfiltered large histogram -> sampled == false, exact 70,000 matched lines, 2 errors
        let full = session
            .compute_time_histogram_with_options(24, None, None, true, &CancelToken::new())
            .unwrap();
        assert!(full.has_timestamps);
        assert!(!full.sampled);
        assert!(!full.filtered);
        assert_eq!(full.total_matched, 70_000);
        assert_eq!(full.total_errors, 2);

        // Apply payment-svc filter, then verify timeline reflects only the 2 filtered ERROR lines
        session
            .apply_filter(
                TextFilterQuery {
                    include: "payment-svc".to_string(),
                    ..Default::default()
                },
                &CancelToken::new(),
            )
            .unwrap();
        let filtered_hist = session
            .compute_time_histogram_with_options(24, None, None, true, &CancelToken::new())
            .unwrap();
        assert!(!filtered_hist.sampled);
        assert!(filtered_hist.filtered);
        assert_eq!(filtered_hist.total_matched, 2);
        assert_eq!(filtered_hist.total_errors, 2);
        assert!(filtered_hist.peak_error_bucket_idx.is_some());

        // Zoom into the first bucket (narrow slice) -> finds only the early error
        let b0 = &filtered_hist.buckets[0];
        let zoomed = session
            .compute_time_histogram_with_options(
                12,
                Some(b0.start_ms),
                Some(b0.end_ms),
                true,
                &CancelToken::new(),
            )
            .unwrap();
        assert_eq!(zoomed.total_matched, 1);
        assert_eq!(zoomed.total_errors, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn excerpt_supports_bookmark_context_span_line_numbers_and_markdown_report() {
        let raw = concat!(
            "2026-12-05T10:00:00Z INFO line-1 boot\n",
            "2026-12-05T10:00:01Z INFO line-2 Bearer tok_abc123456\n",
            "2026-12-05T10:00:02Z WARN line-3 slow\n",
            "2026-12-05T10:00:03Z INFO line-4 middle\n",
            "2026-12-05T10:00:04Z INFO line-5 middle\n",
            "2026-12-05T10:00:05Z INFO line-6 pre-error\n",
            "2026-12-05T10:00:06Z ERROR line-7 fatal\n",
            "2026-12-05T10:00:07Z INFO line-8 post-error\n",
        );
        let handle = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/logs/clip.log").unwrap(),
            data: Arc::new(raw.as_bytes().to_vec()),
        });
        let session = TextViewerSession::open(handle, "log").unwrap();

        // 1. Bookmarks + context_radius=1 + line numbers (bookmarks 1 and 6 -> lines 0..=2 and 5..=7, gap between 2 and 5)
        let ctx_res = session
            .build_excerpt_with_options(
                TextExcerptSource::Bookmarks,
                &[1, 6],
                true,
                100,
                &TextExcerptOptions {
                    context_radius: 1,
                    include_line_numbers: true,
                    format: TextExcerptFormat::Plain,
                    title: None,
                    bookmark_meta: Vec::new(),
                },
            )
            .unwrap();
        assert_eq!(ctx_res.line_count, 6);
        assert!(ctx_res.content.contains("L2 ★ |"));
        assert!(ctx_res.content.contains("L7 ★ |"));
        assert!(ctx_res.content.contains("[REDACTED_TOKEN]"));
        assert!(ctx_res.content.contains("--- ... omitted 2 lines ... ---"));

        // 2. BookmarkSpan (#2..=#7 => lines 1..=6 = 6 lines) formatted as Markdown incident report
        let md_res = session
            .build_excerpt_with_options(
                TextExcerptSource::BookmarkSpan,
                &[1, 6],
                true,
                100,
                &TextExcerptOptions {
                    context_radius: 0,
                    include_line_numbers: true,
                    format: TextExcerptFormat::Markdown,
                    title: Some("clip.log".to_string()),
                    bookmark_meta: vec![
                        ExcerptBookmarkMeta {
                            line_number: 1,
                            note: Some("Entry request".to_string()),
                            delta_label: Some("Start".to_string()),
                        },
                        ExcerptBookmarkMeta {
                            line_number: 6,
                            note: Some("Fatal failure".to_string()),
                            delta_label: Some("+5.00 s".to_string()),
                        },
                    ],
                },
            )
            .unwrap();
        assert_eq!(md_res.line_count, 6);
        assert!(md_res.content.contains("# Log Excerpt: clip.log"));
        assert!(md_res.content.contains("| #2 | Start | Entry request |"));
        assert!(md_res.content.contains("| #7 | +5.00 s | Fatal failure |"));
        assert!(md_res.content.contains("```log"));
        assert!(md_res.content.contains("[REDACTED_TOKEN]"));
        assert!(!md_res.content.contains("tok_abc123456"));
    }

    #[test]
    fn reads_lines_at_anchors_and_detects_out_of_range_lines() {
        let dir = std::env::temp_dir().join(format!(
            "omniview_anchor_read_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sample.log");
        let content = b"2026-12-05T01:00:00Z INFO startup ok\n2026-12-05T01:00:05Z ERROR timeout\n";
        fs::write(&path, content).unwrap();

        let uri = ResourceUri::parse(&format!(
            "file:///{}",
            path.to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle { uri, path });
        let session = TextViewerSession::open(handle, "log").expect("session");

        let line1_offset = "2026-12-05T01:00:00Z INFO startup ok\n".len() as u64;
        let slices = session
            .read_lines_at_anchors(&[(0, 0), (1, line1_offset), (99, 9999)], 120)
            .expect("read anchors");
        assert_eq!(slices.len(), 3);
        assert_eq!(
            slices[0].as_ref().map(|s| s.text.as_str()),
            Some("2026-12-05T01:00:00Z INFO startup ok")
        );
        assert_eq!(
            slices[1].as_ref().map(|s| s.text.as_str()),
            Some("2026-12-05T01:00:05Z ERROR timeout")
        );
        assert!(slices[2].is_none());

        drop(session);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sparse_indexed_find_next_and_full_line_read_on_large_log() {
        let dir = std::env::temp_dir().join(format!(
            "omniview_p0_large_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("p0_large.log");
        let giant_padding = "x".repeat(42_000);
        let giant_json = format!(
            "{{\"level\":\"error\",\"service\":\"billing\",\"payload\":\"{giant_padding}\",\"tail_key\":\"tail_ok\"}}"
        );
        {
            let mut f = fs::File::create(&path).unwrap();
            // Line 0: > 42 KB single-line JSON (truncated in viewport, full in read_full_line)
            writeln!(f, "{giant_json}").unwrap();
            // Lines 1..=50_000 (~4.5 MB total -> LargeTextStorage with multiple SPARSE_STRIDE checkpoints)
            for i in 1..=50_000u64 {
                if i == 100 || i == 25_000 || i == 49_900 {
                    writeln!(
                        f,
                        "2026-12-05T02:00:00Z ERROR NEEDLE_TOKEN_CASE line={i} padding_0123456789abcdef0123456789abcdef"
                    )
                    .unwrap();
                } else {
                    writeln!(
                        f,
                        "2026-12-05T02:00:00Z INFO  ordinary traffic line={i} padding_0123456789abcdef0123456789abcdef"
                    )
                    .unwrap();
                }
            }
        }

        let uri = ResourceUri::parse(&format!(
            "file:///{}",
            path.to_string_lossy()
                .replace('\\', "/")
                .trim_start_matches('/')
        ))
        .unwrap();
        let handle = Arc::new(DynamicFileHandle { uri, path });
        let session = TextViewerSession::open(handle, "log").expect("open large");
        let (total, complete) = session
            .complete_background_index(&CancelToken::new())
            .expect("bg index");
        assert!(complete);
        assert!(total > 50_000);

        // Viewport truncates giant line 0, while read_full_line returns complete valid JSON
        let vp = session.read_viewport(0, 1, 0, 8192).expect("viewport");
        assert!(vp.lines[0].truncated);
        let full = session
            .read_full_line(0, 512 * 1024)
            .expect("full line")
            .expect("some line");
        assert!(!full.truncated);
        assert!(full.text.ends_with("\"tail_key\":\"tail_ok\"}"));
        let parsed: serde_json::Value = serde_json::from_str(&full.text).expect("valid full json");
        assert_eq!(parsed["tail_key"], "tail_ok");

        // Forward, backward, and wrap-around sparse-indexed jumps (case-sensitive SIMD memmem)
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 0, false, true)
                .unwrap(),
            Some(100)
        );
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 100, false, true)
                .unwrap(),
            Some(25_000)
        );
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 25_000, false, true)
                .unwrap(),
            Some(49_900)
        );
        // Wrap around forward past last match -> returns first match (100)
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 49_900, false, true)
                .unwrap(),
            Some(100)
        );
        // Backward from 49_900 -> 25_000 -> 100 -> wraps to 49_900
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 49_900, true, true)
                .unwrap(),
            Some(25_000)
        );
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 25_000, true, true)
                .unwrap(),
            Some(100)
        );
        assert_eq!(
            session
                .find_next_occurrence("NEEDLE_TOKEN_CASE", 100, true, true)
                .unwrap(),
            Some(49_900)
        );
        // Case-sensitive mismatch returns None
        assert_eq!(
            session
                .find_next_occurrence("needle_token_case", 0, false, true)
                .unwrap(),
            None
        );

        drop(session);
        let _ = fs::remove_dir_all(&dir);
    }

    fn large_markdown_session(lines: &[String]) -> TextViewerSession {
        let data = lines.join("\n").into_bytes();
        assert!(data.len() as u64 >= SMALL_FILE_THRESHOLD);
        let uri = ResourceUri::parse("file:///D:/large.md").unwrap();
        TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(data),
            }),
            "md",
        )
        .expect("open large markdown")
    }

    #[test]
    fn large_markdown_preview_pages_past_viewport_cap_and_reports_real_line_count() {
        let filler = "x".repeat(1_100);
        let mut lines: Vec<String> = (0..5_000).map(|i| format!("p{i} {filler}")).collect();
        lines[0] = "# EarlyBig".to_string();
        lines[798] = "# MID400".to_string();
        lines[1_999] = "# LastPreviewed".to_string();
        lines[2_500] = "# BeyondPreview".to_string();
        let session = large_markdown_session(&lines);

        let html = session.render_markdown().expect("render");
        assert!(html.contains("EarlyBig"));
        // Line 799 lives far beyond the 500-line viewport cap and must still be rendered.
        assert!(html.contains("MID400"));
        assert!(html.contains("LastPreviewed"));
        assert!(!html.contains("BeyondPreview"));
        assert!(html.contains(&format!(
            "data-md-preview-lines=\"{LARGE_MD_PREVIEW_LINES}\""
        )));
    }

    #[test]
    fn large_markdown_under_preview_limit_is_complete_and_restores_long_lines() {
        // ~1000 lines of 5 KB: above the small-file threshold, every line wider than the
        // preview column window, and fewer lines than the preview limit.
        let filler = "y".repeat(5_000);
        let mut lines: Vec<String> = (0..1_000).map(|i| format!("p{i} {filler}")).collect();
        lines[999] = format!("# TailHeading {filler}END_OF_LONG_LINE");
        let session = large_markdown_session(&lines);

        let html = session.render_markdown().expect("render");
        assert!(html.contains("TailHeading"));
        assert!(html.contains("END_OF_LONG_LINE"));
        assert!(!html.contains("data-md-truncated"));
    }

    #[test]
    fn viewport_reads_are_capped_so_callers_must_page() {
        let text: String = (0..1_200).map(|i| format!("line {i}\n")).collect();
        let uri = ResourceUri::parse("file:///D:/cap.txt").unwrap();
        let session = TextViewerSession::open(
            Arc::new(MemHandle {
                uri,
                data: Arc::new(text.into_bytes()),
            }),
            "txt",
        )
        .unwrap();
        let vp = session.read_viewport(0, 5_000, 0, 120).unwrap();
        assert_eq!(vp.lines.len(), MAX_VIEWPORT_LINES);
        assert!(vp.total_lines > MAX_VIEWPORT_LINES as u64);
    }
}
