use crate::archive::{mime_for_path, normalize_archive_path, EpubArchive};
use crate::opf::{parse_epub_package, EpubPackage, EpubSpineItem, EpubTocItem};
use crate::sanitize::{parse_epub_cfi, sanitize_chapter_html};
use omniview_core::{
    AppError, AssetPayload, AssetProvider, DocumentCapabilities, DocumentMetadata, DocumentSession,
    InvokeContext, OutlineNode, ResourceHandle, TextChunk,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubBookInfo {
    pub title: String,
    pub author: String,
    pub language: String,
    pub page_progression: String,
    pub spine_count: usize,
    pub spine: Vec<EpubSpineItem>,
    pub toc: Vec<EpubTocItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubChapterContent {
    pub spine_index: usize,
    pub title: String,
    pub href: String,
    pub html: String,
    pub prev_index: Option<usize>,
    pub next_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubResolvedLocation {
    pub spine_index: usize,
    pub block_index: usize,
}

pub struct EpubViewerSession {
    archive: EpubArchive,
    package: EpubPackage,
}

impl EpubViewerSession {
    pub fn open(handle: Arc<dyn ResourceHandle>) -> Result<Self, AppError> {
        let archive = EpubArchive::open(handle)?;
        let package = parse_epub_package(&archive)?;
        Ok(Self { archive, package })
    }

    pub fn book_info(&self) -> EpubBookInfo {
        EpubBookInfo {
            title: self.package.title.clone(),
            author: self.package.author.clone(),
            language: self.package.language.clone(),
            page_progression: self.package.page_progression.clone(),
            spine_count: self.package.spine.len(),
            spine: self.package.spine.clone(),
            toc: self.package.toc.clone(),
        }
    }

    pub fn read_chapter(&self, spine_index: usize) -> Result<EpubChapterContent, AppError> {
        let item = self
            .package
            .spine
            .get(spine_index)
            .ok_or_else(|| AppError::invalid_uri(&format!("spine_index={spine_index}")))?;

        let raw_bytes = self.archive.read_entry(&item.href)?;
        let raw_text = String::from_utf8_lossy(&raw_bytes);
        let html = sanitize_chapter_html(&raw_text, &item.href);

        let title = self
            .package
            .toc
            .iter()
            .find(|t| t.spine_index == spine_index)
            .map(|t| t.title.clone())
            .unwrap_or_else(|| item.id.clone());

        let prev_index = spine_index.checked_sub(1);
        let next_index = if spine_index + 1 < self.package.spine.len() {
            Some(spine_index + 1)
        } else {
            None
        };

        Ok(EpubChapterContent {
            spine_index,
            title,
            href: item.href.clone(),
            html,
            prev_index,
            next_index,
        })
    }

    pub fn resolve_cfi(&self, cfi: &str) -> Result<EpubResolvedLocation, AppError> {
        if let Some((spine_idx, block_idx)) = parse_epub_cfi(cfi) {
            if spine_idx < self.package.spine.len() {
                return Ok(EpubResolvedLocation {
                    spine_index: spine_idx,
                    block_index: block_idx,
                });
            }
        }
        Ok(EpubResolvedLocation {
            spine_index: 0,
            block_index: 0,
        })
    }

    pub fn read_resource(&self, internal_path: &str) -> Result<(Vec<u8>, &'static str), AppError> {
        let normalized = normalize_archive_path(internal_path)
            .ok_or_else(|| AppError::invalid_uri(&format!("epub resource: {internal_path}")))?;
        let bytes = self.archive.read_entry(&normalized)?;
        let mime = mime_for_path(&normalized);
        Ok((bytes, mime))
    }
}

impl AssetProvider for EpubViewerSession {
    fn read_asset(
        &self,
        sub_path: &str,
        _query: Option<&str>,
        _ctx: &InvokeContext<'_>,
    ) -> Result<AssetPayload, AppError> {
        let internal_path = sub_path.trim_start_matches('/');
        let (bytes, mime) = self.read_resource(internal_path)?;
        Ok(AssetPayload::from_vec(bytes, mime))
    }
}

#[derive(Deserialize)]
struct ReadChapterArgs {
    spine_index: usize,
}

#[derive(Deserialize)]
struct ResolveCfiArgs {
    cfi: String,
}

impl DocumentSession for EpubViewerSession {
    fn viewer_kind(&self) -> &'static str {
        "epub"
    }

    fn capabilities(&self) -> DocumentCapabilities {
        DocumentCapabilities {
            read: true,
            search: false,
            outline: true,
            text_extract: false,
            edit: false,
            export: false,
        }
    }

    fn metadata(&self) -> Result<DocumentMetadata, AppError> {
        Ok(DocumentMetadata {
            title: self.package.title.clone(),
            mime_or_ext: "epub".to_string(),
            size_bytes: None,
        })
    }

    fn outline(&self) -> Result<Vec<OutlineNode>, AppError> {
        Ok(self
            .package
            .toc
            .iter()
            .map(|item| OutlineNode {
                title: item.title.clone(),
                level: item.level,
            })
            .collect())
    }

    fn extract_text_stream(
        &self,
        _sink: &mut dyn FnMut(TextChunk) -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        Ok(())
    }

    fn invoke(
        self: Arc<Self>,
        action: &str,
        payload: serde_json::Value,
        _ctx: &InvokeContext<'_>,
    ) -> Result<serde_json::Value, AppError> {
        let to_json = |val: Result<serde_json::Value, serde_json::Error>| {
            val.map_err(|e| AppError::internal(format!("serialize epub response: {e}")))
        };
        match action {
            "epub.get_book_info" => to_json(serde_json::to_value(self.book_info())),
            "epub.read_chapter" => {
                let args: ReadChapterArgs = serde_json::from_value(payload)
                    .map_err(|e| AppError::internal(format!("invalid epub.read_chapter: {e}")))?;
                to_json(serde_json::to_value(self.read_chapter(args.spine_index)?))
            }
            "epub.resolve_cfi" => {
                let args: ResolveCfiArgs = serde_json::from_value(payload)
                    .map_err(|e| AppError::internal(format!("invalid epub.resolve_cfi: {e}")))?;
                to_json(serde_json::to_value(self.resolve_cfi(&args.cfi)?))
            }
            _ => Err(AppError::unsupported_action("epub", action)),
        }
    }

    fn as_asset_provider(&self) -> Option<&dyn AssetProvider> {
        Some(self)
    }
}
