use crate::{GlobalPdfRenderCache, PdfViewerSession};
use omniview_core::{
    AppError, CancelToken, DocumentProvider, DocumentSession, OpenRequest, PluginResolver,
};
use std::sync::{Arc, Mutex};

pub const PDFIUM_PLUGIN_ID: &str = "omniview.viewer.pdfium";

pub(crate) struct PdfPrefetchJob {
    session: Arc<PdfViewerSession>,
    page_indices: Vec<u32>,
    scale: f32,
    rotation_deg: u16,
    cancel: CancelToken,
}

#[derive(Default)]
pub(crate) struct PdfPrefetchSlot {
    pending: Option<PdfPrefetchJob>,
    worker_running: bool,
}

impl PdfPrefetchSlot {
    pub(crate) fn schedule(
        slot_arc: &Arc<Mutex<Self>>,
        session: Arc<PdfViewerSession>,
        page_indices: Vec<u32>,
        scale: f32,
        rotation_deg: u16,
    ) {
        if page_indices.is_empty() {
            return;
        }
        let cancel = session.reset_prefetch_token();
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
            let worker_slot = Arc::clone(slot_arc);
            std::thread::spawn(move || loop {
                let job = {
                    let mut slot = worker_slot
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
}

pub struct PdfViewerProvider {
    plugin_resolver: Option<Arc<dyn PluginResolver>>,
    render_cache: Arc<GlobalPdfRenderCache>,
    prefetch_slot: Arc<Mutex<PdfPrefetchSlot>>,
}

impl PdfViewerProvider {
    pub fn new(plugin_resolver: Option<Arc<dyn PluginResolver>>) -> Self {
        Self {
            plugin_resolver,
            render_cache: GlobalPdfRenderCache::default_shared(),
            prefetch_slot: Arc::new(Mutex::new(PdfPrefetchSlot::default())),
        }
    }
}

impl DocumentProvider for PdfViewerProvider {
    fn id(&self) -> &'static str {
        "omniview.viewer.pdf"
    }

    fn viewer_kind(&self) -> &'static str {
        "pdf"
    }

    fn sniff_magic(&self, header: &[u8], _ext: Option<&str>) -> Option<String> {
        if header.starts_with(b"%PDF-") {
            Some("pdf".into())
        } else {
            None
        }
    }

    fn match_extension(&self, ext: &str) -> Option<String> {
        (ext == "pdf").then(|| "pdf".into())
    }

    fn open(&self, req: &OpenRequest<'_>) -> Result<Arc<dyn DocumentSession>, AppError> {
        let entry_path = self
            .plugin_resolver
            .as_ref()
            .and_then(|r| r.resolve_verified_entry(PDFIUM_PLUGIN_ID).ok());
        let mut session = PdfViewerSession::open_with_shared_cache(
            Arc::clone(&req.handle),
            req.display_name.to_string(),
            entry_path.as_deref(),
            Arc::clone(&self.render_cache),
        )?;
        session.set_runtime_hooks(
            self.plugin_resolver.as_ref().map(Arc::clone),
            Arc::clone(&self.prefetch_slot),
        );
        Ok(Arc::new(session))
    }
}
