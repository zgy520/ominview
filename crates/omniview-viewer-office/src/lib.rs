use omniview_core::ReadSeek;
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, SeekFrom};

pub mod docx;
pub mod pptx;
pub mod provider;
pub mod session;
pub mod spreadsheet;

pub use provider::OfficeViewerProvider;
pub use session::OfficeViewerSession;

pub(crate) struct BoxedReadSeek(pub(crate) Box<dyn ReadSeek + Send>);

impl Read for BoxedReadSeek {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl Seek for BoxedReadSeek {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.0.seek(pos)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfficeKind {
    Spreadsheet,
    Docx,
    Pptx,
    LegacyUnsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetMeta {
    pub index: usize,
    pub name: String,
    pub row_count: usize,
    pub col_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetRangeResponse {
    pub sheet_index: usize,
    pub sheet_name: String,
    pub total_rows: usize,
    pub total_cols: usize,
    pub row_start: usize,
    pub col_start: usize,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocxOutlineItem {
    pub title: String,
    pub level: u16,
    pub paragraph_index: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PptxSlideSummary {
    pub slide_index: u32,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PptxSlideContent {
    pub slide_index: u32,
    pub title: String,
    pub html: String,
    pub aspect_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OfficeDocumentInfo {
    pub kind: OfficeKind,
    pub title: String,
    pub format_ext: String,
    pub has_complex_elements: bool,
    pub sheets: Vec<SheetMeta>,
    pub docx_html: Option<String>,
    pub docx_outline: Vec<DocxOutlineItem>,
    pub slide_count: u32,
    pub slides: Vec<PptxSlideSummary>,
    pub aspect_ratio: f64,
}
