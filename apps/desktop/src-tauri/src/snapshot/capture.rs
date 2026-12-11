//! Freezing the desktop into one frame.

use super::{CapturedDesktop, DesktopRect, Monitor};
use omniview_core::AppError;
use omniview_snapshot::payload::frame_within_budget;

/// Freezes the desktop: every monitor in one frame when that fits the budget, otherwise only
/// the monitor under the cursor. The windows on it are recorded at the same moment.
pub(crate) fn capture_desktop() -> Result<CapturedDesktop, AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::capture_desktop()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(AppError::internal(
            "native desktop capture not implemented on this platform",
        ))
    }
}

/// Copies the screen area `area` into `pixels` as top-down opaque RGBA: what a scrolling
/// capture looks at, again and again.
pub(crate) fn capture_area(area: DesktopRect, pixels: &mut [u8]) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::blit_screen(area, pixels)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (area, pixels);
        Err(AppError::internal(
            "native desktop capture not implemented on this platform",
        ))
    }
}

/// Decides what one frame covers: the bounding box of all monitors or, when that is over
/// budget, the monitor holding the cursor (failing that the primary one).
fn choose_scope(monitors: &[Monitor], cursor: [i32; 2]) -> Option<(DesktopRect, Vec<Monitor>)> {
    let first = monitors.first()?;
    let all = monitors
        .iter()
        .skip(1)
        .fold(first.rect, |acc, monitor| acc.union(&monitor.rect));
    if frame_within_budget(all.width() as u32, all.height() as u32) {
        return Some((all, monitors.to_vec()));
    }
    let pick = monitors
        .iter()
        .find(|monitor| monitor.rect.contains(cursor[0], cursor[1]))
        .or_else(|| monitors.iter().find(|monitor| monitor.primary))
        .unwrap_or(first);
    Some((pick.rect, vec![pick.clone()]))
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use crate::snapshot::{windows, CaptureMeta};
    use omniview_snapshot::payload::{bgra_to_opaque_rgba, frame_pixels_mut, new_frame_payload};
    use std::ffi::{c_int, c_void};

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: DesktopRect,
        rc_work: DesktopRect,
        dw_flags: u32,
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

    type MonitorEnumProc =
        unsafe extern "system" fn(*mut c_void, *mut c_void, *mut DesktopRect, isize) -> i32;

    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;
    const MONITORINFOF_PRIMARY: u32 = 0x0000_0001;
    const MDT_EFFECTIVE_DPI: u32 = 0;
    const SM_CXSCREEN: c_int = 0;
    const SM_CYSCREEN: c_int = 1;

    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(point: *mut Point) -> i32;
        fn EnumDisplayMonitors(
            hdc: *mut c_void,
            clip: *const DesktopRect,
            callback: MonitorEnumProc,
            data: isize,
        ) -> i32;
        fn GetMonitorInfoW(hmonitor: *mut c_void, info: *mut MonitorInfo) -> i32;
        fn GetSystemMetrics(index: c_int) -> c_int;
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
    }

    #[link(name = "shcore")]
    extern "system" {
        fn GetDpiForMonitor(
            hmonitor: *mut c_void,
            dpi_type: u32,
            dpi_x: *mut u32,
            dpi_y: *mut u32,
        ) -> i32;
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

    /// Called by the system once per monitor. A panic must not unwind into the system, so it
    /// ends the enumeration instead.
    unsafe extern "system" fn collect_monitor(
        hmonitor: *mut c_void,
        _hdc: *mut c_void,
        _rect: *mut DesktopRect,
        data: isize,
    ) -> i32 {
        let pushed = std::panic::catch_unwind(|| {
            let list = data as *mut Vec<*mut c_void>;
            if list.is_null() || hmonitor.is_null() {
                return false;
            }
            // SAFETY: `data` is the list `list_monitors` passes in; it outlives the enumeration
            // and nothing else touches it meanwhile.
            unsafe { (*list).push(hmonitor) };
            true
        });
        i32::from(pushed.unwrap_or(false))
    }

    fn list_monitors() -> Vec<Monitor> {
        let mut handles: Vec<*mut c_void> = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                collect_monitor,
                &mut handles as *mut Vec<*mut c_void> as isize,
            );
        }

        let mut monitors = Vec::with_capacity(handles.len());
        for hmonitor in handles {
            let mut info = MonitorInfo {
                cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                rc_monitor: DesktopRect::default(),
                rc_work: DesktopRect::default(),
                dw_flags: 0,
            };
            if unsafe { GetMonitorInfoW(hmonitor, &mut info) } == 0 || info.rc_monitor.is_empty() {
                continue;
            }
            let (mut dpi_x, mut dpi_y) = (0u32, 0u32);
            let hr =
                unsafe { GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) };
            let scale = if hr == 0 && dpi_x > 0 {
                f64::from(dpi_x) / 96.0
            } else {
                1.0
            };
            monitors.push(Monitor {
                rect: info.rc_monitor,
                scale,
                primary: info.dw_flags & MONITORINFOF_PRIMARY != 0,
            });
        }

        if monitors.is_empty() {
            // Nothing enumerated: describe the primary screen from the system metrics.
            let width = unsafe { GetSystemMetrics(SM_CXSCREEN) };
            let height = unsafe { GetSystemMetrics(SM_CYSCREEN) };
            if width > 0 && height > 0 {
                monitors.push(Monitor {
                    rect: DesktopRect {
                        left: 0,
                        top: 0,
                        right: width,
                        bottom: height,
                    },
                    scale: 1.0,
                    primary: true,
                });
            }
        }
        monitors
    }

    /// Copies the screen area `bounds` into `pixels` as top-down opaque RGBA.
    pub(super) fn blit_screen(bounds: DesktopRect, pixels: &mut [u8]) -> Result<(), AppError> {
        let (width, height) = (bounds.width(), bounds.height());
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|px| px.checked_mul(4));
        if width <= 0 || height <= 0 || expected != Some(pixels.len()) {
            return Err(AppError::internal(
                "frame buffer does not match the capture area",
            ));
        }

        let screen_dc = ScreenDcGuard(unsafe { GetDC(std::ptr::null_mut()) });
        if screen_dc.0.is_null() {
            return Err(AppError::internal("GetDC(NULL) failed"));
        }
        let mem_dc = MemDcGuard(unsafe { CreateCompatibleDC(screen_dc.0) });
        if mem_dc.0.is_null() {
            return Err(AppError::internal("CreateCompatibleDC failed"));
        }
        let bmp = BitmapGuard(unsafe { CreateCompatibleBitmap(screen_dc.0, width, height) });
        if bmp.0.is_null() {
            return Err(AppError::internal("CreateCompatibleBitmap failed"));
        }

        let prev_obj = unsafe { SelectObject(mem_dc.0, bmp.0) };
        let copied = unsafe {
            BitBlt(
                mem_dc.0,
                0,
                0,
                width,
                height,
                screen_dc.0,
                bounds.left,
                bounds.top,
                SRCCOPY | CAPTUREBLT,
            )
        };
        // GetDIBits wants the bitmap out of every device context.
        unsafe {
            SelectObject(mem_dc.0, prev_obj);
        }
        if copied == 0 {
            return Err(AppError::internal("desktop BitBlt capture failed"));
        }

        let mut bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                bi_width: width,
                bi_height: -height, // negative: top-down rows
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };
        let lines = unsafe {
            GetDIBits(
                screen_dc.0,
                bmp.0,
                0,
                height as u32,
                pixels.as_mut_ptr().cast::<c_void>(),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines != height {
            return Err(AppError::internal("GetDIBits(desktop) failed"));
        }
        bgra_to_opaque_rgba(pixels);
        Ok(())
    }

    pub(super) fn capture_desktop() -> Result<CapturedDesktop, AppError> {
        let monitors = list_monitors();
        let mut point = Point { x: 0, y: 0 };
        let cursor = if unsafe { GetCursorPos(&mut point) } != 0 {
            [point.x, point.y]
        } else {
            monitors
                .first()
                .map_or([0, 0], |monitor| [monitor.rect.left, monitor.rect.top])
        };
        let (bounds, monitors) = choose_scope(&monitors, cursor)
            .ok_or_else(|| AppError::internal("no monitor to capture"))?;

        // The metadata comes first so the frame can be allocated once, at its final size.
        let meta = CaptureMeta {
            origin: [bounds.left, bounds.top],
            monitors,
            cursor,
            windows: windows::window_tree(bounds),
        };
        let meta_json = serde_json::to_vec(&meta)
            .map_err(|e| AppError::internal(format!("capture metadata: {e}")))?;
        let mut payload =
            new_frame_payload(bounds.width() as u32, bounds.height() as u32, &meta_json)?;
        blit_screen(bounds, frame_pixels_mut(&mut payload)?)?;
        Ok(CapturedDesktop { bounds, payload })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(left: i32, top: i32, right: i32, bottom: i32, scale: f64, primary: bool) -> Monitor {
        Monitor {
            rect: DesktopRect {
                left,
                top,
                right,
                bottom,
            },
            scale,
            primary,
        }
    }

    #[test]
    fn one_frame_covers_every_monitor_when_that_fits_the_budget() {
        let monitors = [
            monitor(0, 0, 1920, 1080, 1.5, true),
            monitor(1920, 0, 4480, 1440, 1.0, false),
        ];
        let (bounds, kept) = choose_scope(&monitors, [100, 100]).expect("scope");
        assert_eq!(
            bounds,
            DesktopRect {
                left: 0,
                top: 0,
                right: 4480,
                bottom: 1440
            }
        );
        assert_eq!(kept.len(), 2);

        // A monitor to the left of the primary one gives the frame a negative origin.
        let monitors = [
            monitor(0, 0, 1920, 1080, 1.0, true),
            monitor(-2560, -200, 0, 1240, 1.0, false),
        ];
        let (bounds, _) = choose_scope(&monitors, [0, 0]).expect("scope");
        assert_eq!((bounds.left, bounds.top), (-2560, -200));
        assert_eq!((bounds.width(), bounds.height()), (4480, 1440));
    }

    #[test]
    fn an_oversized_desktop_falls_back_to_the_monitor_under_the_cursor() {
        let monitors = [
            monitor(0, 0, 3840, 2160, 1.5, true),
            monitor(3840, 0, 7680, 2160, 1.5, false),
            monitor(7680, 0, 11_520, 2160, 1.5, false),
        ];
        let (bounds, kept) = choose_scope(&monitors, [8000, 500]).expect("scope");
        assert_eq!(bounds, monitors[2].rect);
        assert_eq!(kept, vec![monitors[2].clone()]);

        // A cursor outside every monitor selects the primary one.
        let (bounds, _) = choose_scope(&monitors, [-50, -50]).expect("scope");
        assert_eq!(bounds, monitors[0].rect);

        assert!(choose_scope(&[], [0, 0]).is_none());
    }

    /// Exercises the real desktop of the machine running the test, so it is opt-in:
    /// `cargo test -p omniview-desktop -- --ignored --nocapture desktop_probe`.
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "captures the live desktop"]
    fn desktop_probe_captures_a_consistent_frame() {
        use omniview_snapshot::payload::split_frame_payload;

        #[link(name = "user32")]
        extern "system" {
            fn SetThreadDpiAwarenessContext(context: isize) -> isize;
        }
        // The app is per-monitor DPI aware through its manifest; the test binary is not.
        const PER_MONITOR_AWARE_V2: isize = -4;
        unsafe {
            SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2);
        }

        let started = std::time::Instant::now();
        let captured = capture_desktop().expect("capture the desktop");
        let elapsed = started.elapsed();

        let frame = split_frame_payload(&captured.payload).expect("frame payload");
        let (width, height) = (frame.width, frame.height);
        assert_eq!(width as i32, captured.bounds.width());
        assert_eq!(height as i32, captured.bounds.height());
        assert!(frame.rgba.iter().any(|&byte| byte != 0 && byte != 255));

        let meta: serde_json::Value = serde_json::from_slice(frame.meta).expect("metadata JSON");
        let monitors = meta["monitors"].as_array().expect("monitors");
        assert!(!monitors.is_empty());
        let windows = meta["windows"].as_array().expect("windows");
        assert!(!windows.is_empty());
        fn count(nodes: &[serde_json::Value]) -> usize {
            nodes
                .iter()
                .map(|node| 1 + node["c"].as_array().map_or(0, |children| count(children)))
                .sum()
        }
        eprintln!(
            "probe: frame {width}x{height} at {:?}, {} monitor(s) {}, {} top-level / {} total windows, {} KiB metadata, {} ms",
            meta["origin"],
            monitors.len(),
            meta["monitors"],
            windows.len(),
            count(windows),
            serde_json::to_vec(&meta).map_or(0, |bytes| bytes.len() / 1024),
            elapsed.as_millis()
        );
    }
}
