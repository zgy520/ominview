use crate::archive::{mime_for_path, normalize_archive_path, EpubArchive};
use crate::opf::{parse_epub_package, EpubPackage, EpubSpineItem, EpubTocItem};
use crate::sanitize::{parse_epub_cfi, sanitize_chapter_html};
use omniview_core::{AppError, ResourceHandle};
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
