use crate::fingerprint::{compute_fast_fingerprint, compute_full_blake3};
use crate::logger::{LogLevel, SanitizedLogger};
use crate::sniff::detect_format;
use omniview_core::{
    AdSlotConfig, AnchorCoordinate, AppError, CancelToken, DocumentCapabilities, DocumentMetadata,
    EngineEvent, EntitlementStatus, EventSink, HlcClock, PlatformHost, ResourceHandle,
    ResourceKind, ResourceUri,
};
use omniview_entitlement::EntitlementService;
use omniview_plugin_host::{PluginManager, PluginStatus, PDFIUM_PLUGIN_ID};
use omniview_storage::{BookmarkRecord, PreferenceScope, RecentFileSummary, StorageRepo};
use omniview_vfs::{uri_to_local_path, LocalFsProvider, VfsRouter};
use omniview_viewer_epub::{
    EpubBookInfo, EpubChapterContent, EpubResolvedLocation, EpubViewerSession,
};
use omniview_viewer_image::{ImageAssetKind, ImageDocumentInfo, ImageViewerSession};
use omniview_viewer_office::{
    OfficeDocumentInfo, OfficeViewerSession, PptxSlideContent, SheetRangeResponse,
};
use omniview_viewer_pdf::{
    GlobalPdfRenderCache, PdfContentBox, PdfDocumentAnnotationItem, PdfDocumentInfo,
    PdfPageAnnotation, PdfPageLink, PdfRenderRequest, PdfRenderedPrintPage, PdfSearchResponse,
    PdfTextSpan, PdfViewerSession, RenderPriority,
};
use omniview_viewer_text::{
    FilterCombineMode, TextDocumentInfo, TextExcerptOptions, TextExcerptSource,
    TextExportExcerptResponse, TextFilterQuery, TextFilterSummary, TextFilteredViewportResponse,
    TextJsonChildrenResponse, TextJsonNodeSliceResponse, TextLineSlice, TextMinimapResponse,
    TextTailPollResponse, TextTimeHistogramResponse, TextTimestampJumpResponse, TextViewerSession,
    TextViewportResponse,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocOpenResponse {
    pub doc_id: u64,
    pub file_id: String,
    pub uri: String,
    pub viewer_kind: String,
    pub capabilities: DocumentCapabilities,
    pub metadata: DocumentMetadata,
    pub fast_fingerprint: String,
    pub canonical_key: Option<String>,
    pub last_anchor: Option<AnchorCoordinate>,
    pub zoom_scale: f64,
    pub view_state: Option<serde_json::Value>,
    pub open_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageSiblingItem {
    pub uri: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocBookmarkItem {
    pub id: String,
    pub title: String,
    pub anchor: AnchorCoordinate,
    pub preview: Option<String>,
    pub stale: bool,
    pub created_at: i64,
}

struct OpenDocSession {
    file_id: String,
    uri: ResourceUri,
    cancel_hash: CancelToken,
    cancel_index: CancelToken,
    text_session: Option<Arc<TextViewerSession>>,
    image_session: Option<Arc<ImageViewerSession>>,
    epub_session: Option<Arc<EpubViewerSession>>,
    pdf_session: Option<Arc<PdfViewerSession>>,
    office_session: Option<Arc<OfficeViewerSession>>,
}

type ImagePrefetchQueue = Arc<Mutex<VecDeque<(String, Arc<ImageViewerSession>)>>>;

const MAX_PRE_CANCELLED_IDS: usize = 256;

#[derive(Default)]
struct TaskCancelRegistry {
    active: HashMap<u64, CancelToken>,
    pre_cancelled: VecDeque<u64>,
}

impl TaskCancelRegistry {
    fn register(&mut self, request_id: u64) -> CancelToken {
        let token = CancelToken::new();
        if let Some(pos) = self.pre_cancelled.iter().position(|&id| id == request_id) {
            self.pre_cancelled.remove(pos);
            token.cancel();
            return token;
        }
        self.active.insert(request_id, token.clone());
        token
    }

    fn cancel(&mut self, request_id: u64) {
        if let Some(token) = self.active.remove(&request_id) {
            token.cancel();
            return;
        }
        if !self.pre_cancelled.contains(&request_id) {
            if self.pre_cancelled.len() >= MAX_PRE_CANCELLED_IDS {
                self.pre_cancelled.pop_front();
            }
            self.pre_cancelled.push_back(request_id);
        }
    }

    fn finish(&mut self, request_id: u64) {
        self.active.remove(&request_id);
    }
}

struct PdfPrefetchJob {
    session: Arc<PdfViewerSession>,
    page_indices: Vec<u32>,
    scale: f32,
    rotation_deg: u16,
    cancel: CancelToken,
}

#[derive(Default)]
struct PdfPrefetchSlot {
    pending: Option<PdfPrefetchJob>,
    worker_running: bool,
}

pub struct OmniViewEngine {
    host: Arc<dyn PlatformHost>,
    sink: Arc<dyn EventSink>,
    vfs: Arc<VfsRouter>,
    storage: Arc<StorageRepo>,
    logger: Arc<SanitizedLogger>,
    clock: Arc<HlcClock>,
    plugin_manager: Arc<PluginManager>,
    entitlement: Arc<EntitlementService>,
    next_doc_id: AtomicU64,
    sessions: Mutex<HashMap<u64, OpenDocSession>>,
    recent_closed_files: Mutex<VecDeque<(u64, String)>>,
    tasks: Mutex<TaskCancelRegistry>,
    image_prefetch_cache: ImagePrefetchQueue,
    prefetch_cancel: Mutex<CancelToken>,
    pdf_prefetch: Arc<Mutex<PdfPrefetchSlot>>,
    pdf_render_cache: Arc<GlobalPdfRenderCache>,
}

impl OmniViewEngine {
    pub fn new(host: Arc<dyn PlatformHost>, sink: Arc<dyn EventSink>) -> Result<Self, AppError> {
        let mut router = VfsRouter::new();
        router.register(Box::new(LocalFsProvider));
        for custom_provider in host.register_platform_vfs_providers() {
            router.register(custom_provider);
        }

        let app_data_uri = host.app_data_dir_uri()?;
        let db_path = uri_to_local_path(&app_data_uri)?.join("omniview.db");
        let storage = Arc::new(StorageRepo::open(&db_path)?);

        let log_dir_uri = host.log_dir_uri()?;
        let log_dir = uri_to_local_path(&log_dir_uri)?;
        let logger = Arc::new(SanitizedLogger::new(log_dir));
        let clock = Arc::new(HlcClock::new(host.device_id()));
        let plugin_dir_uri = host.plugin_dir_uri()?;
        let plugin_dir = uri_to_local_path(&plugin_dir_uri)?;
        let mut bundled_dirs = Vec::new();
        if let Some(res_uri) = host.bundled_resource_dir_uri()? {
            bundled_dirs.push(uri_to_local_path(&res_uri)?);
        }
        let plugin_manager = Arc::new(PluginManager::with_bundled_dirs(
            plugin_dir,
            bundled_dirs,
            host.plugin_policy(),
        ));
        let entitlement = Arc::new(EntitlementService::load_from_host(host.as_ref())?);

        Ok(Self {
            host,
            sink,
            vfs: Arc::new(router),
            storage,
            logger,
            clock,
            plugin_manager,
            entitlement,
            next_doc_id: AtomicU64::new(1),
            sessions: Mutex::new(HashMap::new()),
            recent_closed_files: Mutex::new(VecDeque::with_capacity(32)),
            tasks: Mutex::new(TaskCancelRegistry::default()),
            image_prefetch_cache: Arc::new(Mutex::new(VecDeque::with_capacity(4))),
            prefetch_cancel: Mutex::new(CancelToken::new()),
            pdf_prefetch: Arc::new(Mutex::new(PdfPrefetchSlot::default())),
            pdf_render_cache: GlobalPdfRenderCache::default_shared(),
        })
    }

    pub fn doc_open(&self, raw_uri: &str) -> Result<DocOpenResponse, AppError> {
        let start = Instant::now();
        let uri = match ResourceUri::parse(raw_uri) {
            Ok(u) => u,
            Err(err) => {
                self.logger.log(
                    LogLevel::Warn,
                    "doc_open_invalid_uri",
                    Some(&err.code),
                    None,
                    None,
                    None,
                );
                return Err(err);
            }
        };

        let entry = self.vfs.stat(&uri)?;
        let handle = self.vfs.open_read(&uri)?;
        let detected = match detect_format(handle.as_ref()) {
            Ok(d) => d,
            Err(err) => {
                self.logger.log(
                    LogLevel::Warn,
                    "doc_open_unsupported",
                    Some(&err.code),
                    None,
                    entry.size_bytes,
                    None,
                );
                return Err(err);
            }
        };

        let handle_arc: Arc<dyn ResourceHandle> = Arc::from(handle);
        let log_open_failure = |err: &AppError| {
            self.logger.log(
                LogLevel::Warn,
                "doc_open_failed",
                Some(&err.code),
                Some(detected.viewer_kind),
                entry.size_bytes,
                None,
            );
        };

        let text_session = if detected.viewer_kind == "text" {
            Some(Arc::new(
                TextViewerSession::open(Arc::clone(&handle_arc), &detected.mime_or_ext)
                    .inspect_err(log_open_failure)?,
            ))
        } else {
            None
        };

        let image_session = if detected.viewer_kind == "image" {
            let cached = {
                let mut cache = self
                    .image_prefetch_cache
                    .lock()
                    .unwrap_or_else(|p| p.into_inner());
                cache
                    .iter()
                    .position(|(u, _)| u == uri.as_str())
                    .and_then(|pos| cache.remove(pos))
                    .map(|(_, s)| s)
            };
            let session = match cached {
                Some(s) => s,
                None => Arc::new(
                    ImageViewerSession::open(Arc::clone(&handle_arc), &detected.mime_or_ext)
                        .inspect_err(log_open_failure)?,
                ),
            };
            Some(session)
        } else {
            None
        };

        let epub_session = if detected.viewer_kind == "epub" {
            Some(Arc::new(
                EpubViewerSession::open(Arc::clone(&handle_arc)).inspect_err(log_open_failure)?,
            ))
        } else {
            None
        };

        let pdf_session = if detected.viewer_kind == "pdf" {
            let entry_path = self
                .plugin_manager
                .resolve_verified_entry(PDFIUM_PLUGIN_ID)
                .ok();
            Some(Arc::new(
                PdfViewerSession::open_with_shared_cache(
                    Arc::clone(&handle_arc),
                    entry.name.clone(),
                    entry_path.as_deref(),
                    Arc::clone(&self.pdf_render_cache),
                )
                .inspect_err(log_open_failure)?,
            ))
        } else {
            None
        };

        let office_session = if detected.viewer_kind == "office" {
            Some(Arc::new(
                OfficeViewerSession::open(Arc::clone(&handle_arc), &detected.mime_or_ext)
                    .inspect_err(log_open_failure)?,
            ))
        } else {
            None
        };

        let fast_fp = compute_fast_fingerprint(handle_arc.as_ref())?;
        let hlc_str = self.clock.now().to_canonical();
        let opened = self.storage.upsert_opened_file(
            self.host.device_id(),
            &uri,
            &fast_fp,
            entry.size_bytes,
            &detected.mime_or_ext,
            &entry.name,
            &hlc_str,
        )?;

        let doc_id = self.next_doc_id.fetch_add(1, Ordering::Relaxed);
        let cancel_hash = CancelToken::new();
        let cancel_index = CancelToken::new();

        let is_text = text_session.is_some();
        let is_epub = epub_session.is_some();
        let is_pdf = pdf_session.is_some();
        let office_caps = office_session.as_ref().map(|s| s.capabilities());

        {
            let mut guard = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.insert(
                doc_id,
                OpenDocSession {
                    file_id: opened.file_id.clone(),
                    uri: uri.clone(),
                    cancel_hash: cancel_hash.clone(),
                    cancel_index: cancel_index.clone(),
                    text_session: text_session.clone(),
                    image_session,
                    epub_session,
                    pdf_session,
                    office_session,
                },
            );
        }

        if let Some(ts_session) = text_session {
            let info = ts_session.info();
            if !info.indexing_complete {
                let sink = Arc::clone(&self.sink);
                let cancel_bg = cancel_index.clone();
                std::thread::spawn(move || {
                    if let Ok((total_lines, true)) =
                        ts_session.complete_background_index(&cancel_bg)
                    {
                        sink.emit(EngineEvent::TextIndexCompleted {
                            doc_id,
                            total_lines,
                        });
                    }
                });
            }
        }

        // Spawn background full BLAKE3 calculation if canonical_key is not yet populated.
        if opened.canonical_key.is_none() {
            let vfs = Arc::clone(&self.vfs);
            let storage = Arc::clone(&self.storage);
            let clock = Arc::clone(&self.clock);
            let sink = Arc::clone(&self.sink);
            let file_id_bg = opened.file_id.clone();
            let uri_bg = uri.clone();
            let cancel_bg = cancel_hash.clone();

            std::thread::spawn(move || {
                if let Ok(bg_handle) = vfs.open_read(&uri_bg) {
                    if let Ok(Some(hex)) = compute_full_blake3(bg_handle.as_ref(), &cancel_bg) {
                        let ts = clock.now().to_canonical();
                        if let Ok(canonical) = storage.update_full_hash(&file_id_bg, &hex, &ts) {
                            sink.emit(EngineEvent::HashComputed {
                                file_id: file_id_bg,
                                canonical_key: canonical,
                            });
                        }
                    }
                }
            });
        }

        let open_ms = start.elapsed().as_millis() as u64;
        self.logger.log(
            LogLevel::Info,
            "doc_open",
            None,
            Some(detected.viewer_kind),
            entry.size_bytes,
            Some(open_ms),
        );

        Ok(DocOpenResponse {
            doc_id,
            file_id: opened.file_id,
            uri: uri.as_str().to_string(),
            viewer_kind: detected.viewer_kind.to_string(),
            capabilities: DocumentCapabilities {
                read: true,
                search: is_text || is_pdf,
                outline: is_epub || is_pdf || office_caps.is_some_and(|c| c.outline),
                text_extract: is_text || is_pdf || office_caps.is_some_and(|c| c.text_extract),
                edit: false,
                export: false,
            },
            metadata: DocumentMetadata {
                title: entry.name,
                mime_or_ext: detected.mime_or_ext,
                size_bytes: entry.size_bytes,
            },
            fast_fingerprint: fast_fp,
            canonical_key: opened.canonical_key,
            last_anchor: opened.last_anchor,
            zoom_scale: opened.zoom_scale,
            view_state: opened.view_state,
            open_ms,
        })
    }

    pub fn doc_close(&self, doc_id: u64) -> Result<(), AppError> {
        let removed = {
            let mut guard = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.remove(&doc_id)
        };
        if let Some(session) = removed {
            session.cancel_hash.cancel();
            session.cancel_index.cancel();
            let mut closed_guard = self
                .recent_closed_files
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if closed_guard.len() >= 32 {
                closed_guard.pop_front();
            }
            closed_guard.push_back((doc_id, session.file_id));
            let _ = &session.uri;
        }
        Ok(())
    }

    fn get_text_session(&self, doc_id: u64) -> Result<Arc<TextViewerSession>, AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        session
            .text_session
            .clone()
            .ok_or_else(AppError::unsupported_format)
    }

    pub fn doc_uri(&self, doc_id: u64) -> Result<ResourceUri, AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        Ok(session.uri.clone())
    }

    pub fn text_get_info(&self, doc_id: u64) -> Result<TextDocumentInfo, AppError> {
        Ok(self.get_text_session(doc_id)?.info())
    }

    pub fn text_read_viewport(
        &self,
        doc_id: u64,
        start_line: u64,
        line_count: usize,
        col_start: usize,
        max_cols: usize,
    ) -> Result<TextViewportResponse, AppError> {
        self.get_text_session(doc_id)?
            .read_viewport(start_line, line_count, col_start, max_cols)
    }

    pub fn text_set_encoding(
        &self,
        doc_id: u64,
        encoding_name: &str,
    ) -> Result<TextDocumentInfo, AppError> {
        self.get_text_session(doc_id)?.set_encoding(encoding_name)
    }

    pub fn text_render_markdown(&self, doc_id: u64) -> Result<String, AppError> {
        self.get_text_session(doc_id)?.render_markdown()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn text_search(
        &self,
        doc_id: u64,
        query: String,
        exclude: String,
        case_sensitive: bool,
        use_regex: bool,
        request_id: u64,
    ) -> Result<(), AppError> {
        self.text_search_multi(
            doc_id,
            query,
            Vec::new(),
            exclude,
            Vec::new(),
            FilterCombineMode::All,
            case_sensitive,
            use_regex,
            request_id,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn text_search_multi(
        &self,
        doc_id: u64,
        query: String,
        include_terms: Vec<String>,
        exclude: String,
        exclude_terms: Vec<String>,
        include_mode: FilterCombineMode,
        case_sensitive: bool,
        use_regex: bool,
        request_id: u64,
    ) -> Result<(), AppError> {
        TextViewerSession::validate_search_multi(
            &query,
            &include_terms,
            &exclude,
            &exclude_terms,
            include_mode,
            case_sensitive,
            use_regex,
        )?;
        let session = self.get_text_session(doc_id)?;
        let cancel = self.register_cancellable_task(request_id);
        let sink = Arc::clone(&self.sink);
        std::thread::spawn(move || {
            let _ = session.search_multi(
                &query,
                &include_terms,
                &exclude,
                &exclude_terms,
                include_mode,
                case_sensitive,
                use_regex,
                doc_id,
                request_id,
                &cancel,
                sink.as_ref(),
            );
        });
        Ok(())
    }

    pub fn text_filter_apply(
        &self,
        doc_id: u64,
        query: TextFilterQuery,
        request_id: u64,
    ) -> Result<TextFilterSummary, AppError> {
        let session = self.get_text_session(doc_id)?;
        let cancel = self.register_cancellable_task(request_id);
        let (summary, job_opt) = session.start_filter_progressive(query, &cancel)?;
        if let Some(job) = job_opt {
            let session_bg = Arc::clone(&session);
            let cancel_bg = cancel;
            std::thread::spawn(move || {
                let _ = session_bg.run_progressive_filter_job(job, &cancel_bg);
            });
        }
        Ok(summary)
    }

    pub fn text_filter_status(&self, doc_id: u64) -> Result<TextFilterSummary, AppError> {
        Ok(self.get_text_session(doc_id)?.filter_status())
    }

    pub fn text_read_filtered_viewport(
        &self,
        doc_id: u64,
        start_index: u64,
        line_count: usize,
        col_start: usize,
        max_cols: usize,
    ) -> Result<TextFilteredViewportResponse, AppError> {
        self.get_text_session(doc_id)?.read_filtered_viewport(
            start_index,
            line_count,
            col_start,
            max_cols,
        )
    }

    pub fn text_read_context_lines(
        &self,
        doc_id: u64,
        center_line: u64,
        before: usize,
        after: usize,
        col_start: usize,
        max_cols: usize,
    ) -> Result<Vec<TextLineSlice>, AppError> {
        self.get_text_session(doc_id)?.read_context_lines(
            center_line,
            before,
            after,
            col_start,
            max_cols,
        )
    }

    pub fn text_read_lines(
        &self,
        doc_id: u64,
        line_numbers: &[u64],
        col_start: usize,
        max_cols: usize,
    ) -> Result<Vec<TextLineSlice>, AppError> {
        self.get_text_session(doc_id)?
            .read_lines_by_numbers(line_numbers, col_start, max_cols)
    }

    pub fn text_read_full_line(
        &self,
        doc_id: u64,
        line_number: u64,
        max_bytes: usize,
    ) -> Result<Option<TextLineSlice>, AppError> {
        self.get_text_session(doc_id)?
            .read_full_line(line_number, max_bytes)
    }

    pub fn text_json_inspect_children(
        &self,
        doc_id: u64,
        start_byte: u64,
        end_byte: u64,
        offset: u64,
        limit: usize,
    ) -> Result<TextJsonChildrenResponse, AppError> {
        self.get_text_session(doc_id)?
            .inspect_json_children(start_byte, end_byte, offset, limit)
    }

    pub fn text_json_read_node(
        &self,
        doc_id: u64,
        start_byte: u64,
        end_byte: u64,
        max_bytes: usize,
    ) -> Result<TextJsonNodeSliceResponse, AppError> {
        self.get_text_session(doc_id)?
            .read_json_node(start_byte, end_byte, max_bytes)
    }

    /// Reads a local image referenced by relative path inside an open Markdown document via VFS.
    pub fn text_read_markdown_image(
        &self,
        doc_id: u64,
        rel_path: &str,
    ) -> Result<(Vec<u8>, &'static str), AppError> {
        let clean_rel = rel_path.split(['?', '#']).next().unwrap_or(rel_path).trim();
        let ext = clean_rel
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime: &'static str = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            "bmp" => "image/bmp",
            "ico" => "image/x-icon",
            "avif" => "image/avif",
            _ => return Err(AppError::invalid_uri(rel_path)),
        };

        let doc_uri = {
            let guard = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
            let session = guard
                .get(&doc_id)
                .ok_or_else(|| AppError::file_not_found(&doc_id.to_string()))?;
            if session.text_session.is_none() {
                return Err(AppError::file_not_found(&doc_id.to_string()));
            }
            session.uri.clone()
        };

        let img_uri = doc_uri.resolve_relative(clean_rel)?;
        let handle = self.vfs.open_read(&img_uri)?;
        let mut reader = handle.open_reader()?;
        const MAX_MD_IMAGE_BYTES: usize = 16 * 1024 * 1024;
        let mut buf = Vec::new();
        let mut limited = std::io::Read::take(&mut reader, (MAX_MD_IMAGE_BYTES + 1) as u64);
        std::io::Read::read_to_end(&mut limited, &mut buf)
            .map_err(|e| AppError::internal(format!("read md image: {e}")))?;
        if buf.len() > MAX_MD_IMAGE_BYTES {
            return Err(AppError::internal("markdown image exceeds 16 MiB cap"));
        }
        Ok((buf, mime))
    }

    pub fn text_poll_tail(&self, doc_id: u64) -> Result<TextTailPollResponse, AppError> {
        self.get_text_session(doc_id)?.poll_tail()
    }

    pub fn text_jump_timestamp(
        &self,
        doc_id: u64,
        query: &str,
    ) -> Result<TextTimestampJumpResponse, AppError> {
        self.get_text_session(doc_id)?.jump_to_timestamp(query)
    }

    pub fn text_get_minimap(
        &self,
        doc_id: u64,
        bucket_count: usize,
        request_id: u64,
    ) -> Result<TextMinimapResponse, AppError> {
        let session = self.get_text_session(doc_id)?;
        let cancel = self.register_cancellable_task(request_id);
        session.compute_minimap(bucket_count, &cancel)
    }

    pub fn text_get_time_histogram(
        &self,
        doc_id: u64,
        bucket_count: usize,
        request_id: u64,
    ) -> Result<TextTimeHistogramResponse, AppError> {
        self.text_get_time_histogram_with_options(
            doc_id,
            bucket_count,
            None,
            None,
            false,
            request_id,
        )
    }

    pub fn text_get_time_histogram_with_options(
        &self,
        doc_id: u64,
        bucket_count: usize,
        start_ts_ms: Option<i64>,
        end_ts_ms: Option<i64>,
        use_active_filter: bool,
        request_id: u64,
    ) -> Result<TextTimeHistogramResponse, AppError> {
        let session = self.get_text_session(doc_id)?;
        let cancel = self.register_cancellable_task(request_id);
        session.compute_time_histogram_with_options(
            bucket_count,
            start_ts_ms,
            end_ts_ms,
            use_active_filter,
            &cancel,
        )
    }

    pub fn text_build_excerpt(
        &self,
        doc_id: u64,
        source: TextExcerptSource,
        bookmark_lines: &[u64],
        sanitize: bool,
        max_lines: usize,
    ) -> Result<TextExportExcerptResponse, AppError> {
        self.text_build_excerpt_with_options(
            doc_id,
            source,
            bookmark_lines,
            sanitize,
            max_lines,
            &TextExcerptOptions::default(),
        )
    }

    pub fn text_build_excerpt_with_options(
        &self,
        doc_id: u64,
        source: TextExcerptSource,
        bookmark_lines: &[u64],
        sanitize: bool,
        max_lines: usize,
        options: &TextExcerptOptions,
    ) -> Result<TextExportExcerptResponse, AppError> {
        self.get_text_session(doc_id)?.build_excerpt_with_options(
            source,
            bookmark_lines,
            sanitize,
            max_lines,
            options,
        )
    }

    pub fn text_find_next(
        &self,
        doc_id: u64,
        query: &str,
        from_line: u64,
        backward: bool,
        case_sensitive: bool,
    ) -> Result<Option<u64>, AppError> {
        self.get_text_session(doc_id)?.find_next_occurrence(
            query,
            from_line,
            backward,
            case_sensitive,
        )
    }

    fn get_image_session(
        &self,
        doc_id: u64,
    ) -> Result<(Arc<ImageViewerSession>, ResourceUri), AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        let img = session
            .image_session
            .clone()
            .ok_or_else(AppError::unsupported_format)?;
        Ok((img, session.uri.clone()))
    }

    pub fn image_get_info(&self, doc_id: u64) -> Result<ImageDocumentInfo, AppError> {
        Ok(self.get_image_session(doc_id)?.0.info())
    }

    pub fn image_read_asset(
        &self,
        doc_id: u64,
        kind: ImageAssetKind,
    ) -> Result<(Vec<u8>, &'static str), AppError> {
        self.get_image_session(doc_id)?.0.read_asset(kind)
    }

    pub fn image_list_siblings(&self, doc_id: u64) -> Result<Vec<ImageSiblingItem>, AppError> {
        let (_img, uri) = self.get_image_session(doc_id)?;
        let entry = self.vfs.stat(&uri)?;
        let Some(parent_uri) = entry.parent_uri else {
            return Ok(vec![ImageSiblingItem {
                uri: uri.as_str().to_string(),
                display_name: entry.name,
            }]);
        };
        let entries = self.vfs.list_dir(&parent_uri)?;
        let mut siblings: Vec<ImageSiblingItem> = entries
            .into_iter()
            .filter(|e| e.kind == ResourceKind::File && is_supported_image_name(&e.name))
            .map(|e| ImageSiblingItem {
                uri: e.uri.as_str().to_string(),
                display_name: e.name,
            })
            .collect();
        if siblings.is_empty() {
            siblings.push(ImageSiblingItem {
                uri: uri.as_str().to_string(),
                display_name: entry.name,
            });
        }
        Ok(siblings)
    }

    pub fn image_prefetch(&self, uris: Vec<String>) {
        let cancel = {
            let mut guard = self
                .prefetch_cancel
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            guard.cancel();
            let next = CancelToken::new();
            *guard = next.clone();
            next
        };
        let vfs = Arc::clone(&self.vfs);
        let cache = Arc::clone(&self.image_prefetch_cache);
        std::thread::spawn(move || {
            for raw in uris.into_iter().take(4) {
                if cancel.is_cancelled() {
                    break;
                }
                let Ok(uri) = ResourceUri::parse(&raw) else {
                    continue;
                };
                {
                    let guard = cache.lock().unwrap_or_else(|p| p.into_inner());
                    if guard.iter().any(|(u, _)| u == uri.as_str()) {
                        continue;
                    }
                }
                let Ok(handle) = vfs.open_read(&uri) else {
                    continue;
                };
                let Ok(detected) = detect_format(handle.as_ref()) else {
                    continue;
                };
                if detected.viewer_kind != "image" {
                    continue;
                }
                let handle_arc: Arc<dyn ResourceHandle> = Arc::from(handle);
                if let Ok(session) = ImageViewerSession::open(handle_arc, &detected.mime_or_ext) {
                    let mut guard = cache.lock().unwrap_or_else(|p| p.into_inner());
                    if !guard.iter().any(|(u, _)| u == uri.as_str()) {
                        if guard.len() >= 4 {
                            guard.pop_front();
                        }
                        guard.push_back((uri.as_str().to_string(), Arc::new(session)));
                    }
                }
            }
        });
    }

    fn get_epub_session(&self, doc_id: u64) -> Result<Arc<EpubViewerSession>, AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        session
            .epub_session
            .clone()
            .ok_or_else(AppError::unsupported_format)
    }

    pub fn epub_get_book_info(&self, doc_id: u64) -> Result<EpubBookInfo, AppError> {
        Ok(self.get_epub_session(doc_id)?.book_info())
    }

    pub fn epub_read_chapter(
        &self,
        doc_id: u64,
        spine_index: usize,
    ) -> Result<EpubChapterContent, AppError> {
        self.get_epub_session(doc_id)?.read_chapter(spine_index)
    }

    pub fn epub_resolve_cfi(
        &self,
        doc_id: u64,
        cfi: &str,
    ) -> Result<EpubResolvedLocation, AppError> {
        self.get_epub_session(doc_id)?.resolve_cfi(cfi)
    }

    pub fn epub_read_resource(
        &self,
        doc_id: u64,
        internal_path: &str,
    ) -> Result<(Vec<u8>, &'static str), AppError> {
        self.get_epub_session(doc_id)?.read_resource(internal_path)
    }

    pub fn plugin_status(&self, plugin_id: &str) -> PluginStatus {
        self.plugin_manager.status(plugin_id)
    }

    pub fn plugin_install(
        &self,
        plugin_id: &str,
        local_source_uri: Option<&str>,
    ) -> Result<PluginStatus, AppError> {
        if plugin_id != PDFIUM_PLUGIN_ID {
            return Err(AppError::plugin_not_installed(plugin_id));
        }
        let local_path = match local_source_uri {
            Some(raw) if !raw.trim().is_empty() => {
                let parsed = ResourceUri::parse(raw)?;
                Some(uri_to_local_path(&parsed)?)
            }
            _ => None,
        };
        self.plugin_manager.install_pdfium(
            self.host.as_ref(),
            self.sink.as_ref(),
            local_path.as_deref(),
            None,
        )
    }

    fn get_pdf_session(&self, doc_id: u64) -> Result<Arc<PdfViewerSession>, AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        session
            .pdf_session
            .clone()
            .ok_or_else(AppError::unsupported_format)
    }

    pub fn pdf_get_info(&self, doc_id: u64) -> Result<PdfDocumentInfo, AppError> {
        let session = self.get_pdf_session(doc_id)?;
        let info = session.info()?;
        if !info.plugin_installed {
            if let Ok(entry) = self.plugin_manager.resolve_verified_entry(PDFIUM_PLUGIN_ID) {
                return session.attach_pdfium(&entry);
            }
        }
        Ok(info)
    }

    pub fn pdf_unlock(&self, doc_id: u64, password: &str) -> Result<PdfDocumentInfo, AppError> {
        self.get_pdf_session(doc_id)?.unlock(password)
    }

    pub fn pdf_render_page(
        &self,
        doc_id: u64,
        page_index: u32,
        scale: f32,
        request_id: u64,
    ) -> Result<(Vec<u8>, &'static str), AppError> {
        self.pdf_render_page_with_options(
            doc_id,
            PdfRenderRequest {
                page_index,
                scale,
                rotation_deg: 0,
                crop: None,
                priority: if scale <= 0.35 {
                    RenderPriority::Low
                } else {
                    RenderPriority::High
                },
            },
            request_id,
        )
    }

    pub fn pdf_render_page_with_options(
        &self,
        doc_id: u64,
        req: PdfRenderRequest,
        request_id: u64,
    ) -> Result<(Vec<u8>, &'static str), AppError> {
        let session = self.get_pdf_session(doc_id)?;
        let cancel = if request_id > 0 {
            self.register_cancellable_task(request_id)
        } else {
            CancelToken::new()
        };
        let res = session
            .render_page_with_options(req, &cancel)
            .map(|(arc, mime)| (arc.to_vec(), mime));
        if request_id > 0 {
            let mut guard = self
                .tasks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.finish(request_id);
        }
        res
    }

    pub fn pdf_prefetch_pages(
        &self,
        doc_id: u64,
        page_indices: Vec<u32>,
        scale: f32,
        rotation_deg: u16,
    ) {
        if page_indices.is_empty() {
            return;
        }
        let Ok(session) = self.get_pdf_session(doc_id) else {
            return;
        };
        let cancel = session.reset_prefetch_token();
        let slot_arc = Arc::clone(&self.pdf_prefetch);
        let should_spawn = {
            let mut slot = slot_arc
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(prev) = slot.pending.take() {
                prev.cancel.cancel();
            }
            slot.pending = Some(PdfPrefetchJob {
                session,
                page_indices,
                scale,
                rotation_deg,
                cancel,
            });
            if slot.worker_running {
                false
            } else {
                slot.worker_running = true;
                true
            }
        };
        if should_spawn {
            std::thread::spawn(move || loop {
                let job = {
                    let mut slot = slot_arc
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    match slot.pending.take() {
                        Some(j) => j,
                        None => {
                            slot.worker_running = false;
                            return;
                        }
                    }
                };
                job.session.prefetch_pages_with_cancel(
                    &job.page_indices,
                    job.scale,
                    job.rotation_deg,
                    &job.cancel,
                );
            });
        }
    }

    pub fn pdf_get_page_text(
        &self,
        doc_id: u64,
        page_index: u32,
    ) -> Result<Vec<PdfTextSpan>, AppError> {
        self.get_pdf_session(doc_id)?.get_page_text(page_index)
    }

    pub fn pdf_get_page_content_box(
        &self,
        doc_id: u64,
        page_index: u32,
    ) -> Result<PdfContentBox, AppError> {
        self.get_pdf_session(doc_id)?
            .get_page_content_box(page_index)
    }

    pub fn pdf_get_page_links(
        &self,
        doc_id: u64,
        page_index: u32,
    ) -> Result<Vec<PdfPageLink>, AppError> {
        self.get_pdf_session(doc_id)?.get_page_links(page_index)
    }

    pub fn pdf_get_page_annotations(
        &self,
        doc_id: u64,
        page_index: u32,
    ) -> Result<Vec<PdfPageAnnotation>, AppError> {
        self.get_pdf_session(doc_id)?
            .get_page_annotations(page_index)
    }

    pub fn pdf_list_all_annotations(
        &self,
        doc_id: u64,
        request_id: u64,
    ) -> Result<Vec<PdfDocumentAnnotationItem>, AppError> {
        let session = self.get_pdf_session(doc_id)?;
        let cancel = if request_id > 0 {
            self.register_cancellable_task(request_id)
        } else {
            CancelToken::new()
        };
        let res = session.list_all_annotations(&cancel);
        if request_id > 0 {
            let mut guard = self
                .tasks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.finish(request_id);
        }
        res
    }

    pub fn pdf_extract_attachment(
        &self,
        doc_id: u64,
        index: u32,
    ) -> Result<(String, Vec<u8>), AppError> {
        self.get_pdf_session(doc_id)?.extract_attachment(index)
    }

    pub fn pdf_render_page_for_print(
        &self,
        doc_id: u64,
        page_index: u32,
        max_dim_px: u32,
        cancel: &CancelToken,
    ) -> Result<PdfRenderedPrintPage, AppError> {
        self.get_pdf_session(doc_id)?
            .render_page_for_print(page_index, max_dim_px, cancel)
    }

    pub fn pdf_search_detailed(
        &self,
        doc_id: u64,
        query: String,
        case_sensitive: bool,
        whole_word: bool,
        request_id: u64,
    ) -> Result<PdfSearchResponse, AppError> {
        let session = self.get_pdf_session(doc_id)?;
        let cancel = if request_id > 0 {
            self.register_cancellable_task(request_id)
        } else {
            CancelToken::new()
        };
        let res = session.search_detailed_streaming(
            &query,
            case_sensitive,
            whole_word,
            doc_id,
            request_id,
            &cancel,
            self.sink.as_ref(),
        );
        if request_id > 0 {
            let mut guard = self
                .tasks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.finish(request_id);
        }
        res
    }

    pub fn pdf_search(
        &self,
        doc_id: u64,
        query: String,
        case_sensitive: bool,
        request_id: u64,
    ) -> Result<(), AppError> {
        let session = self.get_pdf_session(doc_id)?;
        let cancel = self.register_cancellable_task(request_id);
        let sink = Arc::clone(&self.sink);
        std::thread::spawn(move || {
            let _ = session.search(
                &query,
                case_sensitive,
                doc_id,
                request_id,
                &cancel,
                sink.as_ref(),
            );
        });
        Ok(())
    }

    fn get_office_session(&self, doc_id: u64) -> Result<Arc<OfficeViewerSession>, AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        session
            .office_session
            .clone()
            .ok_or_else(AppError::unsupported_format)
    }

    pub fn office_get_info(&self, doc_id: u64) -> Result<OfficeDocumentInfo, AppError> {
        Ok(self.get_office_session(doc_id)?.info())
    }

    pub fn office_sheet_range(
        &self,
        doc_id: u64,
        sheet_index: usize,
        row_start: usize,
        row_count: usize,
        col_start: usize,
        col_count: usize,
    ) -> Result<SheetRangeResponse, AppError> {
        self.get_office_session(doc_id)?.read_sheet_range(
            sheet_index,
            row_start,
            row_count,
            col_start,
            col_count,
        )
    }

    pub fn office_get_slide(
        &self,
        doc_id: u64,
        slide_index: u32,
    ) -> Result<PptxSlideContent, AppError> {
        self.get_office_session(doc_id)?.get_slide(slide_index)
    }

    pub fn office_read_media(
        &self,
        doc_id: u64,
        media_id: &str,
    ) -> Result<(Vec<u8>, &'static str), AppError> {
        self.get_office_session(doc_id)?.read_media(media_id)
    }

    pub fn doc_save_reading_state(
        &self,
        doc_id: u64,
        anchor: Option<AnchorCoordinate>,
        zoom_scale: f64,
        view_state: Option<serde_json::Value>,
    ) -> Result<(), AppError> {
        let file_id = {
            let guard = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.get(&doc_id).map(|s| s.file_id.clone())
        };
        let resolved_file_id = match file_id {
            Some(id) => id,
            None => {
                let closed_guard = self
                    .recent_closed_files
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                closed_guard
                    .iter()
                    .rev()
                    .find(|(id, _)| *id == doc_id)
                    .map(|(_, fid)| fid.clone())
                    .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?
            }
        };
        let hlc_str = self.clock.now().to_canonical();
        self.storage.save_reading_state(
            &resolved_file_id,
            self.host.device_id(),
            anchor.as_ref(),
            zoom_scale,
            view_state.as_ref(),
            &hlc_str,
        )
    }

    pub fn doc_list_recent(&self, limit: usize) -> Result<Vec<RecentFileSummary>, AppError> {
        self.storage.list_recent_files(self.host.device_id(), limit)
    }

    fn get_session_file_and_text(
        &self,
        doc_id: u64,
    ) -> Result<(String, Option<Arc<TextViewerSession>>), AppError> {
        let guard = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let session = guard
            .get(&doc_id)
            .ok_or_else(|| AppError::internal(format!("unknown doc_id {doc_id}")))?;
        Ok((session.file_id.clone(), session.text_session.clone()))
    }

    fn hydrate_bookmark_items(
        &self,
        text_session: Option<&Arc<TextViewerSession>>,
        records: Vec<BookmarkRecord>,
    ) -> Result<Vec<DocBookmarkItem>, AppError> {
        if let Some(text) = text_session {
            let mut text_indices = Vec::new();
            let mut pairs = Vec::new();
            for (idx, rec) in records.iter().enumerate() {
                if let AnchorCoordinate::TextByteRange {
                    start_byte,
                    line_hint,
                    ..
                } = &rec.anchor
                {
                    text_indices.push(idx);
                    pairs.push((line_hint.unwrap_or(0), *start_byte));
                }
            }
            let hydrated = if pairs.is_empty() {
                Vec::new()
            } else {
                text.read_lines_at_anchors(&pairs, 120)?
            };
            let mut out: Vec<DocBookmarkItem> = records
                .into_iter()
                .map(|rec| DocBookmarkItem {
                    id: rec.id,
                    title: rec.title,
                    anchor: rec.anchor,
                    preview: None,
                    stale: false,
                    created_at: rec.created_at,
                })
                .collect();
            for (slot, slice_opt) in hydrated.into_iter().enumerate() {
                let item = &mut out[text_indices[slot]];
                match slice_opt {
                    Some(slice) => {
                        let clipped: String = slice.text.chars().take(120).collect();
                        item.preview = Some(clipped);
                        item.stale = false;
                    }
                    None => {
                        item.preview = None;
                        item.stale = true;
                    }
                }
            }
            Ok(out)
        } else {
            Ok(records
                .into_iter()
                .map(|rec| DocBookmarkItem {
                    id: rec.id,
                    title: rec.title,
                    anchor: rec.anchor,
                    preview: None,
                    stale: false,
                    created_at: rec.created_at,
                })
                .collect())
        }
    }

    pub fn doc_list_bookmarks(&self, doc_id: u64) -> Result<Vec<DocBookmarkItem>, AppError> {
        let (file_id, text_session) = self.get_session_file_and_text(doc_id)?;
        let records = self.storage.list_bookmarks(&file_id)?;
        self.hydrate_bookmark_items(text_session.as_ref(), records)
    }

    pub fn doc_upsert_bookmark(
        &self,
        doc_id: u64,
        bookmark_id: Option<String>,
        title: String,
        anchor: AnchorCoordinate,
    ) -> Result<DocBookmarkItem, AppError> {
        let (file_id, text_session) = self.get_session_file_and_text(doc_id)?;
        let hlc_str = self.clock.now().to_canonical();
        let record = self.storage.upsert_bookmark(
            &file_id,
            self.host.device_id(),
            bookmark_id.as_deref(),
            &title,
            &anchor,
            &hlc_str,
        )?;
        let mut items = self.hydrate_bookmark_items(text_session.as_ref(), vec![record])?;
        items
            .pop()
            .ok_or_else(|| AppError::internal("missing hydrated bookmark item"))
    }

    pub fn doc_delete_bookmark(&self, doc_id: u64, bookmark_id: String) -> Result<bool, AppError> {
        let (file_id, _) = self.get_session_file_and_text(doc_id)?;
        let hlc_str = self.clock.now().to_canonical();
        self.storage
            .soft_delete_bookmark(&file_id, &bookmark_id, &hlc_str)
    }

    pub fn doc_clear_bookmarks(&self, doc_id: u64) -> Result<usize, AppError> {
        let (file_id, _) = self.get_session_file_and_text(doc_id)?;
        let hlc_str = self.clock.now().to_canonical();
        self.storage.soft_delete_all_bookmarks(&file_id, &hlc_str)
    }

    pub fn register_cancellable_task(&self, request_id: u64) -> CancelToken {
        let mut guard = self
            .tasks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.register(request_id)
    }

    pub fn request_cancel(&self, request_id: u64) {
        let mut guard = self
            .tasks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.cancel(request_id);
    }

    pub fn entitlement_status(&self) -> EntitlementStatus {
        self.entitlement.status()
    }

    pub fn entitlement_apply_token(&self, token_json: &str) -> Result<EntitlementStatus, AppError> {
        self.entitlement
            .apply_token_json(self.host.as_ref(), token_json)
    }

    pub fn entitlement_clear_token(&self) -> Result<EntitlementStatus, AppError> {
        self.entitlement.clear_token(self.host.as_ref())
    }

    pub fn prefs_get(&self, key: &str) -> Result<Option<serde_json::Value>, AppError> {
        Ok(self.storage.get_preference(key)?.map(|(_, v)| v))
    }

    pub fn prefs_set(&self, key: &str, value: serde_json::Value) -> Result<(), AppError> {
        let hlc = self.clock.now().to_canonical();
        self.storage.set_preference(
            key,
            PreferenceScope::DeviceLocal,
            self.host.device_id(),
            &value,
            &hlc,
        )
    }

    pub fn ad_slot_config(&self) -> AdSlotConfig {
        let personalized_consent = self
            .storage
            .get_preference("ad_privacy_consent")
            .ok()
            .flatten()
            .and_then(|(_, v)| v.as_bool())
            .unwrap_or(true);
        AdSlotConfig {
            enabled: personalized_consent,
            delay_ms: 1500,
            consent_required: !personalized_consent,
            // Open-source Community builds ship with no live sponsor payload.
            payload_ready: false,
        }
    }
}

