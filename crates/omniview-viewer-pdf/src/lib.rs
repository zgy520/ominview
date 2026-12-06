pub mod link_repair;
pub mod pdfium_ffi;
pub mod precheck;
pub mod provider;
pub mod scheduler;
pub mod session;

pub use precheck::validate_pdf_structure;
pub use provider::PdfViewerProvider;
pub use scheduler::RenderPriority;
pub use session::{
    GlobalPdfRenderCache, PdfAttachmentItem, PdfContentBox, PdfDocumentAnnotationItem,
    PdfDocumentInfo, PdfDocumentMetadata, PdfLinkTarget, PdfOutlineItem, PdfPageAnnotation,
    PdfPageLink, PdfPageMetric, PdfRenderCrop, PdfRenderRequest, PdfRenderedPrintPage,
    PdfSearchMatch, PdfSearchMatchRect, PdfSearchResponse, PdfTextSpan, PdfViewerSession,
};
