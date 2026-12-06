use crate::EpubViewerSession;
use omniview_core::{AppError, DocumentProvider, DocumentSession, OpenRequest};
use std::sync::Arc;

pub struct EpubViewerProvider;

impl DocumentProvider for EpubViewerProvider {
    fn id(&self) -> &'static str {
        "omniview.viewer.epub"
    }

    fn viewer_kind(&self) -> &'static str {
        "epub"
    }

    fn sniff_magic(&self, header: &[u8], ext: Option<&str>) -> Option<String> {
        if header.starts_with(b"PK\x03\x04") && ext == Some("epub") {
            Some("epub".into())
        } else {
            None
        }
    }

    fn match_extension(&self, ext: &str) -> Option<String> {
        (ext == "epub").then(|| "epub".into())
    }

    fn open(&self, req: &OpenRequest<'_>) -> Result<Arc<dyn DocumentSession>, AppError> {
        Ok(Arc::new(EpubViewerSession::open(Arc::clone(&req.handle))?))
    }
}