fn is_supported_image_name(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "ico" | "tif" | "tiff" | "svg"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use omniview_core::{FormFactor, PlatformKind, PluginPolicy, VfsProvider};
    use omniview_vfs::uri_from_local_path;
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;
    use uuid::Uuid;

    struct TestHost {
        root: PathBuf,
    }

    impl PlatformHost for TestHost {
        fn platform_kind(&self) -> PlatformKind {
            PlatformKind::Windows
        }
        fn form_factor(&self) -> FormFactor {
            FormFactor::Desktop
        }
        fn plugin_policy(&self) -> PluginPolicy {
            PluginPolicy::DynamicDownload
        }
        fn device_id(&self) -> &str {
            "test-win-device"
        }
        fn app_data_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("data"))
        }
        fn cache_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("cache"))
        }
        fn plugin_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("plugins"))
        }
        fn log_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("logs"))
        }
        fn system_locale(&self) -> Option<String> {
            Some("en".into())
        }
        fn secure_store_get(&self, _key: &str) -> Result<Option<String>, AppError> {
            Ok(None)
        }
        fn secure_store_set(&self, _key: &str, _value: &str) -> Result<(), AppError> {
            Ok(())
        }
        fn register_platform_vfs_providers(&self) -> Vec<Box<dyn VfsProvider>> {
            Vec::new()
        }
    }

    struct CaptureSink {
        events: Mutex<Vec<EngineEvent>>,
    }

    impl EventSink for CaptureSink {
        fn emit(&self, event: EngineEvent) {
            self.events
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(event);
        }
    }

    #[test]
    fn opens_restores_anchor_emits_hash_and_sanitizes_logs() {
        let root = std::env::temp_dir().join(format!("omniview_engine_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let secret_sample = root.join("TOP_SECRET_USER_PATH_MARKER.txt");
        fs::write(&secret_sample, b"line 1\nline 2\nline 3\n").expect("write test doc");

        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });

        let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("init engine");
        let uri = uri_from_local_path(&secret_sample).expect("file uri");

        let resp1 = engine.doc_open(uri.as_str()).expect("open doc 1");
        assert_eq!(resp1.viewer_kind, "text");
        assert!(resp1.last_anchor.is_none());

        let saved_anchor = AnchorCoordinate::TextByteRange {
            start_byte: 7,
            end_byte: 13,
            line_hint: Some(2),
        };
        engine
            .doc_save_reading_state(resp1.doc_id, Some(saved_anchor.clone()), 1.0, None)
            .expect("save anchor");

        // Wait briefly for background BLAKE3 event
        for _ in 0..30 {
            let count = sink.events.lock().unwrap_or_else(|p| p.into_inner()).len();
            if count > 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let events = sink.events.lock().unwrap_or_else(|p| p.into_inner());
        assert!(
            events
                .iter()
                .any(|e| matches!(e, EngineEvent::HashComputed { .. })),
            "expected HashComputed event"
        );
        drop(events);
        engine.doc_close(resp1.doc_id).expect("close doc");
        drop(engine);

        // Simulated restart: reopen engine and verify anchor & canonical_key restored
        let engine2 = OmniViewEngine::new(host, sink).expect("reinit engine");
        let resp2 = engine2.doc_open(uri.as_str()).expect("reopen doc");
        assert_eq!(resp2.last_anchor, Some(saved_anchor));
        assert!(resp2.canonical_key.is_some());

        // Trigger invalid URI error and verify sanitized logs contain zero raw paths
        let _ = engine2.doc_open("C:\\SENSITIVE_LOCAL_PATH\\leak.txt");
        let log_content =
            fs::read_to_string(root.join("logs").join("omniview.log")).expect("read log");
        assert!(
            !log_content.contains("TOP_SECRET_USER_PATH_MARKER"),
            "log leaked filename!"
        );
        assert!(
            !log_content.contains("SENSITIVE_LOCAL_PATH"),
            "log leaked invalid path!"
        );

        drop(engine2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fast_fingerprint_and_open_meets_200ms_budget_on_100mb_if_generated() {
        let generated = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .join("tests")
            .join(".generated")
            .join("large_100mb.txt");
        if !generated.exists() {
            // Also test on an inline 8MB temp file so test always exercises multi-MB chunking.
            let root = std::env::temp_dir().join(format!("omniview_bench_8mb_{}", Uuid::new_v4()));
            fs::create_dir_all(&root).expect("create root");
            let big = root.join("sample_8mb.txt");
            fs::write(&big, vec![b'a'; 8 * 1024 * 1024]).expect("write 8mb");
            let host = Arc::new(TestHost { root: root.clone() });
            let sink = Arc::new(CaptureSink {
                events: Mutex::new(Vec::new()),
            });
            let engine = OmniViewEngine::new(host, sink).expect("engine");
            let uri = uri_from_local_path(&big).expect("uri");
            let resp = engine.doc_open(uri.as_str()).expect("open 8mb");
            assert!(resp.open_ms < 200, "open_ms={}ms", resp.open_ms);
            engine.doc_close(resp.doc_id).expect("close");
            drop(engine);
            let _ = fs::remove_dir_all(&root);
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_bench_100mb_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host, sink).expect("engine");
        let uri = uri_from_local_path(&generated).expect("100mb uri");
        let resp = engine.doc_open(uri.as_str()).expect("open 100mb");
        assert!(
            resp.open_ms < 200,
            "100MB doc_open took {}ms (budget < 200ms)",
            resp.open_ms
        );
        let first_vp = engine
            .text_read_viewport(resp.doc_id, 0, 10, 0, 120)
            .expect("read first screen");
        assert_eq!(first_vp.lines.len(), 10);
        assert!(first_vp.lines[0].text.contains("omniview::bench"));

        // Wait for background sparse line indexing completion
        for _ in 0..80 {
            if engine
                .text_get_info(resp.doc_id)
                .expect("info")
                .indexing_complete
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let info = engine.text_get_info(resp.doc_id).expect("final info");
        assert!(info.indexing_complete);
        assert!(
            info.total_lines > 500_000,
            "total_lines={}",
            info.total_lines
        );

        let mid_vp = engine
            .text_read_viewport(resp.doc_id, 500_000, 5, 0, 120)
            .expect("read line 500k");
        assert_eq!(mid_vp.lines.len(), 5);
        assert!(mid_vp.lines[0].text.contains("omniview::bench"));

        engine.doc_close(resp.doc_id).expect("close");
        drop(engine);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_python_generated_multi_encoding_and_long_json_samples() {
        let gen_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .join("tests")
            .join(".generated");
        if !gen_dir.exists() {
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_qa_suite_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host, sink).expect("engine");

        let cases = [
            ("gb18030_zh.txt", "GB18030", "简体中文"),
            ("shift_jis_ja.txt", "Shift_JIS", "日本語"),
            ("euc_kr_ko.txt", "EUC-KR", "한국어"),
            ("utf16le_mixed.txt", "UTF-16LE", "UTF-16LE"),
            ("table_1k.csv", "UTF-8", "locale"),
        ];

        for (fname, expected_enc, expected_substr) in cases {
            let file_path = gen_dir.join(fname);
            if !file_path.exists() {
                continue;
            }
            let uri = uri_from_local_path(&file_path).expect("uri");
            let doc = engine.doc_open(uri.as_str()).expect("open");
            let info = engine.text_get_info(doc.doc_id).expect("info");
            assert_eq!(info.encoding, expected_enc, "file: {fname}");
            let vp = engine
                .text_read_viewport(doc.doc_id, 0, 5, 0, 200)
                .expect("viewport");
            assert!(
                vp.lines[0].text.contains(expected_substr),
                "file {fname} line0={}",
                vp.lines[0].text
            );
            engine.doc_close(doc.doc_id).expect("close");
        }

        let json_10mb = gen_dir.join("minified_10mb.json");
        if json_10mb.exists() {
            let uri = uri_from_local_path(&json_10mb).expect("json uri");
            let doc = engine.doc_open(uri.as_str()).expect("open 10mb json");
            let vp = engine
                .text_read_viewport(doc.doc_id, 0, 5, 0, 120)
                .expect("read json viewport");
            assert_eq!(vp.lines.len(), 1);
            assert!(vp.lines[0].truncated);
            assert_eq!(vp.lines[0].text.chars().count(), 120);
            engine.doc_close(doc.doc_id).expect("close");
        }

        drop(engine);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn opens_python_generated_images_exif_svg_tiff_tiles_and_siblings() {
        let img_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .join("tests")
            .join(".generated")
            .join("images");
        if !img_dir.exists() {
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_img_suite_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host, sink).expect("engine");

        // 1. Standard PNG + sibling listing (corrupted.png and generated fixtures share folder)
        let png_uri = uri_from_local_path(&img_dir.join("sample.png")).expect("png uri");
        let png_doc = engine.doc_open(png_uri.as_str()).expect("open sample.png");
        assert_eq!(png_doc.viewer_kind, "image");
        let png_info = engine.image_get_info(png_doc.doc_id).expect("png info");
        assert_eq!((png_info.width, png_info.height), (256, 256));
        let siblings = engine
            .image_list_siblings(png_doc.doc_id)
            .expect("list siblings");
        assert!(siblings.len() >= 9);
        engine.doc_close(png_doc.doc_id).expect("close png");

        // 2. JPEG with EXIF Orientation=6 (16x8 raw becomes 8x16 display) + camera tags
        let jpg_uri = uri_from_local_path(&img_dir.join("sample_exif_rot6.jpg")).expect("jpg uri");
        let jpg_doc = engine.doc_open(jpg_uri.as_str()).expect("open exif jpg");
        let jpg_info = engine.image_get_info(jpg_doc.doc_id).expect("jpg info");
        assert_eq!(jpg_info.exif.orientation, 6);
        assert_eq!((jpg_info.width, jpg_info.height), (8, 16));
        assert_eq!(jpg_info.exif.camera_make.as_deref(), Some("OmniCam"));
        engine.doc_close(jpg_doc.doc_id).expect("close jpg");

        // 3. Animated GIF
        let gif_uri = uri_from_local_path(&img_dir.join("sample_anim.gif")).expect("gif uri");
        let gif_doc = engine.doc_open(gif_uri.as_str()).expect("open gif");
        let gif_info = engine.image_get_info(gif_doc.doc_id).expect("gif info");
        assert!(gif_info.is_animated);
        engine.doc_close(gif_doc.doc_id).expect("close gif");

        // 4. WebP, BMP, ICO, TIFF
        for name in ["sample.webp", "sample.bmp", "sample.ico", "sample.tiff"] {
            let u = uri_from_local_path(&img_dir.join(name)).expect("uri");
            let d = engine.doc_open(u.as_str()).expect(name);
            let (raw, mime) = engine
                .image_read_asset(d.doc_id, ImageAssetKind::Raw)
                .expect("asset");
            assert!(!raw.is_empty(), "{name} empty");
            if name == "sample.tiff" {
                assert_eq!(mime, "image/png");
            }
            engine.doc_close(d.doc_id).expect("close");
        }

        // 5. Malicious SVG sanitization
        let svg_uri = uri_from_local_path(&img_dir.join("malicious.svg")).expect("svg uri");
        let svg_doc = engine
            .doc_open(svg_uri.as_str())
            .expect("open malicious.svg");
        let (clean_svg, svg_mime) = engine
            .image_read_asset(svg_doc.doc_id, ImageAssetKind::Raw)
            .expect("svg raw");
        assert_eq!(svg_mime, "image/svg+xml");
        let svg_str = String::from_utf8(clean_svg)
            .expect("utf8")
            .to_ascii_lowercase();
        assert!(!svg_str.contains("<script"));
        assert!(!svg_str.contains("foreignobject"));
        assert!(!svg_str.contains("onload"));
        assert!(!svg_str.contains("javascript:"));
        engine.doc_close(svg_doc.doc_id).expect("close svg");

        // 6. Corrupted PNG error mapping (and ensure failed opens do not pollute Recent Files)
        let bad_uri = uri_from_local_path(&img_dir.join("corrupted.png")).expect("bad uri");
        let err = engine
            .doc_open(bad_uri.as_str())
            .expect_err("corrupted png must fail");
        assert_eq!(err.code, omniview_core::ErrorCode::CorruptedDocument);
        let recent = engine.doc_list_recent(20).expect("list recent");
        assert!(
            !recent.iter().any(|r| r.display_name == "corrupted.png"),
            "corrupted file must not enter Recent Files"
        );

        // 7. Huge 8000x8000 PNG tile pyramid
        let huge_path = img_dir.join("huge_8000x8000.png");
        if huge_path.exists() {
            let huge_uri = uri_from_local_path(&huge_path).expect("huge uri");
            let huge_doc = engine.doc_open(huge_uri.as_str()).expect("open 8000x8000");
            assert!(huge_doc.open_ms < 200, "open_ms={}", huge_doc.open_ms);
            let huge_info = engine.image_get_info(huge_doc.doc_id).expect("huge info");
            assert!(huge_info.is_tiled);
            assert_eq!((huge_info.width, huge_info.height), (8000, 8000));
            let (preview, _) = engine
                .image_read_asset(huge_doc.doc_id, ImageAssetKind::Preview)
                .expect("preview");
            assert!(preview.starts_with(b"\x89PNG\r\n\x1a\n"));
            let (tile, _) = engine
                .image_read_asset(huge_doc.doc_id, ImageAssetKind::Tile { z: 0, x: 0, y: 0 })
                .expect("tile 0,0");
            assert!(tile.starts_with(b"\x89PNG\r\n\x1a\n"));
            engine.doc_close(huge_doc.doc_id).expect("close huge");
        }

        drop(engine);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn opens_python_generated_epubs_sanitizes_xss_preserves_ruby_and_restores_cfi() {
        let epub_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .join("tests")
            .join(".generated")
            .join("epubs");
        if !epub_dir.exists() {
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_epub_suite_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine");

        // 1. Standard multi-chapter EPUB + TOC + embedded PNG + CFI persistence across restart
        let std_uri =
            uri_from_local_path(&epub_dir.join("standard_multichapter.epub")).expect("std uri");
        let std_doc = engine.doc_open(std_uri.as_str()).expect("open std epub");
        assert_eq!(std_doc.viewer_kind, "epub");
        assert!(std_doc.capabilities.outline);
        let book = engine
            .epub_get_book_info(std_doc.doc_id)
            .expect("book info");
        assert_eq!(book.title, "OmniView Engineering Handbook");
        assert_eq!(book.spine_count, 4);
        assert!(book.toc.len() >= 4);

        let ch1 = engine
            .epub_read_chapter(std_doc.doc_id, 0)
            .expect("read ch1");
        assert!(ch1
            .html
            .contains("omniview-epub://res/OEBPS/images/cover.png"));
        assert!(ch1
            .html
            .contains("#ov-epub-link:OEBPS/text/ch2.xhtml#sec-latency"));
        let (cover_png, mime) = engine
            .epub_read_resource(std_doc.doc_id, "OEBPS/images/cover.png")
            .expect("cover png");
        assert_eq!(mime, "image/png");
        assert!(cover_png.starts_with(b"\x89PNG\r\n\x1a\n"));

        let cfi = AnchorCoordinate::EpubCfi {
            spine_index: 2,
            cfi: "epubcfi(/6/6!/4/2)".to_string(),
        };
        engine
            .doc_save_reading_state(std_doc.doc_id, Some(cfi.clone()), 1.0, None)
            .expect("save cfi");
        let loc = engine
            .epub_resolve_cfi(std_doc.doc_id, "epubcfi(/6/6!/4/2)")
            .expect("resolve cfi");
        assert_eq!((loc.spine_index, loc.block_index), (2, 2));
        engine.doc_close(std_doc.doc_id).expect("close std");

        // 2. Malicious XSS & zip-slip EPUB
        let xss_uri = uri_from_local_path(&epub_dir.join("malicious_xss.epub")).expect("xss uri");
        let xss_doc = engine.doc_open(xss_uri.as_str()).expect("open xss epub");
        let xss_ch = engine
            .epub_read_chapter(xss_doc.doc_id, 0)
            .expect("read xss ch1");
        let lower = xss_ch.html.to_ascii_lowercase();
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("onerror"));
        assert!(!lower.contains("<iframe"));
        assert!(!lower.contains("javascript:"));
        assert!(!lower.contains("tracker.example"));
        assert!(!lower.contains("etc/passwd"));
        assert!(xss_ch
            .html
            .contains("Normal sanitized paragraph content must still appear cleanly."));
        assert!(engine
            .epub_read_resource(xss_doc.doc_id, "../../etc/passwd")
            .is_err());
        engine.doc_close(xss_doc.doc_id).expect("close xss");

        // 3. Vertical RTL CJK Ruby EPUB
        let vert_uri =
            uri_from_local_path(&epub_dir.join("vertical_ruby_cjk.epub")).expect("vert uri");
        let vert_doc = engine.doc_open(vert_uri.as_str()).expect("open vert epub");
        let vert_info = engine
            .epub_get_book_info(vert_doc.doc_id)
            .expect("vert info");
        assert_eq!(vert_info.page_progression, "rtl");
        let vert_ch = engine
            .epub_read_chapter(vert_doc.doc_id, 0)
            .expect("read vert ch1");
        assert!(vert_ch.html.contains("<ruby>"));
        assert!(vert_ch.html.contains("<rt>"));
        engine.doc_close(vert_doc.doc_id).expect("close vert");

        // 4. Corrupted EPUB error & Recent Files isolation
        let bad_uri = uri_from_local_path(&epub_dir.join("corrupted.epub")).expect("bad uri");
        let err = engine
            .doc_open(bad_uri.as_str())
            .expect_err("corrupted epub must fail");
        assert_eq!(err.code, omniview_core::ErrorCode::CorruptedDocument);
        let recent = engine.doc_list_recent(20).expect("recent");
        assert!(!recent.iter().any(|r| r.display_name == "corrupted.epub"));

        // 5. Reopen standard EPUB on fresh engine instance -> CFI anchor restored
        drop(engine);
        let engine2 = OmniViewEngine::new(host, sink).expect("reinit");
        let reopened = engine2.doc_open(std_uri.as_str()).expect("reopen std");
        assert_eq!(reopened.last_anchor, Some(cfi));
        engine2.doc_close(reopened.doc_id).expect("close reopened");

        drop(engine2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validates_pdf_plugin_lifecycle_rejects_corrupted_pdfs_and_persists_anchor() {
        let pdf_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .join("tests")
            .join(".generated")
            .join("pdfs");
        if !pdf_dir.exists() {
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_pdf_suite_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine");

        assert!(!engine.plugin_status(PDFIUM_PLUGIN_ID).installed);

        // Corrupted PDFs fail cleanly before entering Recent Files
        for bad_name in ["corrupted_header.pdf", "corrupted_xref.pdf"] {
            let bad_uri = uri_from_local_path(&pdf_dir.join(bad_name)).expect("bad pdf uri");
            let err = engine
                .doc_open(bad_uri.as_str())
                .expect_err("corrupted pdf must fail");
            assert_eq!(err.code, omniview_core::ErrorCode::CorruptedDocument);
        }
        let recent = engine.doc_list_recent(20).expect("list recent");
        assert!(!recent.iter().any(|r| r.display_name.contains("corrupted")));

        // Valid 5p & 500p PDFs open safely in PendingPlugin mode without crashing when PDFium is absent
        let std_uri = uri_from_local_path(&pdf_dir.join("standard_5p.pdf")).expect("5p uri");
        let doc_5p = engine.doc_open(std_uri.as_str()).expect("open 5p pdf");
        assert_eq!(doc_5p.viewer_kind, "pdf");
        assert!(doc_5p.capabilities.outline);
        assert!(doc_5p.capabilities.search);
        let info_5p = engine.pdf_get_info(doc_5p.doc_id).expect("5p info");
        assert!(!info_5p.plugin_installed);

        let anchor = AnchorCoordinate::PdfPageRect {
            page_index: 3,
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
        };
        engine
            .doc_save_reading_state(doc_5p.doc_id, Some(anchor.clone()), 1.25, None)
            .expect("save pdf anchor");
        engine.doc_close(doc_5p.doc_id).expect("close 5p");

        let large_path = pdf_dir.join("large_500p.pdf");
        if large_path.exists() {
            let lg_uri = uri_from_local_path(&large_path).expect("500p uri");
            let doc_lg = engine.doc_open(lg_uri.as_str()).expect("open 500p pdf");
            assert!(doc_lg.open_ms < 200, "open_ms={}", doc_lg.open_ms);
            engine.doc_close(doc_lg.doc_id).expect("close 500p");
        }

        // Reopen on fresh engine instance verifies PdfPageRect restoration
        drop(engine);
        let engine2 = OmniViewEngine::new(host, sink).expect("reinit");
        let reopened = engine2.doc_open(std_uri.as_str()).expect("reopen 5p");
        assert_eq!(reopened.last_anchor, Some(anchor));
        engine2.doc_close(reopened.doc_id).expect("close reopened");

        drop(engine2);
        let _ = fs::remove_dir_all(&root);
    }

    struct BundledTestHost {
        root: PathBuf,
        bundled_dir: PathBuf,
    }

    impl PlatformHost for BundledTestHost {
        fn platform_kind(&self) -> PlatformKind {
            PlatformKind::Windows
        }
        fn form_factor(&self) -> FormFactor {
            FormFactor::Desktop
        }
        fn plugin_policy(&self) -> PluginPolicy {
            PluginPolicy::DynamicDownload
        }
        fn device_id(&self) -> &str {
            "test-win-bundled-device"
        }
        fn app_data_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("data"))
        }
        fn cache_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("cache"))
        }
        fn plugin_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("plugins"))
        }
        fn log_dir_uri(&self) -> Result<ResourceUri, AppError> {
            uri_from_local_path(&self.root.join("logs"))
        }
        fn system_locale(&self) -> Option<String> {
            Some("en".into())
        }
        fn secure_store_get(&self, _key: &str) -> Result<Option<String>, AppError> {
            Ok(None)
        }
        fn secure_store_set(&self, _key: &str, _value: &str) -> Result<(), AppError> {
            Ok(())
        }
        fn register_platform_vfs_providers(&self) -> Vec<Box<dyn VfsProvider>> {
            Vec::new()
        }
        fn bundled_resource_dir_uri(&self) -> Result<Option<ResourceUri>, AppError> {
            Ok(Some(uri_from_local_path(&self.bundled_dir)?))
        }
    }

    #[test]
    fn renders_real_pdf_pages_extracts_text_and_searches_when_bundled_pdfium_present() {
        let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .to_path_buf();
        let res_dir = workspace_root
            .join("apps")
            .join("desktop")
            .join("src-tauri")
            .join("resources");
        let pdf_dir = workspace_root.join("tests").join(".generated").join("pdfs");
        if !res_dir
            .join(PluginManager::pdfium_entry_filename())
            .is_file()
            || !pdf_dir.join("standard_5p.pdf").is_file()
        {
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_real_pdfium_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(BundledTestHost {
            root: root.clone(),
            bundled_dir: res_dir,
        });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host, sink.clone()).expect("engine");

        let status = engine.plugin_status(PDFIUM_PLUGIN_ID);
        assert!(status.installed, "bundled pdfium must be discovered");
        assert!(status.entry_ready);

        let std_uri = uri_from_local_path(&pdf_dir.join("standard_5p.pdf")).expect("5p uri");
        let doc_5p = engine.doc_open(std_uri.as_str()).expect("open standard_5p");
        let info_5p = engine.pdf_get_info(doc_5p.doc_id).expect("pdf info");
        assert!(info_5p.plugin_installed);
        assert_eq!(info_5p.page_count, 5);
        assert_eq!(info_5p.outline.len(), 5);

        let (png, mime) = engine
            .pdf_render_page(doc_5p.doc_id, 0, 1.0, 0)
            .expect("render page 0");
        assert_eq!(mime, "image/png");
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(png.len() > 1000);

        let spans = engine
            .pdf_get_page_text(doc_5p.doc_id, 0)
            .expect("extract page 0 text");
        let joined: String = spans.iter().map(|s| s.text.as_str()).collect();
        assert!(
            joined.contains("OmniViewSearchToken"),
            "unexpected page text: {joined}"
        );

        engine
            .pdf_search(doc_5p.doc_id, "OmniViewSearchToken".into(), false, 9901)
            .expect("start pdf search");
        let mut hit_count = 0usize;
        for _ in 0..60 {
            let guard = sink.events.lock().unwrap_or_else(|p| p.into_inner());
            hit_count = guard
                .iter()
                .filter_map(|e| match e {
                    EngineEvent::SearchHitBatch {
                        request_id: 9901,
                        anchors,
                        ..
                    } => Some(anchors.len()),
                    _ => None,
                })
                .sum();
            drop(guard);
            if hit_count >= 5 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            hit_count >= 5,
            "expected hits across 5 pages, got {hit_count}"
        );
        // Verify PDF-P0: 90-degree rotation swaps PNG dimensions (portrait 612x792 -> landscape)
        let (rot_png, _) = engine
            .pdf_render_page_with_options(
                doc_5p.doc_id,
                PdfRenderRequest {
                    page_index: 0,
                    scale: 1.0,
                    rotation_deg: 90,
                    crop: None,
                    priority: RenderPriority::High,
                },
                0,
            )
            .expect("render rotated page 0");
        assert!(rot_png.starts_with(b"\x89PNG\r\n\x1a\n"));
        let rot_w = u32::from_be_bytes([rot_png[16], rot_png[17], rot_png[18], rot_png[19]]);
        let rot_h = u32::from_be_bytes([rot_png[20], rot_png[21], rot_png[22], rot_png[23]]);
        assert!(
            rot_w > rot_h,
            "90-deg rotated portrait page must have width > height, got {rot_w}x{rot_h}"
        );

        // Verify PDF-P0 Scheme A: high-zoom cropped viewport tile (5.0x scale, 50%x50% region)
        let (crop_png, _) = engine
            .pdf_render_page_with_options(
                doc_5p.doc_id,
                PdfRenderRequest {
                    page_index: 0,
                    scale: 5.0,
                    rotation_deg: 0,
                    crop: Some(omniview_viewer_pdf::PdfRenderCrop {
                        x: 0.0,
                        y: 0.0,
                        w: 0.5,
                        h: 0.5,
                    }),
                    priority: RenderPriority::High,
                },
                0,
            )
            .expect("render Scheme A cropped tile");
        assert!(crop_png.starts_with(b"\x89PNG\r\n\x1a\n"));
        let crop_w = u32::from_be_bytes([crop_png[16], crop_png[17], crop_png[18], crop_png[19]]);
        let crop_h = u32::from_be_bytes([crop_png[20], crop_png[21], crop_png[22], crop_png[23]]);
        assert!(
            (1500..=1560).contains(&crop_w) && (1950..=2010).contains(&crop_h),
            "expected ~1530x1980 cropped tile at 5x, got {crop_w}x{crop_h}"
        );

        // Verify PDF-P1: auto margin trim content box trims blank page margins safely
        let cbox = engine
            .pdf_get_page_content_box(doc_5p.doc_id, 0)
            .expect("compute content box");
        assert!(
            cbox.x > 0.02 && cbox.w < 0.96 && cbox.h < 0.96,
            "expected trimmed margins on synthetic page 0, got {cbox:?}"
        );

        engine.doc_close(doc_5p.doc_id).expect("close 5p");

        // Verify PDF-P0: GoTo Action outline resolution + annotation rendering
        let action_path = pdf_dir.join("action_outline_annot.pdf");
        if action_path.is_file() {
            let act_uri = uri_from_local_path(&action_path).expect("action pdf uri");
            let doc_act = engine.doc_open(act_uri.as_str()).expect("open action pdf");
            let info_act = engine.pdf_get_info(doc_act.doc_id).expect("action info");
            let pages: Vec<Option<u32>> = info_act.outline.iter().map(|o| o.page_index).collect();
            assert_eq!(
                pages,
                vec![Some(0), Some(1), Some(2), Some(3)],
                "GoTo Action outline bookmarks must resolve exact page indices"
            );
            let (annot_png, _) = engine
                .pdf_render_page(doc_act.doc_id, 0, 1.0, 0)
                .expect("render annotated page 0");
            assert!(annot_png.starts_with(b"\x89PNG\r\n\x1a\n"));
            engine.doc_close(doc_act.doc_id).expect("close action pdf");
        }

        // Verify PDF-P0: password-protected PDF lock -> wrong password -> unlock -> render
        let enc_path = pdf_dir.join("encrypted_rc4.pdf");
        if enc_path.is_file() {
            let enc_uri = uri_from_local_path(&enc_path).expect("enc pdf uri");
            let doc_enc = engine
                .doc_open(enc_uri.as_str())
                .expect("open encrypted pdf");
            let locked_info = engine.pdf_get_info(doc_enc.doc_id).expect("locked info");
            assert!(locked_info.plugin_installed);
            assert!(
                locked_info.password_required,
                "encrypted PDF must request password"
            );
            assert_eq!(locked_info.page_count, 0);

            let wrong_err = engine
                .pdf_unlock(doc_enc.doc_id, "wrong-pass")
                .expect_err("wrong password must fail");
            assert_eq!(wrong_err.code, omniview_core::ErrorCode::PermissionDenied);

            let unlocked = engine
                .pdf_unlock(doc_enc.doc_id, "omniview123")
                .expect("unlock with valid user password");
            assert!(!unlocked.password_required);
            assert_eq!(unlocked.page_count, 1);

            let spans = engine
                .pdf_get_page_text(doc_enc.doc_id, 0)
                .expect("extract unlocked text");
            let text: String = spans.iter().map(|s| s.text.as_str()).collect();
            assert!(
                text.contains("Unlocked OmniView Encrypted PDF"),
                "unexpected unlocked text: {text}"
            );
            engine
                .doc_close(doc_enc.doc_id)
                .expect("close encrypted pdf");
        }

        // Verify PDF-P2: page labels, document metadata, internal/external links, rich search
        let acad_path = pdf_dir.join("academic_links_labels.pdf");
        if acad_path.is_file() {
            let acad_uri = uri_from_local_path(&acad_path).expect("acad uri");
            let doc_acad = engine
                .doc_open(acad_uri.as_str())
                .expect("open academic pdf");
            let info_acad = engine.pdf_get_info(doc_acad.doc_id).expect("academic info");
            let labels: Vec<Option<String>> =
                info_acad.pages.iter().map(|p| p.label.clone()).collect();
            assert_eq!(
                labels,
                vec![
                    Some("i".into()),
                    Some("ii".into()),
                    Some("1".into()),
                    Some("2".into())
                ]
            );
            assert_eq!(info_acad.metadata.author.as_deref(), Some("OmniView QA"));
            assert_eq!(info_acad.metadata.pdf_version.as_deref(), Some("1.4"));
            assert_eq!(info_acad.outline.len(), 2);
            assert_eq!(info_acad.outline[0].level, 1);
            assert_eq!(info_acad.outline[1].level, 2);

            let links = engine
                .pdf_get_page_links(doc_acad.doc_id, 0)
                .expect("extract page 0 links");
            assert!(
                links.iter().any(|l| matches!(
                    l.target,
                    omniview_viewer_pdf::PdfLinkTarget::InternalPage { page_index: 3, .. }
                )),
                "expected internal link to page 3, got {links:?}"
            );
            assert!(
                links.iter().any(|l| matches!(
                    &l.target,
                    omniview_viewer_pdf::PdfLinkTarget::ExternalUri { uri } if uri == "https://example.com/omniview"
                )),
                "expected external URI link, got {links:?}"
            );

            let rich_all = engine
                .pdf_search_detailed(doc_acad.doc_id, "TokenAlpha".into(), false, false, 9910)
                .expect("search insensitive");
            assert_eq!(rich_all.total_matches, 5);
            assert!(!rich_all.matches[0].snippet_match.is_empty());

            let rich_exact = engine
                .pdf_search_detailed(doc_acad.doc_id, "TokenAlpha".into(), true, true, 9911)
                .expect("search case+whole");
            assert_eq!(
                rich_exact.total_matches, 3,
                "case+whole-word should skip tokenalpha and TokenAlphaWhole"
            );

            engine
                .doc_close(doc_acad.doc_id)
                .expect("close academic pdf");
        }

        let large_path = pdf_dir.join("large_500p.pdf");
        if large_path.is_file() {
            let lg_uri = uri_from_local_path(&large_path).expect("500p uri");
            let doc_lg = engine.doc_open(lg_uri.as_str()).expect("open 500p");
            assert!(doc_lg.open_ms < 200, "open_ms={}", doc_lg.open_ms);
            let info_lg = engine.pdf_get_info(doc_lg.doc_id).expect("500p info");
            assert_eq!(info_lg.page_count, 500);
            let (last_png, last_mime) = engine
                .pdf_render_page(doc_lg.doc_id, 499, 0.5, 0)
                .expect("render page 499");
            assert_eq!(last_mime, "image/png");
            assert!(last_png.starts_with(b"\x89PNG\r\n\x1a\n"));
            engine.doc_close(doc_lg.doc_id).expect("close 500p");
        }

        drop(engine);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn opens_python_generated_office_files_rejects_corrupted_and_persists_anchors() {
        let office_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root")
            .join("tests")
            .join(".generated")
            .join("offices");
        if !office_dir.exists() {
            return;
        }

        let root = std::env::temp_dir().join(format!("omniview_office_suite_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine");

        // 1. Corrupted Office files fail cleanly and never enter Recent Files
        for bad in ["corrupted.xlsx", "corrupted.docx"] {
            let bad_uri = uri_from_local_path(&office_dir.join(bad)).expect("bad uri");
            let err = engine
                .doc_open(bad_uri.as_str())
                .expect_err("corrupted office must fail");
            assert_eq!(err.code, omniview_core::ErrorCode::CorruptedDocument);
        }
        let recent = engine.doc_list_recent(20).expect("list recent");
        assert!(!recent.iter().any(|r| r.display_name.contains("corrupted")));

        // 2. Workbook & SpreadsheetCell anchor persistence
        let xlsx_uri =
            uri_from_local_path(&office_dir.join("workbook_sample.xlsx")).expect("xlsx uri");
        let xlsx_doc = engine.doc_open(xlsx_uri.as_str()).expect("open xlsx");
        assert_eq!(xlsx_doc.viewer_kind, "office");
        let x_info = engine.office_get_info(xlsx_doc.doc_id).expect("xlsx info");
        assert_eq!(x_info.sheets.len(), 2);
        let r0 = engine
            .office_sheet_range(xlsx_doc.doc_id, 0, 0, 10, 0, 10)
            .expect("sheet range");
        assert_eq!(r0.rows[1][1], "财务概览");
        let cell_anchor = AnchorCoordinate::SpreadsheetCell {
            sheet: "Metrics".into(),
            row: 2,
            col: 1,
        };
        engine
            .doc_save_reading_state(xlsx_doc.doc_id, Some(cell_anchor.clone()), 1.0, None)
            .expect("save cell anchor");
        engine.doc_close(xlsx_doc.doc_id).expect("close xlsx");

        // 3. Large 100k XLSX windowed range
        let large_xlsx = office_dir.join("large_100k.xlsx");
        if large_xlsx.is_file() {
            let lg_uri = uri_from_local_path(&large_xlsx).expect("100k uri");
            let lg_doc = engine.doc_open(lg_uri.as_str()).expect("open 100k xlsx");
            let tail = engine
                .office_sheet_range(lg_doc.doc_id, 0, 99_990, 10, 0, 6)
                .expect("read tail window");
            assert_eq!(tail.total_rows, 100_000);
            assert_eq!(tail.rows.len(), 10);
            assert_eq!(tail.rows[9][1], "ITEM-100000");
            engine.doc_close(lg_doc.doc_id).expect("close 100k xlsx");
        }

        // 4. DOCX sanitized HTML + zero-copy media
        let docx_uri =
            uri_from_local_path(&office_dir.join("document_sample.docx")).expect("docx uri");
        let docx_doc = engine.doc_open(docx_uri.as_str()).expect("open docx");
        let d_info = engine.office_get_info(docx_doc.doc_id).expect("docx info");
        let html = d_info.docx_html.as_deref().unwrap_or("");
        assert!(!html.contains("<script>"));
        assert!(!html.contains("javascript:"));
        let (png, mime) = engine
            .office_read_media(docx_doc.doc_id, "img_rIdImg1")
            .expect("docx media");
        assert_eq!(mime, "image/png");
        assert!(png.starts_with(b"\x89PNG"));
        engine.doc_close(docx_doc.doc_id).expect("close docx");

        // 5. PPTX slides & OfficeParagraph anchor
        let pptx_uri =
            uri_from_local_path(&office_dir.join("slides_sample.pptx")).expect("pptx uri");
        let pptx_doc = engine.doc_open(pptx_uri.as_str()).expect("open pptx");
        let p_info = engine.office_get_info(pptx_doc.doc_id).expect("pptx info");
        assert_eq!(p_info.slide_count, 2);
        let slide1 = engine
            .office_get_slide(pptx_doc.doc_id, 1)
            .expect("slide 1");
        assert!(slide1.html.contains("Slide 2"));
        engine.doc_close(pptx_doc.doc_id).expect("close pptx");

        // 6. Legacy .doc boundary notice
        let doc_uri = uri_from_local_path(&office_dir.join("legacy_sample.doc")).expect("doc uri");
        let legacy_doc = engine.doc_open(doc_uri.as_str()).expect("open legacy doc");
        let l_info = engine
            .office_get_info(legacy_doc.doc_id)
            .expect("legacy info");
        assert_eq!(
            l_info.kind,
            omniview_viewer_office::OfficeKind::LegacyUnsupported
        );
        engine.doc_close(legacy_doc.doc_id).expect("close legacy");

        // 7. Reopen workbook on fresh engine -> SpreadsheetCell restored
        drop(engine);
        let engine2 = OmniViewEngine::new(host, sink).expect("reinit");
        let reopened = engine2.doc_open(xlsx_uri.as_str()).expect("reopen xlsx");
        assert_eq!(reopened.last_anchor, Some(cell_anchor));
        engine2.doc_close(reopened.doc_id).expect("close reopened");

        drop(engine2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn persists_preferences_controls_ad_consent_and_rejects_invalid_entitlement_token() {
        let root = std::env::temp_dir().join(format!("omniview_prefs_ent_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine");

        assert_eq!(
            engine.entitlement_status().tier,
            omniview_core::EntitlementTier::Free
        );
        assert!(engine.ad_slot_config().enabled);

        engine
            .prefs_set("theme", serde_json::json!("dark"))
            .expect("set theme");
        engine
            .prefs_set("ad_privacy_consent", serde_json::json!(false))
            .expect("set consent false");
        assert!(!engine.ad_slot_config().enabled);

        let err = engine
            .entitlement_apply_token("{\"sub\":\"x\",\"tier\":\"pro\",\"issued_at\":1,\"expires_at\":2,\"grace_until\":3,\"signature\":\"00\"}")
            .expect_err("forged token must fail");
        assert_eq!(err.code, omniview_core::ErrorCode::EntitlementRequired);

        drop(engine);
        let engine2 = OmniViewEngine::new(host, sink).expect("reinit");
        assert_eq!(
            engine2.prefs_get("theme").expect("get theme"),
            Some(serde_json::json!("dark"))
        );
        assert!(!engine2.ad_slot_config().enabled);

        drop(engine2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn persists_bookmarks_across_restart_rename_and_truncation() {
        let root = std::env::temp_dir().join(format!("omniview_bm_engine_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let log_path = root.join("incident.log");
        let log_body = "\
2026-12-05T01:00:00Z INFO Boot complete
2026-12-05T01:00:05Z WARN High latency detected
2026-12-05T01:00:10Z ERROR Connection refused to upstream
2026-12-05T01:00:15Z INFO Recovered
";
        fs::write(&log_path, log_body.as_bytes()).expect("write log");

        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });

        let uri1 = uri_from_local_path(&log_path).expect("uri1");
        let line1_off = "2026-12-05T01:00:00Z INFO Boot complete\n".len() as u64;
        let line2_off =
            line1_off + "2026-12-05T01:00:05Z WARN High latency detected\n".len() as u64;

        let bm1_id: String;
        let bm2_id: String;
        {
            let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine 1");
            let open1 = engine.doc_open(uri1.as_str()).expect("open 1");
            assert!(engine
                .doc_list_bookmarks(open1.doc_id)
                .expect("empty initial")
                .is_empty());

            let bm1 = engine
                .doc_upsert_bookmark(
                    open1.doc_id,
                    None,
                    "".to_string(),
                    AnchorCoordinate::TextByteRange {
                        start_byte: line1_off,
                        end_byte: line1_off,
                        line_hint: Some(1),
                    },
                )
                .expect("upsert bm1");
            let bm1_edited = engine
                .doc_upsert_bookmark(
                    open1.doc_id,
                    Some(bm1.id.clone()),
                    "Latency spike start".to_string(),
                    AnchorCoordinate::TextByteRange {
                        start_byte: line1_off,
                        end_byte: line1_off,
                        line_hint: Some(1),
                    },
                )
                .expect("edit bm1 note");
            assert_eq!(bm1_edited.id, bm1.id);
            bm1_id = bm1_edited.id;

            let bm2 = engine
                .doc_upsert_bookmark(
                    open1.doc_id,
                    None,
                    "Upstream down".to_string(),
                    AnchorCoordinate::TextByteRange {
                        start_byte: line2_off,
                        end_byte: line2_off,
                        line_hint: Some(2),
                    },
                )
                .expect("upsert bm2");
            bm2_id = bm2.id;

            engine.doc_close(open1.doc_id).expect("close 1");
        }

        // 1. Simulated app restart: reopen same URI and confirm both bookmarks & previews restore
        {
            let engine2 = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine 2");
            let open2 = engine2.doc_open(uri1.as_str()).expect("reopen");
            let restored = engine2
                .doc_list_bookmarks(open2.doc_id)
                .expect("restored list");
            assert_eq!(restored.len(), 2);
            assert_eq!(restored[0].id, bm1_id);
            assert_eq!(restored[0].title, "Latency spike start");
            assert!(!restored[0].stale);
            assert!(restored[0]
                .preview
                .as_deref()
                .unwrap_or("")
                .contains("WARN High latency detected"));

            assert_eq!(restored[1].id, bm2_id);
            assert_eq!(restored[1].title, "Upstream down");
            assert!(restored[1]
                .preview
                .as_deref()
                .unwrap_or("")
                .contains("ERROR Connection refused"));

            // Delete first bookmark and confirm soft-delete persists
            assert!(engine2
                .doc_delete_bookmark(open2.doc_id, bm1_id.clone())
                .expect("delete bm1"));
            engine2.doc_close(open2.doc_id).expect("close 2");
        }

        // 2. Rename/move same file to a new path -> fingerprint matches and preserves bookmark
        let moved_path = root.join("incident-renamed.log");
        fs::rename(&log_path, &moved_path).expect("rename moved");
        let moved_uri = uri_from_local_path(&moved_path).expect("moved uri");
        {
            let engine3 = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine 3");
            let open_moved = engine3.doc_open(moved_uri.as_str()).expect("open moved");
            let moved_bms = engine3
                .doc_list_bookmarks(open_moved.doc_id)
                .expect("moved bms");
            assert_eq!(moved_bms.len(), 1);
            assert_eq!(moved_bms[0].id, bm2_id);
            assert_eq!(moved_bms[0].title, "Upstream down");
            assert!(!moved_bms[0].stale);
            engine3.doc_close(open_moved.doc_id).expect("close moved");
        }

        // 3. Truncate active file externally -> reopened bookmark marks stale without failing
        fs::write(&moved_path, b"short\n").expect("truncate log");
        {
            let engine4 = OmniViewEngine::new(host, sink).expect("engine 4");
            let open_trunc = engine4
                .doc_open(moved_uri.as_str())
                .expect("open truncated");
            let trunc_bms = engine4
                .doc_list_bookmarks(open_trunc.doc_id)
                .expect("trunc bms");
            assert_eq!(trunc_bms.len(), 1);
            assert!(trunc_bms[0].stale);
            assert!(trunc_bms[0].preview.is_none());
            assert_eq!(trunc_bms[0].title, "Upstream down");

            let cleared = engine4
                .doc_clear_bookmarks(open_trunc.doc_id)
                .expect("clear all");
            assert_eq!(cleared, 1);
            assert!(engine4
                .doc_list_bookmarks(open_trunc.doc_id)
                .expect("after clear")
                .is_empty());
            engine4.doc_close(open_trunc.doc_id).expect("close trunc");
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn persists_full_view_state_across_restart_and_late_close_save() {
        let root = std::env::temp_dir().join(format!("omniview_full_state_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let log_path = root.join("service.log");
        fs::write(&log_path, b"line0\nline1 ERROR timeout\nline2 INFO ok\n").expect("write log");
        let uri = uri_from_local_path(&log_path).expect("uri");

        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });

        let anchor = AnchorCoordinate::TextByteRange {
            start_byte: 6,
            end_byte: 6,
            line_hint: Some(1),
        };
        let view_v1 = serde_json::json!({
            "startLine": 1,
            "wrap": true,
            "fontSize": 16,
            "searchMode": "filter",
            "selectedLevels": ["ERROR"],
            "highlightRules": [{"id": "r1", "pattern": "timeout", "slot": 1, "enabled": true}],
        });
        let view_v2 = serde_json::json!({
            "startLine": 1,
            "wrap": true,
            "fontSize": 18,
            "encodingOverride": "UTF-8",
            "searchMode": "filter",
            "selectedLevels": ["ERROR", "WARN"],
            "highlightRules": [{"id": "r1", "pattern": "timeout", "slot": 1, "enabled": true}],
            "bookmarksOpen": true,
            "histogramOpen": true
        });

        {
            let engine = OmniViewEngine::new(host.clone(), sink.clone()).expect("engine 1");
            let opened = engine.doc_open(uri.as_str()).expect("open 1");
            assert!(opened.view_state.is_none());

            engine
                .doc_save_reading_state(opened.doc_id, Some(anchor.clone()), 1.14, Some(view_v1))
                .expect("initial save");
            engine.doc_close(opened.doc_id).expect("close doc");

            // Late unmount flush arriving right after doc_close must still succeed
            engine
                .doc_save_reading_state(
                    opened.doc_id,
                    Some(anchor.clone()),
                    1.28,
                    Some(view_v2.clone()),
                )
                .expect("late save after close");
        }

        // Simulated restart: reopen engine and verify anchor, zoom_scale, and full view_state restored
        {
            let engine2 = OmniViewEngine::new(host, sink).expect("engine 2");
            let reopened = engine2.doc_open(uri.as_str()).expect("reopen");
            assert_eq!(reopened.last_anchor, Some(anchor));
            assert!((reopened.zoom_scale - 1.28).abs() < 1e-6);
            assert_eq!(reopened.view_state, Some(view_v2));
            engine2.doc_close(reopened.doc_id).expect("close 2");
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_markdown_local_images_safely_and_blocks_non_image_or_traversal() {
        let root = std::env::temp_dir().join(format!(
            "omniview_engine_md_img_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let docs_dir = root.join("docs");
        let img_dir = docs_dir.join("img");
        fs::create_dir_all(&img_dir).expect("create dirs");
        let md_path = docs_dir.join("guide.md");
        let png_path = img_dir.join("arch.png");
        let secret_path = root.join("secret.txt");
        let png_bytes = b"\x89PNG\r\n\x1a\nFAKEPNGDATA";
        fs::write(&md_path, b"# Guide\n![Arch](img/arch.png)\n").expect("write md");
        fs::write(&png_path, png_bytes).expect("write png");
        fs::write(&secret_path, b"secret").expect("write secret");

        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host, sink).expect("engine");
        let uri = uri_from_local_path(&md_path).expect("uri");
        let opened = engine.doc_open(uri.as_str()).expect("open md");

        let html = engine
            .text_render_markdown(opened.doc_id)
            .expect("render md");
        assert!(html.contains("omniview-md-rel://img/arch.png"));

        let (data, mime) = engine
            .text_read_markdown_image(opened.doc_id, "img/arch.png")
            .expect("read relative png");
        assert_eq!(mime, "image/png");
        assert_eq!(data, png_bytes);

        // Reject directory traversal and non-image extensions
        assert!(engine
            .text_read_markdown_image(opened.doc_id, "../secret.txt")
            .is_err());
        assert!(engine
            .text_read_markdown_image(opened.doc_id, "../secret.png")
            .is_err());
        assert!(engine
            .text_read_markdown_image(opened.doc_id, "guide.md")
            .is_err());

        engine.doc_close(opened.doc_id).expect("close md");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn honors_request_cancel_arriving_before_task_registration() {
        let root = std::env::temp_dir().join(format!("omniview_cancel_race_{}", Uuid::new_v4()));
        fs::create_dir_all(&root).expect("create root");
        let host = Arc::new(TestHost { root: root.clone() });
        let sink = Arc::new(CaptureSink {
            events: Mutex::new(Vec::new()),
        });
        let engine = OmniViewEngine::new(host, sink).expect("engine");

        // Cancel arrives BEFORE the protocol handler registers request_id 777
        engine.request_cancel(777);
        let token = engine.register_cancellable_task(777);
        assert!(
            token.is_cancelled(),
            "late-arriving registration must observe pre-cancellation"
        );

        // Normal in-flight cancellation still works
        let active = engine.register_cancellable_task(778);
        assert!(!active.is_cancelled());
        engine.request_cancel(778);
        assert!(active.is_cancelled());

        let _ = fs::remove_dir_all(&root);
    }
}
