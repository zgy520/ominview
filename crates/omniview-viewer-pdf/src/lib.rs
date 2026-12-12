pub mod link_repair;
pub mod pdfium_ffi;
mod pdfium_guards;
pub mod precheck;
pub mod provider;
pub mod scheduler;
pub mod session;

pub use precheck::validate_pdf_structure;
pub use provider::PdfViewerProvider;
pub use scheduler::RenderPriority;
pub use session::{
    GlobalPdfRenderCache, PageIndexArgs, PdfAttachmentItem, PdfContentBox,
    PdfDocumentAnnotationItem, PdfDocumentInfo, PdfDocumentMetadata, PdfLinkTarget, PdfOutlineItem,
    PdfPageAnnotation, PdfPageLink, PdfPageMetric, PdfRenderCrop, PdfRenderRequest,
    PdfRenderedPrintPage, PdfSearchArgs, PdfSearchDetailedArgs, PdfSearchMatch, PdfSearchMatchRect,
    PdfSearchProgress, PdfSearchResponse, PdfTextSpan, PdfViewerSession, PrefetchPagesArgs,
    UnlockArgs, GET_INFO_ACTION, LIST_ALL_ANNOTATIONS_ACTION,
};
