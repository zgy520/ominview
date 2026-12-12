//! Pinned images: a picture cut from the screen that stays on top in a small window of its own.
//!
//! The window is a native layered window, not a WebView: it is there at once and costs little
//! more than its pixels. What a pin looks like and how it zooms is decided in
//! `omniview_snapshot::pin`; this file only talks to the window system.

use omniview_core::AppError;
use serde::Deserialize;

/// The entries of a pin's menu in the user's language, as the UI sends them along. The shell
/// has no dictionary of its own.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS, serde::Serialize))]
#[cfg_attr(feature = "ipc-contract", ts(rename = "SnapshotPinMenuLabels"))]
#[serde(rename_all = "camelCase")]
pub(crate) struct PinLabels {
    pub(crate) copy: String,
    pub(crate) save_as: String,
    pub(crate) close: String,
    pub(crate) close_all: String,
    pub(crate) restore_size: String,
}

/// Where a pinned image goes and what its menu says: the JSON behind the bitmap of a request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS, serde::Serialize))]
#[cfg_attr(feature = "ipc-contract", ts(rename = "SnapshotPinPlacement"))]
pub(crate) struct PinRequest {
    /// The desktop pixel the image's top-left pixel lands on.
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) labels: PinLabels,
}

pub(crate) fn parse_pin_request(meta: &[u8]) -> Result<PinRequest, AppError> {
    serde_json::from_slice(meta)
        .map_err(|e| AppError::internal(format!("invalid pin request: {e}")))
}

/// What a pin does when its menu asks to save its picture (top-down RGBA of the given size).
type SavePicture = Box<dyn Fn(u32, u32, &[u8])>;

/// Shows a picture (top-down RGBA) as a pinned image. Must be called on the UI thread: a
/// window lives on the thread that creates it, and that thread has to pump its messages.
pub(crate) fn create_pin(
    app: &tauri::AppHandle,
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    request: PinRequest,
) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        let app = app.clone();
        let save: SavePicture =
            Box::new(move |width, height, rgba| save_with_dialog(&app, width, height, rgba));
        win32::create_pin_window(width, height, rgba, request, save).map(|_| ())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, width, height, rgba, request);
        Err(AppError::internal(
            "pinning to the screen is not implemented on this platform",
        ))
    }
}

/// Closes every pinned image. May be called from any thread.
pub(crate) fn close_all_pins() {
    #[cfg(target_os = "windows")]
    win32::close_all_pins();
}

/// Asks where to save a picture and writes it there as a PNG file. Returns at once; the
/// dialog and the writing happen in the background.
fn save_with_dialog(app: &tauri::AppHandle, width: u32, height: u32, rgba: &[u8]) {
    use tauri_plugin_dialog::DialogExt;

    let rgba = rgba.to_vec();
    app.dialog()
        .file()
        .set_file_name(super::default_file_name())
        .add_filter("PNG", &["png"])
        .save_file(move |picked| {
            let Some(path) = picked.and_then(|file| file.into_path().ok()) else {
                return;
            };
            if let Ok(png) = omniview_snapshot::png::encode_png_rgba(&rgba, width, height) {
                let _ = std::fs::write(path, png);
            }
        });
}

/// A press has to travel this far, in pixels, before it drags the pin.
const DRAG_THRESHOLD: i32 = 3;
/// What one notch of the wheel reports.
const WHEEL_NOTCH: i32 = 120;

