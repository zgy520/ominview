use omniview_core::AppError;
use std::ffi::c_void;

const MAX_SNAPSHOT_DIM: u32 = 8192;
const BITMAPINFOHEADER_SIZE: usize = 40;

#[derive(Debug, Clone)]
pub struct CapturedScreen {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// Compact `[u32 width_le][u32 height_le][RGBA bytes]` binary buffer.
    pub payload: Vec<u8>,
}

/// Decodes our compact `[u32 width_le][u32 height_le][RGBA bytes]` binary IPC payload.
pub fn decode_rgba_payload(payload: &[u8]) -> Result<(u32, u32, &[u8]), AppError> {
    if payload.len() < 8 {
        return Err(AppError::internal("snapshot payload too short"));
    }
    let width = u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
    let height = u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
    if width == 0 || height == 0 || width > MAX_SNAPSHOT_DIM || height > MAX_SNAPSHOT_DIM {
        return Err(AppError::internal(format!(
            "invalid snapshot dimensions: {width}x{height}"
        )));
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("snapshot size overflow"))?;
    let rgba = &payload[8..];
    if rgba.len() != expected {
        return Err(AppError::internal(format!(
            "snapshot payload byte mismatch: expected {expected}, got {}",
            rgba.len()
        )));
    }
    Ok((width, height, rgba))
}

