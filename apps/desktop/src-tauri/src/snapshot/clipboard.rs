//! Putting a finished snapshot on the system clipboard.

use omniview_core::AppError;

/// Places top-down RGBA pixels on the clipboard as an image.
pub(crate) fn write_rgba_to_clipboard(
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::write_rgba_to_clipboard(width, height, rgba)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (width, height, rgba);
        Err(AppError::internal(
            "native clipboard image write not implemented on this platform",
        ))
    }
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use omniview_snapshot::dib::{cf_dib_len, write_cf_dib};
    use std::ffi::c_void;

    const CF_DIB: u32 = 8;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, hmem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalFree(hmem: *mut c_void) -> *mut c_void;
        fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(hmem: *mut c_void) -> i32;
    }

    pub(super) fn write_rgba_to_clipboard(
        width: u32,
        height: u32,
        rgba: &[u8],
    ) -> Result<(), AppError> {
        let len = cf_dib_len(width, height)?;
        // The encoder receives an initialized Rust byte slice (GMEM_ZEROINIT).
        let hmem = unsafe { GlobalAlloc(GMEM_MOVEABLE | 0x0040, len) };
        if hmem.is_null() {
            return Err(AppError::internal("GlobalAlloc failed"));
        }
        let dst = unsafe { GlobalLock(hmem) };
        if dst.is_null() {
            unsafe {
                GlobalFree(hmem);
            }
            return Err(AppError::internal("GlobalLock failed"));
        }
        // The bitmap is written straight into the memory the clipboard takes over: a long
        // picture is not held a second time on the way.
        // SAFETY: `dst` points to the `len` bytes just allocated and locked; nothing else
        // has the handle yet.
        let written = write_cf_dib(width, height, rgba, unsafe {
            std::slice::from_raw_parts_mut(dst.cast::<u8>(), len)
        });
        unsafe {
            GlobalUnlock(hmem);
        }
        if let Err(err) = written {
            unsafe {
                GlobalFree(hmem);
            }
            return Err(err);
        }

        if unsafe { OpenClipboard(std::ptr::null_mut()) } == 0 {
            unsafe {
                GlobalFree(hmem);
            }
            return Err(AppError::internal("OpenClipboard failed"));
        }
        unsafe {
            EmptyClipboard();
        }
        // On success the clipboard owns the memory; it is freed here only on failure.
        let set_res = unsafe { SetClipboardData(CF_DIB, hmem) };
        unsafe {
            CloseClipboard();
        }
        if set_res.is_null() {
            unsafe {
                GlobalFree(hmem);
            }
            return Err(AppError::internal("SetClipboardData(CF_DIB) failed"));
        }
        Ok(())
    }
}
