//! Lightweight RAII guards guaranteeing PDFium FFI handles are always released in safe
//! order across early returns and unwinding panics.

use crate::pdfium_ffi::{FpdfAnnotation, FpdfBitmap, FpdfFormHandle, FpdfPage, FpdfTextPage};

/// Owns a loaded `FPDF_PAGE`, running `FORM_OnBeforeClosePage` (if active) before `FPDF_ClosePage`.
#[must_use]
pub(crate) struct PageGuard {
    page: FpdfPage,
    close_page: unsafe extern "C" fn(FpdfPage),
    before_close: Option<unsafe extern "C" fn(FpdfPage, FpdfFormHandle)>,
    form_handle: FpdfFormHandle,
}

impl PageGuard {
    pub(crate) fn new(page: FpdfPage, close_page: unsafe extern "C" fn(FpdfPage)) -> Self {
        Self {
            page,
            close_page,
            before_close: None,
            form_handle: std::ptr::null_mut(),
        }
    }

    pub(crate) fn with_form(
        page: FpdfPage,
        close_page: unsafe extern "C" fn(FpdfPage),
        before_close: Option<unsafe extern "C" fn(FpdfPage, FpdfFormHandle)>,
        form_handle: FpdfFormHandle,
    ) -> Self {
        Self {
            page,
            close_page,
            before_close,
            form_handle,
        }
    }
}

impl Drop for PageGuard {
    fn drop(&mut self) {
        if self.page.is_null() {
            return;
        }
        if !self.form_handle.is_null() {
            if let Some(before_close) = self.before_close {
                unsafe { before_close(self.page, self.form_handle) };
            }
        }
        unsafe { (self.close_page)(self.page) };
    }
}

/// Owns a loaded `FPDF_TEXTPAGE`, invoking `FPDFText_ClosePage` on drop.
#[must_use]
pub(crate) struct TextPageGuard {
    text_page: FpdfTextPage,
    close: unsafe extern "C" fn(FpdfTextPage),
}

impl TextPageGuard {
    pub(crate) fn new(text_page: FpdfTextPage, close: unsafe extern "C" fn(FpdfTextPage)) -> Self {
        Self { text_page, close }
    }

    pub(crate) fn as_ptr(&self) -> FpdfTextPage {
        self.text_page
    }
}

impl Drop for TextPageGuard {
    fn drop(&mut self) {
        if !self.text_page.is_null() {
            unsafe { (self.close)(self.text_page) };
        }
    }
}

/// Owns a created `FPDF_BITMAP`, invoking `FPDFBitmap_Destroy` on drop.
#[must_use]
pub(crate) struct BitmapGuard {
    bitmap: FpdfBitmap,
    destroy: unsafe extern "C" fn(FpdfBitmap),
}

impl BitmapGuard {
    pub(crate) fn new(bitmap: FpdfBitmap, destroy: unsafe extern "C" fn(FpdfBitmap)) -> Self {
        Self { bitmap, destroy }
    }
}

impl Drop for BitmapGuard {
    fn drop(&mut self) {
        if !self.bitmap.is_null() {
            unsafe { (self.destroy)(self.bitmap) };
        }
    }
}

/// Owns a borrowed `FPDF_ANNOTATION` handle, invoking `FPDFPage_CloseAnnot` on drop.
#[must_use]
pub(crate) struct AnnotGuard {
    annot: FpdfAnnotation,
    close: unsafe extern "C" fn(FpdfAnnotation),
}

impl AnnotGuard {
    pub(crate) fn new(annot: FpdfAnnotation, close: unsafe extern "C" fn(FpdfAnnotation)) -> Self {
        Self { annot, close }
    }

    pub(crate) fn as_ptr(&self) -> FpdfAnnotation {
        self.annot
    }
}

impl Drop for AnnotGuard {
    fn drop(&mut self) {
        if !self.annot.is_null() {
            unsafe { (self.close)(self.annot) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static EVENTS: RefCell<Vec<&'static str>> = const { RefCell::new(Vec::new()) };
    }

    unsafe extern "C" fn rec_before_close(_page: FpdfPage, _form: FpdfFormHandle) {
        EVENTS.with(|e| e.borrow_mut().push("before_close"));
    }

    unsafe extern "C" fn rec_close_page(_page: FpdfPage) {
        EVENTS.with(|e| e.borrow_mut().push("close_page"));
    }

    unsafe extern "C" fn rec_close_text(_text: FpdfTextPage) {
        EVENTS.with(|e| e.borrow_mut().push("close_text"));
    }

    unsafe extern "C" fn rec_destroy_bitmap(_bmp: FpdfBitmap) {
        EVENTS.with(|e| e.borrow_mut().push("destroy_bitmap"));
    }

    unsafe extern "C" fn rec_close_annot(_annot: FpdfAnnotation) {
        EVENTS.with(|e| e.borrow_mut().push("close_annot"));
    }

    #[test]
    fn page_guard_runs_before_close_strictly_before_close_page() {
        EVENTS.with(|e| e.borrow_mut().clear());
        {
            let _page = PageGuard::with_form(
                1usize as FpdfPage,
                rec_close_page,
                Some(rec_before_close),
                2usize as FpdfFormHandle,
            );
        }
        EVENTS.with(|e| {
            assert_eq!(*e.borrow(), vec!["before_close", "close_page"]);
        });
    }

    #[test]
    fn null_handles_skip_cleanup_callbacks() {
        EVENTS.with(|e| e.borrow_mut().clear());
        {
            let _p = PageGuard::with_form(
                std::ptr::null_mut(),
                rec_close_page,
                Some(rec_before_close),
                1usize as FpdfFormHandle,
            );
            let _t = TextPageGuard::new(std::ptr::null_mut(), rec_close_text);
            let _b = BitmapGuard::new(std::ptr::null_mut(), rec_destroy_bitmap);
            let _a = AnnotGuard::new(std::ptr::null_mut(), rec_close_annot);
        }
        EVENTS.with(|e| {
            assert!(e.borrow().is_empty());
        });
    }

    #[test]
    fn child_guards_drop_before_page_guard_even_during_unwind() {
        EVENTS.with(|e| e.borrow_mut().clear());
        let res = std::panic::catch_unwind(|| {
            let _page = PageGuard::new(1usize as FpdfPage, rec_close_page);
            let _text = TextPageGuard::new(2usize as FpdfTextPage, rec_close_text);
            let _bmp = BitmapGuard::new(3usize as FpdfBitmap, rec_destroy_bitmap);
            let _annot = AnnotGuard::new(4usize as FpdfAnnotation, rec_close_annot);
            panic!("simulated FFI unwind");
        });
        assert!(res.is_err());
        EVENTS.with(|e| {
            assert_eq!(
                *e.borrow(),
                vec!["close_annot", "destroy_bitmap", "close_text", "close_page"]
            );
        });
    }
}