/// Converts top-down RGBA pixels into a standard Windows bottom-up 32-bit `CF_DIB` buffer
/// (`BITMAPINFOHEADER` + BGRA rows) compatible with WeChat, QQ, Word, Paint, and browsers.
pub fn rgba_to_cf_dib(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, AppError> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("dib size overflow"))?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(AppError::internal("invalid rgba dimensions for CF_DIB"));
    }
    let mut out = vec![0u8; BITMAPINFOHEADER_SIZE + expected];
    // BITMAPINFOHEADER (40 bytes, little-endian)
    out[0..4].copy_from_slice(&(BITMAPINFOHEADER_SIZE as u32).to_le_bytes()); // biSize
    out[4..8].copy_from_slice(&(width as i32).to_le_bytes()); // biWidth
    out[8..12].copy_from_slice(&(height as i32).to_le_bytes()); // biHeight (positive = bottom-up)
    out[12..14].copy_from_slice(&1u16.to_le_bytes()); // biPlanes
    out[14..16].copy_from_slice(&32u16.to_le_bytes()); // biBitCount
    out[16..20].copy_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    out[20..24].copy_from_slice(&(expected as u32).to_le_bytes()); // biSizeImage

    let row_bytes = (width as usize) * 4;
    for y in 0..(height as usize) {
        let src_row = &rgba[y * row_bytes..(y + 1) * row_bytes];
        let dst_y = (height as usize) - 1 - y;
        let dst_row = &mut out[BITMAPINFOHEADER_SIZE + dst_y * row_bytes
            ..BITMAPINFOHEADER_SIZE + (dst_y + 1) * row_bytes];
        for (src_px, dst_px) in src_row
            .as_chunks::<4>()
            .0
            .iter()
            .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
        {
            // RGBA -> BGRA (opaque white composite for semi-transparent edges)
            dst_px[0] = src_px[2];
            dst_px[1] = src_px[1];
            dst_px[2] = src_px[0];
            dst_px[3] = 255;
        }
    }
    Ok(out)
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use std::ffi::c_int;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        bmi_header: BitmapInfoHeader,
        bmi_colors: [u32; 1],
    }

    #[repr(C)]
    #[derive(Default)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const PW_CLIENTONLY: u32 = 0x0000_0001;
    const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;
    const CF_DIB: u32 = 8;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const MONITOR_DEFAULTTONEAREST: u32 = 0x0000_0002;
    const SM_CXSCREEN: c_int = 0;
    const SM_CYSCREEN: c_int = 1;
    const HWND_TOPMOST: isize = -1;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_HIDEWINDOW: u32 = 0x0080;

    #[link(name = "user32")]
    extern "system" {
        fn GetClientRect(hwnd: *mut c_void, rect: *mut Rect) -> i32;
        fn ClientToScreen(hwnd: *mut c_void, point: *mut Point) -> i32;
        fn GetCursorPos(point: *mut Point) -> i32;
        fn MonitorFromPoint(pt: Point, flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
        fn GetSystemMetrics(index: c_int) -> c_int;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: c_int,
            y: c_int,
            cx: c_int,
            cy: c_int,
            flags: u32,
        ) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
        fn PrintWindow(hwnd: *mut c_void, hdc_blt: *mut c_void, flags: u32) -> i32;
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, hmem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        fn DeleteDC(hdc: *mut c_void) -> i32;
        fn CreateCompatibleBitmap(hdc: *mut c_void, cx: c_int, cy: c_int) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
        fn DeleteObject(ho: *mut c_void) -> i32;
        fn BitBlt(
            hdc_dest: *mut c_void,
            x: c_int,
            y: c_int,
            cx: c_int,
            cy: c_int,
            hdc_src: *mut c_void,
            x1: c_int,
            y1: c_int,
            rop: u32,
        ) -> i32;
        fn GetDIBits(
            hdc: *mut c_void,
            hbm: *mut c_void,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut c_void,
            lpbmi: *mut BitmapInfo,
            usage: u32,
        ) -> c_int;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalFree(hmem: *mut c_void) -> *mut c_void;
        fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(hmem: *mut c_void) -> i32;
    }

    struct ScreenDcGuard(*mut c_void);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    ReleaseDC(std::ptr::null_mut(), self.0);
                }
            }
        }
    }

    struct MemDcGuard(*mut c_void);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteDC(self.0);
                }
            }
        }
    }

    struct BitmapGuard(*mut c_void);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteObject(self.0);
                }
            }
        }
    }

    pub fn capture_hwnd_client_rgba(hwnd: *mut c_void) -> Result<Vec<u8>, AppError> {
        if hwnd.is_null() {
            return Err(AppError::internal("null window handle"));
        }
        let mut rect = Rect::default();
        if unsafe { GetClientRect(hwnd, &mut rect) } == 0 {
            return Err(AppError::internal("GetClientRect failed"));
        }
        let width = (rect.right - rect.left).max(0) as u32;
        let height = (rect.bottom - rect.top).max(0) as u32;
        if width == 0 || height == 0 || width > MAX_SNAPSHOT_DIM || height > MAX_SNAPSHOT_DIM {
            return Err(AppError::internal(format!(
                "invalid window client rect: {width}x{height}"
            )));
        }

        let mut origin = Point { x: 0, y: 0 };
        if unsafe { ClientToScreen(hwnd, &mut origin) } == 0 {
            return Err(AppError::internal("ClientToScreen failed"));
        }

        let screen_dc = ScreenDcGuard(unsafe { GetDC(std::ptr::null_mut()) });
        if screen_dc.0.is_null() {
            return Err(AppError::internal("GetDC failed"));
        }
        let mem_dc = MemDcGuard(unsafe { CreateCompatibleDC(screen_dc.0) });
        if mem_dc.0.is_null() {
            return Err(AppError::internal("CreateCompatibleDC failed"));
        }
        let bmp = BitmapGuard(unsafe {
            CreateCompatibleBitmap(screen_dc.0, width as c_int, height as c_int)
        });
        if bmp.0.is_null() {
            return Err(AppError::internal("CreateCompatibleBitmap failed"));
        }

        let prev_obj = unsafe { SelectObject(mem_dc.0, bmp.0) };
        // Prefer DWM-backed PrintWindow so overlapping windows never pollute the snapshot
        // and capture succeeds even when the desktop screen DC BitBlt is restricted.
        let mut capture_ok =
            unsafe { PrintWindow(hwnd, mem_dc.0, PW_CLIENTONLY | PW_RENDERFULLCONTENT) };
        if capture_ok == 0 {
            capture_ok = unsafe {
                BitBlt(
                    mem_dc.0,
                    0,
                    0,
                    width as c_int,
                    height as c_int,
                    screen_dc.0,
                    origin.x as c_int,
                    origin.y as c_int,
                    SRCCOPY,
                )
            };
        }
        if capture_ok == 0 {
            unsafe {
                SelectObject(mem_dc.0, prev_obj);
            }
            return Err(AppError::internal("window capture failed"));
        }

        let pixel_bytes = (width as usize) * (height as usize) * 4;
        let mut payload = vec![0u8; 8 + pixel_bytes];
        payload[0..4].copy_from_slice(&width.to_le_bytes());
        payload[4..8].copy_from_slice(&height.to_le_bytes());

        let mut bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: BITMAPINFOHEADER_SIZE as u32,
                bi_width: width as i32,
                bi_height: -(height as i32), // top-down scanlines directly
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: pixel_bytes as u32,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };

        let lines = unsafe {
            GetDIBits(
                mem_dc.0,
                bmp.0,
                0,
                height,
                payload[8..].as_mut_ptr().cast::<c_void>(),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        unsafe {
            SelectObject(mem_dc.0, prev_obj);
        }
        if lines == 0 {
            return Err(AppError::internal("GetDIBits failed"));
        }

        // Convert BGRA -> RGBA in place with opaque alpha
        for px in payload[8..].as_chunks_mut::<4>().0.iter_mut() {
            px.swap(0, 2);
            px[3] = 255;
        }
        Ok(payload)
    }

    /// Captures the full physical monitor currently under the OS mouse cursor
    /// (including layered windows and taskbar) as a `[u32 w][u32 h][RGBA]` buffer.
    pub fn capture_monitor_at_cursor_rgba() -> Result<CapturedScreen, AppError> {
        let mut cursor = Point::default();
        let mut mon_rect = Rect::default();
        let got_monitor = if unsafe { GetCursorPos(&mut cursor) } != 0 {
            let hmon = unsafe { MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST) };
            if !hmon.is_null() {
                let mut info = MonitorInfo {
                    cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                    ..MonitorInfo::default()
                };
                if unsafe { GetMonitorInfoW(hmon, &mut info) } != 0 {
                    mon_rect = info.rc_monitor;
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };

        if !got_monitor {
            mon_rect = Rect {
                left: 0,
                top: 0,
                right: unsafe { GetSystemMetrics(SM_CXSCREEN) },
                bottom: unsafe { GetSystemMetrics(SM_CYSCREEN) },
            };
        }

        let width = (mon_rect.right - mon_rect.left).max(0) as u32;
        let height = (mon_rect.bottom - mon_rect.top).max(0) as u32;
        if width == 0 || height == 0 || width > MAX_SNAPSHOT_DIM || height > MAX_SNAPSHOT_DIM {
            return Err(AppError::internal(format!(
                "invalid monitor rect: {width}x{height}"
            )));
        }

        let screen_dc = ScreenDcGuard(unsafe { GetDC(std::ptr::null_mut()) });
        if screen_dc.0.is_null() {
            return Err(AppError::internal("GetDC(NULL) failed"));
        }
        let mem_dc = MemDcGuard(unsafe { CreateCompatibleDC(screen_dc.0) });
        if mem_dc.0.is_null() {
            return Err(AppError::internal("CreateCompatibleDC failed"));
        }
        let bmp = BitmapGuard(unsafe {
            CreateCompatibleBitmap(screen_dc.0, width as c_int, height as c_int)
        });
        if bmp.0.is_null() {
            return Err(AppError::internal("CreateCompatibleBitmap failed"));
        }

        let prev_obj = unsafe { SelectObject(mem_dc.0, bmp.0) };
        let capture_ok = unsafe {
            BitBlt(
                mem_dc.0,
                0,
                0,
                width as c_int,
                height as c_int,
                screen_dc.0,
                mon_rect.left as c_int,
                mon_rect.top as c_int,
                SRCCOPY | CAPTUREBLT,
            )
        };
        if capture_ok == 0 {
            unsafe {
                SelectObject(mem_dc.0, prev_obj);
            }
            return Err(AppError::internal("desktop BitBlt capture failed"));
        }

        let pixel_bytes = (width as usize) * (height as usize) * 4;
        let mut payload = vec![0u8; 8 + pixel_bytes];
        payload[0..4].copy_from_slice(&width.to_le_bytes());
        payload[4..8].copy_from_slice(&height.to_le_bytes());

        let mut bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: BITMAPINFOHEADER_SIZE as u32,
                bi_width: width as i32,
                bi_height: -(height as i32),
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: pixel_bytes as u32,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };

        let lines = unsafe {
            GetDIBits(
                mem_dc.0,
                bmp.0,
                0,
                height,
                payload[8..].as_mut_ptr().cast::<c_void>(),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        unsafe {
            SelectObject(mem_dc.0, prev_obj);
        }
        if lines == 0 {
            return Err(AppError::internal("GetDIBits(desktop) failed"));
        }

        for px in payload[8..].as_chunks_mut::<4>().0.iter_mut() {
            px.swap(0, 2);
            px[3] = 255;
        }

        Ok(CapturedScreen {
            x: mon_rect.left,
            y: mon_rect.top,
            width,
            height,
            payload,
        })
    }

    pub fn position_topmost_overlay_hwnd(
        hwnd: *mut c_void,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        show: bool,
    ) {
        if hwnd.is_null() {
            return;
        }
        unsafe {
            let flags = if show {
                SWP_SHOWWINDOW
            } else {
                SWP_NOACTIVATE | SWP_HIDEWINDOW
            };
            SetWindowPos(
                hwnd,
                HWND_TOPMOST as *mut c_void,
                x as c_int,
                y as c_int,
                width as c_int,
                height as c_int,
                flags,
            );
            if show {
                SetForegroundWindow(hwnd);
            }
        }
    }

    pub fn write_rgba_to_clipboard(width: u32, height: u32, rgba: &[u8]) -> Result<(), AppError> {
        let dib = rgba_to_cf_dib(width, height, rgba)?;
        let hmem = unsafe { GlobalAlloc(GMEM_MOVEABLE, dib.len()) };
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
        unsafe {
            std::ptr::copy_nonoverlapping(dib.as_ptr(), dst.cast::<u8>(), dib.len());
            GlobalUnlock(hmem);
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

pub fn capture_hwnd_client_rgba(hwnd_ptr: *mut c_void) -> Result<Vec<u8>, AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::capture_hwnd_client_rgba(hwnd_ptr)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = hwnd_ptr;
        Err(AppError::internal(
            "native window capture not implemented on this platform",
        ))
    }
}

pub fn capture_monitor_at_cursor_rgba() -> Result<CapturedScreen, AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::capture_monitor_at_cursor_rgba()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(AppError::internal(
            "native desktop capture not implemented on this platform",
        ))
    }
}

pub fn position_topmost_overlay_hwnd(
    hwnd_ptr: *mut c_void,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    show: bool,
) {
    #[cfg(target_os = "windows")]
    {
        win32::position_topmost_overlay_hwnd(hwnd_ptr, x, y, width, height, show);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd_ptr, x, y, width, height, show);
    }
}

