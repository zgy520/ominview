//! Placement of the overlay window and of the mouse pointer.

use super::DesktopRect;
use omniview_core::AppError;
use std::ffi::c_void;

/// Largest pointer step accepted in one call; the UI asks for single pixels.
const MAX_NUDGE: i32 = 64;

/// Stretches the overlay window over `bounds`, above everything else. With `show` it is also
/// revealed and focused; otherwise it stays hidden until the UI has painted the frozen frame.
pub(crate) fn place_overlay(hwnd: *mut c_void, bounds: DesktopRect, show: bool) {
    #[cfg(target_os = "windows")]
    {
        win32::place_overlay(hwnd, bounds, show);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, bounds, show);
    }
}

/// Moves the mouse pointer by `(dx, dy)` pixels without leaving `bounds`.
pub(crate) fn nudge_cursor(dx: i32, dy: i32, bounds: DesktopRect) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::nudge_cursor(dx, dy, bounds)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (dx, dy, bounds);
        Err(AppError::internal(
            "moving the pointer is not implemented on this platform",
        ))
    }
}

/// Where the pointer lands: the step is capped and the result stays on a pixel of `bounds`.
pub(crate) fn nudged_position(cursor: [i32; 2], dx: i32, dy: i32, bounds: DesktopRect) -> [i32; 2] {
    let step = |delta: i32| delta.clamp(-MAX_NUDGE, MAX_NUDGE);
    let x = cursor[0].saturating_add(step(dx));
    let y = cursor[1].saturating_add(step(dy));
    if bounds.is_empty() {
        return [x, y];
    }
    [
        x.clamp(bounds.left, bounds.right - 1),
        y.clamp(bounds.top, bounds.bottom - 1),
    ]
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use std::ffi::c_int;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    const HWND_TOPMOST: isize = -1;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_HIDEWINDOW: u32 = 0x0080;
    /// Moving onto a monitor with another scaling makes the windowing toolkit resize the
    /// window once more to keep its logical size. Placing it again then sticks.
    const PLACE_ATTEMPTS: usize = 3;

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: c_int,
            y: c_int,
            cx: c_int,
            cy: c_int,
            flags: u32,
        ) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, rect: *mut DesktopRect) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
        fn GetCursorPos(point: *mut Point) -> i32;
        fn SetCursorPos(x: c_int, y: c_int) -> i32;
    }

    pub(super) fn place_overlay(hwnd: *mut c_void, bounds: DesktopRect, show: bool) {
        if hwnd.is_null() || bounds.is_empty() {
            return;
        }
        let flags = if show {
            SWP_SHOWWINDOW
        } else {
            SWP_NOACTIVATE | SWP_HIDEWINDOW
        };
        for _ in 0..PLACE_ATTEMPTS {
            let mut actual = DesktopRect::default();
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_TOPMOST as *mut c_void,
                    bounds.left,
                    bounds.top,
                    bounds.width(),
                    bounds.height(),
                    flags,
                );
                if GetWindowRect(hwnd, &mut actual) == 0 {
                    break;
                }
            }
            if actual == bounds {
                break;
            }
        }
        if show {
            unsafe {
                SetForegroundWindow(hwnd);
            }
        }
    }

    pub(super) fn nudge_cursor(dx: i32, dy: i32, bounds: DesktopRect) -> Result<(), AppError> {
        let mut point = Point { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut point) } == 0 {
            return Err(AppError::internal("GetCursorPos failed"));
        }
        let [x, y] = nudged_position([point.x, point.y], dx, dy, bounds);
        if unsafe { SetCursorPos(x, y) } == 0 {
            return Err(AppError::internal("SetCursorPos failed"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nudges_the_pointer_by_single_pixels_and_keeps_it_on_the_frame() {
        let frame = DesktopRect {
            left: 0,
            top: 0,
            right: 4480,
            bottom: 1440,
        };
        assert_eq!(nudged_position([2000, 700], 1, 0, frame), [2001, 700]);
        assert_eq!(nudged_position([2000, 700], 0, -1, frame), [2000, 699]);
        // The last pixel is right - 1 / bottom - 1: the edges are exclusive.
        assert_eq!(nudged_position([4479, 1439], 1, 1, frame), [4479, 1439]);
        assert_eq!(nudged_position([0, 0], -1, -1, frame), [0, 0]);
        // An oversized request is cut down to the largest step.
        assert_eq!(
            nudged_position([2000, 700], 5000, -5000, frame),
            [2064, 636]
        );
        // A frame left of the primary monitor has negative coordinates.
        let left_frame = DesktopRect {
            left: -2560,
            top: 0,
            right: 0,
            bottom: 1440,
        };
        assert_eq!(nudged_position([-2560, 10], -1, 0, left_frame), [-2560, 10]);
    }
}
