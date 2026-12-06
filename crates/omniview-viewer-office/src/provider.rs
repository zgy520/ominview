use crate::OfficeViewerSession;
use omniview_core::{AppError, DocumentProvider, DocumentSession, OpenRequest};
use std::sync::Arc;

pub struct OfficeViewerProvider;

impl DocumentProvider for OfficeViewerProvider {
    fn id(&self) -> &'static str {
        "omniview.viewer.office"
    }

    fn viewer_kind(&self) -> &'static str {
        "office"
    }

    fn sniff_magic(&self, header: &[u8], ext: Option<&str>) -> Option<String> {
        if header.starts_with(b"PK\x03\x04") {
            if let Some(e) = ext {
                if matches!(e, "docx" | "xlsx" | "xlsm" | "xlsb" | "pptx" | "ods") {
                    return Some(e.to_string());
                }
            }
        }
        if header.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
            if let Some(e) = ext {
                if matches!(e, "xls" | "doc" | "ppt") {
                    return Some(e.to_string());
                }
            }
        }
        None
    }

    fn match_extension(&self, ext: &str) -> Option<String> {
        match ext {
            "docx" | "xlsx" | "xlsm" | "xlsb" | "xls" | "ods" | "pptx" | "doc" | "ppt" => {
                Some(ext.to_string())
            }
            _ => None,
        }
    }

    fn open(&self, req: &OpenRequest<'_>) -> Result<Arc<dyn DocumentSession>, AppError> {
        Ok(Arc::new(OfficeViewerSession::open(
            Arc::clone(&req.handle),
            req.mime_or_ext,
        )?))
    }
}