pub fn write_rgba_to_clipboard(width: u32, height: u32, rgba: &[u8]) -> Result<(), AppError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_bottom_up_cf_dib_and_validates_rgba_payload() {
        // 2x2 image: top row red/green, bottom row blue/white
        let rgba: Vec<u8> = vec![
            255, 0, 0, 255, 0, 255, 0, 255, // y=0
            0, 0, 255, 255, 255, 255, 255, 128, // y=1
        ];
        let mut payload = Vec::with_capacity(8 + rgba.len());
        payload.extend_from_slice(&2u32.to_le_bytes());
        payload.extend_from_slice(&2u32.to_le_bytes());
        payload.extend_from_slice(&rgba);

        let (w, h, pixels) = decode_rgba_payload(&payload).expect("decode valid payload");
        assert_eq!((w, h), (2, 2));
        assert_eq!(pixels.len(), 16);

        let dib = rgba_to_cf_dib(w, h, pixels).expect("encode cf_dib");
        assert_eq!(dib.len(), BITMAPINFOHEADER_SIZE + 16);
        assert_eq!(u32::from_le_bytes([dib[0], dib[1], dib[2], dib[3]]), 40);
        assert_eq!(i32::from_le_bytes([dib[4], dib[5], dib[6], dib[7]]), 2);
        assert_eq!(i32::from_le_bytes([dib[8], dib[9], dib[10], dib[11]]), 2);
        // Bottom-up DIB: first pixel in DIB is y=1, x=0 (blue -> BGRA = [255, 0, 0, 255])
        assert_eq!(&dib[40..44], &[255, 0, 0, 255]);
        // Second row in DIB is y=0, x=0 (red -> BGRA = [0, 0, 255, 255])
        assert_eq!(&dib[48..52], &[0, 0, 255, 255]);

        // Rejects truncated or oversized payloads cleanly
        assert!(decode_rgba_payload(&[1, 0, 0, 0]).is_err());
        assert!(decode_rgba_payload(&payload[..12]).is_err());
    }
}