/// Whole notches in what the wheel has reported so far, and what is left over for next time.
/// Precise wheels report a notch in several small parts.
fn wheel_notches(rest: i32, delta: i32) -> (i32, i32) {
    let total = rest.saturating_add(delta);
    (total / WHEEL_NOTCH, total % WHEEL_NOTCH)
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use crate::snapshot::write_rgba_to_clipboard;
    use omniview_snapshot::pin::{
        compose_pin, pin_hit_test, pin_resize_rect, pin_window_size, pin_zoom_by_notches, PinHit,
        PinResizeEdge, PIN_MARGIN,
    };
    use omniview_snapshot::scale::resize_rgba;
    use std::ffi::c_void;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::ptr::{null, null_mut};
    use std::sync::{Mutex, OnceLock};

    type Hwnd = *mut c_void;
    type WndProc = unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct Size {
        cx: i32,
        cy: i32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct BlendFunction {
        op: u8,
        flags: u8,
        source_constant_alpha: u8,
        alpha_format: u8,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        size: u32,
        width: i32,
        height: i32,
        planes: u16,
        bit_count: u16,
        compression: u32,
        size_image: u32,
        x_pels_per_meter: i32,
        y_pels_per_meter: i32,
        clr_used: u32,
        clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        header: BitmapInfoHeader,
        colors: [u32; 3],
    }

    #[repr(C)]
    struct WndClassExW {
        size: u32,
        style: u32,
        wnd_proc: Option<WndProc>,
        cls_extra: i32,
        wnd_extra: i32,
        instance: *mut c_void,
        icon: *mut c_void,
        cursor: *mut c_void,
        background: *mut c_void,
        menu_name: *const u16,
        class_name: *const u16,
        icon_small: *mut c_void,
    }

    const WS_POPUP: u32 = 0x8000_0000;
    const WS_EX_TOPMOST: u32 = 0x0000_0008;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const CS_DBLCLKS: u32 = 0x0008;
    const SW_SHOWNOACTIVATE: i32 = 4;
    const GWLP_USERDATA: i32 = -21;
    const IDC_ARROW: usize = 32512;
    const IDC_SIZENWSE: usize = 32642;
    const IDC_SIZENESW: usize = 32643;
    const IDC_SIZEWE: usize = 32644;
    const IDC_SIZENS: usize = 32645;

    const WM_CLOSE: u32 = 0x0010;
    const WM_SETCURSOR: u32 = 0x0020;
    const WM_NCDESTROY: u32 = 0x0082;
    const WM_KEYDOWN: u32 = 0x0100;
    const WM_MOUSEMOVE: u32 = 0x0200;
    const WM_LBUTTONDOWN: u32 = 0x0201;
    const WM_LBUTTONUP: u32 = 0x0202;
    const WM_LBUTTONDBLCLK: u32 = 0x0203;
    const WM_RBUTTONUP: u32 = 0x0205;
    const WM_MOUSEWHEEL: u32 = 0x020A;
    const WM_CAPTURECHANGED: u32 = 0x0215;
    const HTCLIENT: usize = 1;
    const VK_ESCAPE: usize = 0x1B;

    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const ULW_ALPHA: u32 = 0x0002;
    const AC_SRC_OVER: u8 = 0;
    const AC_SRC_ALPHA: u8 = 1;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;
    const MF_STRING: u32 = 0;
    const TPM_RIGHTBUTTON: u32 = 0x0002;
    const TPM_RETURNCMD: u32 = 0x0100;

    const MENU_COPY: usize = 1;
    const MENU_SAVE_AS: usize = 2;
    const MENU_CLOSE: usize = 3;
    const MENU_CLOSE_ALL: usize = 4;
    const MENU_RESTORE_SIZE: usize = 5;

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassExW(class: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            ex_style: u32,
            class_name: *const u16,
            window_name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: Hwnd,
            menu: *mut c_void,
            instance: *mut c_void,
            param: *mut c_void,
        ) -> Hwnd;
        fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn DestroyWindow(hwnd: Hwnd) -> i32;
        fn ShowWindow(hwnd: Hwnd, cmd: i32) -> i32;
        fn IsWindow(hwnd: Hwnd) -> i32;
        #[cfg(target_pointer_width = "64")]
        fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, value: isize) -> isize;
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
        #[cfg(target_pointer_width = "32")]
        #[link_name = "SetWindowLongW"]
        fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, value: isize) -> isize;
        #[cfg(target_pointer_width = "32")]
        #[link_name = "GetWindowLongW"]
        fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> i32;
        fn SetWindowPos(
            hwnd: Hwnd,
            insert_after: Hwnd,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn GetCursorPos(point: *mut Point) -> i32;
        fn SetCapture(hwnd: Hwnd) -> Hwnd;
        fn ReleaseCapture() -> i32;
        fn LoadCursorW(instance: *mut c_void, name: *const u16) -> *mut c_void;
        fn SetCursor(cursor: *mut c_void) -> *mut c_void;
        fn UpdateLayeredWindow(
            hwnd: Hwnd,
            hdc_dst: *mut c_void,
            dst: *const Point,
            size: *const Size,
            hdc_src: *mut c_void,
            src: *const Point,
            color_key: u32,
            blend: *const BlendFunction,
            flags: u32,
        ) -> i32;
        fn GetDC(hwnd: Hwnd) -> *mut c_void;
        fn ReleaseDC(hwnd: Hwnd, hdc: *mut c_void) -> i32;
        fn CreatePopupMenu() -> *mut c_void;
        fn AppendMenuW(menu: *mut c_void, flags: u32, id: usize, text: *const u16) -> i32;
        fn TrackPopupMenu(
            menu: *mut c_void,
            flags: u32,
            x: i32,
            y: i32,
            reserved: i32,
            hwnd: Hwnd,
            rect: *const c_void,
        ) -> i32;
        fn DestroyMenu(menu: *mut c_void) -> i32;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
        fn PostMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        fn DeleteDC(hdc: *mut c_void) -> i32;
        fn CreateDIBSection(
            hdc: *mut c_void,
            info: *const BitmapInfo,
            usage: u32,
            bits: *mut *mut c_void,
            section: *mut c_void,
            offset: u32,
        ) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, object: *mut c_void) -> *mut c_void;
        fn DeleteObject(object: *mut c_void) -> i32;
    }

    /// A press on a pin that either moves it or scales it from an edge or corner.
    #[derive(Clone, Copy)]
    enum Drag {
        Move {
            /// Where the pointer and the window were when the button went down, in desktop pixels.
            cursor: Point,
            window: Point,
            moved: bool,
        },
        Resize {
            edge: PinResizeEdge,
            cursor: Point,
            window: Point,
            width: u32,
            height: u32,
        },
    }

    /// What a pin's window keeps: the picture as it was pinned and its current display size.
    struct Pin {
        /// Top-down RGBA.
        rgba: Vec<u8>,
        width: u32,
        height: u32,
        display_width: u32,
        display_height: u32,
        wheel_rest: i32,
        labels: PinLabels,
        save: SavePicture,
        drag: Option<Drag>,
    }

    /// The windows of the open pins, so that all of them can be closed at once.
    static PINS: Mutex<Vec<isize>> = Mutex::new(Vec::new());
    static CLASS: OnceLock<Option<Vec<u16>>> = OnceLock::new();

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The window class of pins, registered on first use.
    fn class_name() -> Result<&'static [u16], AppError> {
        CLASS
            .get_or_init(|| {
                // Not a text for users: the name of a window class.
                let name = wide("OmniViewPinnedImage");
                let class = WndClassExW {
                    size: std::mem::size_of::<WndClassExW>() as u32,
                    style: CS_DBLCLKS,
                    wnd_proc: Some(pin_wnd_proc),
                    cls_extra: 0,
                    wnd_extra: 0,
                    instance: unsafe { GetModuleHandleW(null()) },
                    icon: null_mut(),
                    cursor: unsafe { LoadCursorW(null_mut(), IDC_ARROW as *const u16) },
                    background: null_mut(),
                    menu_name: null(),
                    class_name: name.as_ptr(),
                    icon_small: null_mut(),
                };
                (unsafe { RegisterClassExW(&class) } != 0).then_some(name)
            })
            .as_deref()
            .ok_or_else(|| AppError::internal("RegisterClassExW failed for pinned images"))
    }

    struct ScreenDc(*mut c_void);
    impl Drop for ScreenDc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    ReleaseDC(null_mut(), self.0);
                }
            }
        }
    }

    struct MemDc(*mut c_void);
    impl Drop for MemDc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteDC(self.0);
                }
            }
        }
    }

    struct Bitmap(*mut c_void);
    impl Drop for Bitmap {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteObject(self.0);
                }
            }
        }
    }

    /// Paints the pin at its current size, its window's top-left corner at `(x, y)`.
    fn present(hwnd: Hwnd, pin: &Pin, x: i32, y: i32) -> Result<(), AppError> {
        let (width, height) = (pin.display_width, pin.display_height);
        let frame = if (width, height) == (pin.width, pin.height) {
            compose_pin(&pin.rgba, width, height)?
        } else {
            let scaled = resize_rgba(&pin.rgba, pin.width, pin.height, width, height)?;
            compose_pin(&scaled, width, height)?
        };
        let (Ok(frame_w), Ok(frame_h)) = (i32::try_from(frame.width), i32::try_from(frame.height))
        else {
            return Err(AppError::internal("pin window too large"));
        };

        let screen = ScreenDc(unsafe { GetDC(null_mut()) });
        if screen.0.is_null() {
            return Err(AppError::internal("GetDC failed"));
        }
        let mem = MemDc(unsafe { CreateCompatibleDC(screen.0) });
        if mem.0.is_null() {
            return Err(AppError::internal("CreateCompatibleDC failed"));
        }
        let info = BitmapInfo {
            header: BitmapInfoHeader {
                size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                width: frame_w,
                // Negative: the rows run top-down.
                height: -frame_h,
                planes: 1,
                bit_count: 32,
                compression: BI_RGB,
                size_image: 0,
                x_pels_per_meter: 0,
                y_pels_per_meter: 0,
                clr_used: 0,
                clr_important: 0,
            },
            colors: [0; 3],
        };
        let mut bits: *mut c_void = null_mut();
        let bitmap = Bitmap(unsafe {
            CreateDIBSection(mem.0, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0)
        });
        if bitmap.0.is_null() || bits.is_null() {
            return Err(AppError::internal("CreateDIBSection failed"));
        }
        // The section holds exactly width x height pixels of four bytes, as the frame does.
        unsafe {
            std::ptr::copy_nonoverlapping(frame.bgra.as_ptr(), bits.cast::<u8>(), frame.bgra.len());
        }
        let previous = unsafe { SelectObject(mem.0, bitmap.0) };
        let dst = Point { x, y };
        let size = Size {
            cx: frame_w,
            cy: frame_h,
        };
        let src = Point { x: 0, y: 0 };
        let blend = BlendFunction {
            op: AC_SRC_OVER,
            flags: 0,
            source_constant_alpha: 255,
            alpha_format: AC_SRC_ALPHA,
        };
        let updated = unsafe {
            UpdateLayeredWindow(
                hwnd, screen.0, &dst, &size, mem.0, &src, 0, &blend, ULW_ALPHA,
            )
        };
        unsafe {
            SelectObject(mem.0, previous);
        }
        if updated == 0 {
            return Err(AppError::internal("UpdateLayeredWindow failed"));
        }
        Ok(())
    }

    /// Creates the window of a pinned image on the calling thread and shows it.
    pub(super) fn create_pin_window(
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        request: PinRequest,
        save: SavePicture,
    ) -> Result<Hwnd, AppError> {
        let class = class_name()?;
        let (win_w, win_h) = pin_window_size(width, height);
        let (Ok(win_w), Ok(win_h)) = (i32::try_from(win_w), i32::try_from(win_h)) else {
            return Err(AppError::internal("pin window too large"));
        };
        // The image lies exactly over what it was cut from; its frame lies around that.
        let margin = PIN_MARGIN as i32;
        let x = request.x.saturating_sub(margin);
        let y = request.y.saturating_sub(margin);
        let pin = Box::new(Pin {
            rgba,
            width,
            height,
            display_width: width,
            display_height: height,
            wheel_rest: 0,
            labels: request.labels,
            save,
            drag: None,
        });

        let title = [0u16];
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                class.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                x,
                y,
                win_w,
                win_h,
                null_mut(),
                null_mut(),
                GetModuleHandleW(null()),
                null_mut(),
            )
        };
        if hwnd.is_null() {
            return Err(AppError::internal(
                "CreateWindowExW failed for a pinned image",
            ));
        }
        if let Err(err) = present(hwnd, &pin, x, y) {
            // The window does not own the picture yet: it is dropped here.
            unsafe {
                DestroyWindow(hwnd);
            }
            return Err(err);
        }
        // From here on the window owns the picture; it frees it when it is destroyed.
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, Box::into_raw(pin) as isize);
        }
        PINS.lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(hwnd as isize);
        // Shown without taking the keyboard from whatever the user works in.
        unsafe {
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        Ok(hwnd)
    }

    pub(super) fn close_all_pins() {
        let open: Vec<isize> = PINS.lock().unwrap_or_else(|p| p.into_inner()).clone();
        for hwnd in open {
            // Posted, not sent: each window is destroyed by the thread that owns it.
            unsafe {
                PostMessageW(hwnd as Hwnd, WM_CLOSE, 0, 0);
            }
        }
    }

    fn forget(hwnd: Hwnd) {
        PINS.lock()
            .unwrap_or_else(|p| p.into_inner())
            .retain(|&open| open != hwnd as isize);
    }

    /// The point of the window's client area a mouse message carries.
    fn client_point(lparam: isize) -> (i32, i32) {
        let x = (lparam & 0xFFFF) as u16 as i16;
        let y = ((lparam >> 16) & 0xFFFF) as u16 as i16;
        (i32::from(x), i32::from(y))
    }

    fn cursor_position() -> Option<Point> {
        let mut point = Point::default();
        (unsafe { GetCursorPos(&mut point) } != 0).then_some(point)
    }

    fn window_origin(hwnd: Hwnd) -> Option<Point> {
        let mut rect = Rect::default();
        (unsafe { GetWindowRect(hwnd, &mut rect) } != 0).then_some(Point {
            x: rect.left,
            y: rect.top,
        })
    }

    /// The pin a window shows, or null while the window is being created or torn down.
    unsafe fn pin_of(hwnd: Hwnd) -> *mut Pin {
        GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Pin
    }

    fn resize_cursor_id(edge: PinResizeEdge) -> usize {
        match edge {
            PinResizeEdge::NorthWest | PinResizeEdge::SouthEast => IDC_SIZENWSE,
            PinResizeEdge::NorthEast | PinResizeEdge::SouthWest => IDC_SIZENESW,
            PinResizeEdge::West | PinResizeEdge::East => IDC_SIZEWE,
            PinResizeEdge::North | PinResizeEdge::South => IDC_SIZENS,
        }
    }

    /// Paints the pin again where it is, after its size changed.
    unsafe fn repaint(hwnd: Hwnd, pin: *const Pin) -> bool {
        match window_origin(hwnd) {
            Some(origin) => present(hwnd, &*pin, origin.x, origin.y).is_ok(),
            None => false,
        }
    }

    unsafe fn show_menu(hwnd: Hwnd) {
        let pin = pin_of(hwnd);
        if pin.is_null() {
            return;
        }
        let Some(at) = cursor_position() else {
            return;
        };
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        {
            let labels = &(*pin).labels;
            for (id, label) in [
                (MENU_COPY, &labels.copy),
                (MENU_SAVE_AS, &labels.save_as),
                (MENU_CLOSE, &labels.close),
                (MENU_CLOSE_ALL, &labels.close_all),
                (MENU_RESTORE_SIZE, &labels.restore_size),
            ] {
                let text = wide(label);
                AppendMenuW(menu, MF_STRING, id, text.as_ptr());
            }
        }
        // A popup menu only goes away on a click elsewhere when its window is in front.
        SetForegroundWindow(hwnd);
        let chosen = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            at.x,
            at.y,
            0,
            hwnd,
            null(),
        );
        DestroyMenu(menu);
        // The menu ran its own message loop: the pin may have been closed meanwhile.
        if IsWindow(hwnd) == 0 {
            return;
        }
        let pin = pin_of(hwnd);
        if pin.is_null() {
            return;
        }
        match usize::try_from(chosen).unwrap_or(0) {
            MENU_COPY => {
                let _ = write_rgba_to_clipboard((*pin).width, (*pin).height, &(*pin).rgba);
            }
            MENU_SAVE_AS => ((*pin).save)((*pin).width, (*pin).height, &(*pin).rgba),
            MENU_CLOSE => {
                DestroyWindow(hwnd);
            }
            MENU_CLOSE_ALL => close_all_pins(),
            MENU_RESTORE_SIZE => {
                let before = ((*pin).display_width, (*pin).display_height);
                let orig = ((*pin).width, (*pin).height);
                if before != orig {
                    (*pin).display_width = orig.0;
                    (*pin).display_height = orig.1;
                    if !repaint(hwnd, pin) {
                        (*pin).display_width = before.0;
                        (*pin).display_height = before.1;
                    }
                }
            }
            _ => {}
        }
    }

    /// Deals with a message of a pin's window; `None` leaves it to the system.
    unsafe fn handle(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> Option<isize> {
        if msg == WM_NCDESTROY {
            let pin = pin_of(hwnd);
            if !pin.is_null() {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                drop(Box::from_raw(pin));
            }
            forget(hwnd);
            return None;
        }
        let pin = pin_of(hwnd);
        if pin.is_null() {
            return None;
        }
        // The pin is reached through the pointer for one field at a time: several of the calls
        // below make the system send further messages to this window before they return.
        match msg {
            WM_SETCURSOR => {
                if (lparam & 0xFFFF) as usize != HTCLIENT {
                    return None;
                }
                let cursor_id = match (*pin).drag {
                    Some(Drag::Resize { edge, .. }) => resize_cursor_id(edge),
                    _ => {
                        if let (Some(cursor), Some(origin)) =
                            (cursor_position(), window_origin(hwnd))
                        {
                            match pin_hit_test(
                                cursor.x.saturating_sub(origin.x),
                                cursor.y.saturating_sub(origin.y),
                                (*pin).display_width,
                                (*pin).display_height,
                            ) {
                                PinHit::Resize(edge) => resize_cursor_id(edge),
                                PinHit::Image | PinHit::Outside => IDC_ARROW,
                            }
                        } else {
                            IDC_ARROW
                        }
                    }
                };
                SetCursor(LoadCursorW(null_mut(), cursor_id as *const u16));
                Some(1)
            }
            WM_LBUTTONDOWN => {
                let (x, y) = client_point(lparam);
                if let (Some(cursor), Some(window)) = (cursor_position(), window_origin(hwnd)) {
                    let hit = pin_hit_test(x, y, (*pin).display_width, (*pin).display_height);
                    (*pin).drag = Some(match hit {
                        PinHit::Resize(edge) => Drag::Resize {
                            edge,
                            cursor,
                            window,
                            width: (*pin).display_width,
                            height: (*pin).display_height,
                        },
                        PinHit::Image | PinHit::Outside => Drag::Move {
                            cursor,
                            window,
                            moved: false,
                        },
                    });
                    SetCapture(hwnd);
                }
                Some(0)
            }
            WM_LBUTTONDBLCLK => {
                (*pin).drag = None;
                ReleaseCapture();
                DestroyWindow(hwnd);
                Some(0)
            }
            WM_MOUSEMOVE => {
                let Some(drag) = (*pin).drag else {
                    return Some(0);
                };
                let Some(cursor) = cursor_position() else {
                    return Some(0);
                };
                match drag {
                    Drag::Move {
                        cursor: start,
                        window,
                        moved,
                    } => {
                        let dx = cursor.x.saturating_sub(start.x);
                        let dy = cursor.y.saturating_sub(start.y);
                        if !moved && dx.abs().max(dy.abs()) < DRAG_THRESHOLD {
                            return Some(0);
                        }
                        (*pin).drag = Some(Drag::Move {
                            cursor: start,
                            window,
                            moved: true,
                        });
                        SetWindowPos(
                            hwnd,
                            null_mut(),
                            window.x.saturating_add(dx),
                            window.y.saturating_add(dy),
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                        );
                    }
                    Drag::Resize {
                        edge,
                        cursor: start,
                        window,
                        width: start_w,
                        height: start_h,
                    } => {
                        let dx = cursor.x.saturating_sub(start.x);
                        let dy = cursor.y.saturating_sub(start.y);
                        let (new_x, new_y, new_w, new_h) = pin_resize_rect(
                            (*pin).width,
                            (*pin).height,
                            window.x,
                            window.y,
                            start_w,
                            start_h,
                            edge,
                            dx,
                            dy,
                        );
                        let before = ((*pin).display_width, (*pin).display_height);
                        if (new_w, new_h) != before {
                            (*pin).display_width = new_w;
                            (*pin).display_height = new_h;
                            if present(hwnd, &*pin, new_x, new_y).is_err() {
                                (*pin).display_width = before.0;
                                (*pin).display_height = before.1;
                            }
                        }
                    }
                }
                Some(0)
            }
            WM_LBUTTONUP => {
                (*pin).drag = None;
                ReleaseCapture();
                Some(0)
            }
            WM_CAPTURECHANGED => {
                (*pin).drag = None;
                None
            }
            WM_MOUSEWHEEL => {
                let delta = i32::from(((wparam >> 16) & 0xFFFF) as u16 as i16);
                let (notches, rest) = wheel_notches((*pin).wheel_rest, delta);
                (*pin).wheel_rest = rest;
                let before = ((*pin).display_width, (*pin).display_height);
                let after =
                    pin_zoom_by_notches((*pin).width, (*pin).height, before.0, before.1, notches);
                if after != before {
                    (*pin).display_width = after.0;
                    (*pin).display_height = after.1;
                    if !repaint(hwnd, pin) {
                        (*pin).display_width = before.0;
                        (*pin).display_height = before.1;
                    }
                }
                Some(0)
            }
            WM_RBUTTONUP => {
                show_menu(hwnd);
                Some(0)
            }
            WM_KEYDOWN if wparam == VK_ESCAPE => {
                DestroyWindow(hwnd);
                Some(0)
            }
            _ => None,
        }
    }

    unsafe extern "system" fn pin_wnd_proc(
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        // A panic must not travel into the system's code that called us.
        let handled = catch_unwind(AssertUnwindSafe(|| unsafe {
            handle(hwnd, msg, wparam, lparam)
        }));
        match handled {
            Ok(Some(result)) => result,
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    #[cfg(test)]
    mod probe {
        use super::*;
        use std::cell::Cell;
        use std::rc::Rc;

        #[repr(C)]
        struct Msg {
            hwnd: Hwnd,
            message: u32,
            wparam: usize,
            lparam: isize,
            time: u32,
            point: Point,
            private: u32,
        }

        const PM_REMOVE: u32 = 0x0001;
        const PER_MONITOR_AWARE_V2: isize = -4;

        #[link(name = "user32")]
        extern "system" {
            fn SendMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
            fn PeekMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32, remove: u32) -> i32;
            fn DispatchMessageW(msg: *const Msg) -> isize;
            fn SetThreadDpiAwarenessContext(context: isize) -> isize;
            fn PrintWindow(hwnd: Hwnd, hdc: *mut c_void, flags: u32) -> i32;
        }

        #[link(name = "gdi32")]
        extern "system" {
            fn GetPixel(hdc: *mut c_void, x: i32, y: i32) -> u32;
            fn CreateCompatibleBitmap(hdc: *mut c_void, width: i32, height: i32) -> *mut c_void;
        }

        /// Asks the system for the window's whole content, layered windows included.
        const PW_RENDERFULLCONTENT: u32 = 0x0002;

        /// Colors of points of a window, as `[r, g, b]`, taken from what the system renders for
        /// it. This works whatever lies in front of the window, even a locked screen.
        fn window_pixels(
            hwnd: Hwnd,
            width: i32,
            height: i32,
            points: &[(i32, i32)],
        ) -> Vec<[u8; 3]> {
            let screen = ScreenDc(unsafe { GetDC(null_mut()) });
            let mem = MemDc(unsafe { CreateCompatibleDC(screen.0) });
            let bitmap = Bitmap(unsafe { CreateCompatibleBitmap(screen.0, width, height) });
            unsafe {
                let previous = SelectObject(mem.0, bitmap.0);
                assert_ne!(PrintWindow(hwnd, mem.0, PW_RENDERFULLCONTENT), 0);
                let colors = points
                    .iter()
                    .map(|&(x, y)| {
                        let color = GetPixel(mem.0, x, y);
                        [color as u8, (color >> 8) as u8, (color >> 16) as u8]
                    })
                    .collect();
                SelectObject(mem.0, previous);
                colors
            }
        }

        fn window_rect(hwnd: Hwnd) -> [i32; 4] {
            let mut rect = Rect::default();
            unsafe {
                GetWindowRect(hwnd, &mut rect);
            }
            [rect.left, rect.top, rect.right, rect.bottom]
        }

        fn is_open(hwnd: Hwnd) -> bool {
            unsafe { IsWindow(hwnd) != 0 }
        }

        fn is_listed(hwnd: Hwnd) -> bool {
            PINS.lock()
                .unwrap_or_else(|p| p.into_inner())
                .contains(&(hwnd as isize))
        }

        /// One turn of the wheel over the pin, as the system reports it.
        fn wheel(hwnd: Hwnd, delta: i16) {
            let wparam = usize::from(delta as u16) << 16;
            unsafe {
                SendMessageW(hwnd, WM_MOUSEWHEEL, wparam, 0);
            }
        }

        /// Lets the windows of this thread work off what was posted to them.
        fn pump(for_ms: u64) {
            let until = std::time::Instant::now() + std::time::Duration::from_millis(for_ms);
            let mut msg = std::mem::MaybeUninit::<Msg>::zeroed();
            while std::time::Instant::now() < until {
                unsafe {
                    while PeekMessageW(msg.as_mut_ptr(), null_mut(), 0, 0, PM_REMOVE) != 0 {
                        DispatchMessageW(msg.as_ptr());
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }

        fn picture(width: u32, height: u32) -> Vec<u8> {
            (0..height)
                .flat_map(|y| {
                    (0..width).flat_map(move |x| [(x * 2) as u8, (y * 3) as u8, 160, 255])
                })
                .collect()
        }

        fn request(x: i32, y: i32) -> PinRequest {
            // Not shown: the probe never opens the menu.
            let label = || String::from("-");
            PinRequest {
                x,
                y,
                labels: PinLabels {
                    copy: label(),
                    save_as: label(),
                    close: label(),
                    close_all: label(),
                    restore_size: label(),
                },
            }
        }

        fn pin_at(x: i32, y: i32, saved: &Rc<Cell<u32>>) -> Hwnd {
            let saved = Rc::clone(saved);
            let save: SavePicture = Box::new(move |_, _, _| saved.set(saved.get() + 1));
            create_pin_window(120, 80, picture(120, 80), request(x, y), save).expect("create a pin")
        }

        /// Shows real windows on the desktop of the machine running the test for a moment, so it
        /// is opt-in: `cargo test -p omniview-desktop -- --ignored --nocapture pin_probe`.
        /// It sends no input: the windows are told what the mouse and the keyboard would do.
        #[test]
        #[ignore = "shows windows on the live desktop"]
        fn pin_probe_shows_zooms_and_closes_pinned_images() {
            // The app is per-monitor DPI aware through its manifest; the test binary is not.
            unsafe {
                SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2);
            }
            let saved = Rc::new(Cell::new(0));

            // The image lands on (60, 60); its frame reaches six pixels further on every side.
            let pin = pin_at(60, 60, &saved);
            assert!(is_open(pin) && is_listed(pin));
            assert_eq!(window_rect(pin), [54, 54, 186, 146]);

            // What the screen shows there: the picture's own pixels where it was pinned, and
            // the close button 19.5 pixels in from its top right corner.
            pump(150);
            // What the window holds, as the system renders it (translucent pixels over black):
            // the frame, the picture's own pixels, and the tint on its edge (no close icon).
            assert_eq!(
                window_pixels(
                    pin,
                    132,
                    92,
                    &[(0, 46), (5, 46), (6, 46), (16, 16), (46, 66)]
                ),
                vec![
                    [0x07, 0x07, 0x0A],
                    [0x5E, 0x5E, 0x85],
                    [43, 133, 180],
                    [20, 30, 160],
                    [80, 180, 160],
                ]
            );
            assert_eq!(
                window_pixels(pin, 132, 92, &[(106, 19), (106, 25)]),
                vec![[200, 39, 160], [200, 57, 160]]
            );

            // A notch up: 80 high becomes 120, the width follows, the corner stays.
            wheel(pin, 120);
            assert_eq!(window_rect(pin), [54, 54, 246, 186]);
            // The picture is stretched with it: one and a half times as large, its pixel
            // (91, 61) now shows what lay at (60.5, 40.5).
            pump(50);
            let stretched = window_pixels(pin, 192, 132, &[(97, 67)])[0];
            assert_eq!((stretched[0], stretched[2]), (121, 160));
            assert!((121..=122).contains(&stretched[1]));
            // Two notches down: 40 high. A third would leave nothing and is refused.
            wheel(pin, -120);
            wheel(pin, -120);
            assert_eq!(window_rect(pin), [54, 54, 126, 106]);
            wheel(pin, -120);
            assert_eq!(window_rect(pin), [54, 54, 126, 106]);
            // A precise wheel reports a notch in parts.
            wheel(pin, 60);
            assert_eq!(window_rect(pin), [54, 54, 126, 106]);
            wheel(pin, 60);
            assert_eq!(window_rect(pin), [54, 54, 186, 146]);

            // Esc closes the pin that has the keyboard, and frees what it held.
            unsafe {
                SendMessageW(pin, WM_KEYDOWN, VK_ESCAPE, 0);
            }
            assert!(!is_open(pin) && !is_listed(pin));

            // A single click anywhere on the pin keeps it open; a double-click closes it.
            let pin = pin_at(60, 60, &saved);
            let at = |x: isize, y: isize| (y << 16) | x;
            unsafe {
                SendMessageW(pin, WM_LBUTTONDOWN, 0, at(40, 40));
                SendMessageW(pin, WM_LBUTTONUP, 0, at(40, 40));
            }
            assert!(is_open(pin));
            unsafe {
                SendMessageW(pin, WM_LBUTTONDBLCLK, 0, at(40, 40));
            }
            assert!(!is_open(pin) && !is_listed(pin));

            // Closing all: every pin goes once its thread has worked off the request.
            let first = pin_at(60, 60, &saved);
            let second = pin_at(260, 60, &saved);
            close_all_pins();
            pump(200);
            assert!(!is_open(first) && !is_open(second));
            assert!(!is_listed(first) && !is_listed(second));
            assert_eq!(saved.get(), 0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_where_a_pin_goes_and_what_its_menu_says() {
        let meta = r#"{"x":-1860,"y":120,"labels":{"copy":"复制","saveAs":"另存为...","close":"关闭","closeAll":"关闭全部","restoreSize":"恢复原始尺寸"}}"#;
        let request = parse_pin_request(meta.as_bytes()).expect("parse");
        assert_eq!((request.x, request.y), (-1860, 120));
        assert_eq!(request.labels.copy, "复制");
        assert_eq!(request.labels.save_as, "另存为...");
        assert_eq!(request.labels.close, "关闭");
        assert_eq!(request.labels.close_all, "关闭全部");
        assert_eq!(request.labels.restore_size, "恢复原始尺寸");

        // A request without its place or its labels is refused.
        assert!(parse_pin_request(br#"{"x":1,"labels":{}}"#).is_err());
        assert!(parse_pin_request(br#"{"x":1,"y":2}"#).is_err());
        assert!(parse_pin_request(b"").is_err());
    }

    #[test]
    fn counts_whole_notches_of_the_wheel_and_keeps_the_rest() {
        assert_eq!(wheel_notches(0, 120), (1, 0));
        assert_eq!(wheel_notches(0, -240), (-2, 0));
        // A precise wheel reports a notch in parts.
        assert_eq!(wheel_notches(0, 40), (0, 40));
        assert_eq!(wheel_notches(40, 40), (0, 80));
        assert_eq!(wheel_notches(80, 40), (1, 0));
        assert_eq!(wheel_notches(-90, -40), (-1, -10));
        // Turning back takes the leftover away again.
        assert_eq!(wheel_notches(80, -80), (0, 0));
    }

    #[test]
    fn zooms_a_pin_notch_by_notch_as_far_as_its_size_allows() {
        use omniview_snapshot::pin::pin_zoom_by_notches;

        // 650 x 260: five notches smaller is 150 x 60, a sixth is refused.
        assert_eq!(pin_zoom_by_notches(650, 260, 650, 260, -1), (550, 220));
        assert_eq!(pin_zoom_by_notches(650, 260, 650, 260, -9), (150, 60));
        assert_eq!(pin_zoom_by_notches(650, 260, 150, 60, -1), (150, 60));
        assert_eq!(pin_zoom_by_notches(650, 260, 150, 60, 2), (350, 140));
        // Larger up to five times the original height: 26 notches (3250 x 1300).
        assert_eq!(pin_zoom_by_notches(650, 260, 650, 260, 3), (950, 380));
        assert_eq!(pin_zoom_by_notches(650, 260, 2650, 1060, 100), (3250, 1300));
        assert_eq!(pin_zoom_by_notches(650, 260, 1350, 540, 0), (1350, 540));
    }
}
