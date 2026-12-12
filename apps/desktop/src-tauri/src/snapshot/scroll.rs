//! Scrolling capture, the platform side: the hole in the overlay window through which the
//! selected area shows and can be scrolled, the looks at that area, the notches of the wheel,
//! and the thread that keeps a capture going. What happens when is decided in
//! `omniview_snapshot::scroll`; how frames become one picture in `omniview_snapshot::stitch`.

use super::DesktopRect;
use crate::state::SNAPSHOT_OVERLAY_LABEL;
use omniview_core::AppError;
use omniview_snapshot::scroll::{ScrollCapture, ScrollState};
use serde::Serialize;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::Emitter;

/// Sent to the overlay window whenever the picture grows or the capture starts or stops.
pub(crate) const SCROLL_PROGRESS_EVENT: &str = "omniview://snapshot-scroll-progress";

/// How often the worker asks the capture whether anything is due.
const STEP: Duration = Duration::from_millis(25);
/// How long the UI thread may take for a change to the overlay window.
const UI_THREAD_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub(crate) enum ScrollPhase {
    Running,
    Paused,
    AtEnd,
    Full,
}

/// What the UI is told about a scrolling capture.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
pub(crate) struct ScrollProgress {
    pub(crate) state: ScrollPhase,
    /// The wheel cannot be turned for the window in the area: the user scrolls it by hand.
    pub(crate) manual: bool,
    /// Size of the picture so far; the height is 0 before the first look.
    pub(crate) width: u32,
    pub(crate) height: u32,
    /// Counts up with every change.
    pub(crate) revision: u64,
}

fn progress_of(capture: &ScrollCapture) -> ScrollProgress {
    ScrollProgress {
        state: match capture.state() {
            ScrollState::Running => ScrollPhase::Running,
            ScrollState::Paused => ScrollPhase::Paused,
            ScrollState::AtEnd => ScrollPhase::AtEnd,
            ScrollState::Full => ScrollPhase::Full,
        },
        manual: capture.manual(),
        width: capture.width(),
        height: capture.height(),
        revision: capture.revision(),
    }
}

/// What a scrolling capture needs of the desktop.
pub(crate) trait ScrollDesk: Send + Sync + 'static {
    /// Copies the screen area into `pixels` as top-down RGBA.
    fn look(&self, area: DesktopRect, pixels: &mut [u8]) -> Result<(), AppError>;
    /// Whether the mouse pointer is over the area.
    fn pointer_inside(&self, area: DesktopRect) -> bool;
    /// Turns the wheel one notch down, as the user would.
    fn wheel_down(&self);
}

/// The desktop of this machine.
pub(crate) struct LiveDesk;

impl ScrollDesk for LiveDesk {
    fn look(&self, area: DesktopRect, pixels: &mut [u8]) -> Result<(), AppError> {
        super::capture::capture_area(area, pixels)
    }

    fn pointer_inside(&self, area: DesktopRect) -> bool {
        #[cfg(target_os = "windows")]
        {
            win32::pointer_inside(area)
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = area;
            false
        }
    }

    fn wheel_down(&self) {
        #[cfg(target_os = "windows")]
        win32::wheel_down();
    }
}

type Notify = Box<dyn Fn(ScrollProgress) + Send + Sync>;

struct OverlayDesk {
    controls: Option<DesktopRect>,
}

impl ScrollDesk for OverlayDesk {
    fn look(&self, area: DesktopRect, pixels: &mut [u8]) -> Result<(), AppError> {
        LiveDesk.look(area, pixels)
    }
    fn pointer_inside(&self, area: DesktopRect) -> bool {
        LiveDesk.pointer_inside(area) && !self.controls.is_some_and(|r| LiveDesk.pointer_inside(r))
    }
    fn wheel_down(&self) {
        LiveDesk.wheel_down();
    }
}

struct Shared {
    /// The captured area, in desktop pixels.
    area: DesktopRect,
    desk: Box<dyn ScrollDesk>,
    /// `None` once the picture has been taken out.
    capture: Mutex<Option<ScrollCapture>>,
    stop: AtomicBool,
    clock: Instant,
    notify: Notify,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Option<ScrollCapture>> {
        self.capture.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn now(&self) -> u64 {
        u64::try_from(self.clock.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

/// A scrolling capture of a desktop area and the thread that keeps it going. Created stopped;
/// dropping it ends the thread.
pub(crate) struct ScrollSession {
    shared: Arc<Shared>,
    worker: Option<JoinHandle<()>>,
}

fn work(shared: &Shared) {
    while !shared.stop.load(Ordering::SeqCst) {
        std::thread::sleep(STEP);
        let mut guard = shared.lock();
        let Some(capture) = guard.as_mut() else {
            break;
        };
        if capture.state() != ScrollState::Running {
            continue;
        }
        let inside = shared.desk.pointer_inside(shared.area);
        let step = capture.step(shared.now(), inside, |pixels| {
            shared.desk.look(shared.area, pixels)
        });
        // A stop or pause must not return while a previously decided notch is still pending.
        if step.as_ref().is_ok_and(|s| s.wheel)
            && !shared.stop.load(Ordering::SeqCst)
            && shared.desk.pointer_inside(shared.area)
        {
            shared.desk.wheel_down();
        }
        let progress = progress_of(capture);
        drop(guard);
        // A look that failed is tried again at the next one.
        if let Ok(step) = step {
            if step.changed {
                (shared.notify)(progress);
            }
        }
    }
}

impl ScrollSession {
    /// Prepares a capture of `area`. `manual`: the wheel is never turned. `notify` is called
    /// from the capture's own thread.
    pub(crate) fn start(
        area: DesktopRect,
        manual: bool,
        desk: Box<dyn ScrollDesk>,
        notify: Notify,
    ) -> Result<Self, AppError> {
        let capture = ScrollCapture::new(area.width() as u32, area.height() as u32, manual)?;
        let shared = Arc::new(Shared {
            area,
            desk,
            capture: Mutex::new(Some(capture)),
            stop: AtomicBool::new(false),
            clock: Instant::now(),
            notify,
        });
        let for_worker = Arc::clone(&shared);
        let worker = std::thread::Builder::new()
            .name("snapshot-scroll".into())
            .spawn(move || work(&for_worker))
            .map_err(|e| AppError::internal(format!("scroll capture thread: {e}")))?;
        Ok(Self {
            shared,
            worker: Some(worker),
        })
    }

    pub(crate) fn progress(&self) -> Result<ScrollProgress, AppError> {
        self.shared
            .lock()
            .as_ref()
            .map(progress_of)
            .ok_or_else(|| AppError::internal("the scroll capture is over"))
    }

    /// Starts, continues or stops the capture. Stopping looks at the area once more.
    pub(crate) fn set_running(&self, running: bool) -> Result<ScrollProgress, AppError> {
        let shared = &self.shared;
        let mut guard = shared.lock();
        let capture = guard
            .as_mut()
            .ok_or_else(|| AppError::internal("the scroll capture is over"))?;
        if running {
            capture.resume(shared.now());
        } else {
            // Stopped it is, even when the last look fails.
            let _ = capture.pause(|pixels| shared.desk.look(shared.area, pixels));
        }
        Ok(progress_of(capture))
    }

    /// The picture so far, made smaller to fit, as `(width, height, RGBA)`.
    pub(crate) fn preview(
        &self,
        max_width: u32,
        max_height: u32,
    ) -> Result<Option<(u32, u32, Vec<u8>)>, AppError> {
        match self.shared.lock().as_ref() {
            Some(capture) => capture.preview(max_width, max_height),
            None => Ok(None),
        }
    }

    fn stop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }

    /// Ends the capture and hands out the picture: width, height and top-down RGBA rows.
    #[cfg(any(test, feature = "ipc-contract"))]
    pub(crate) fn finish(mut self) -> Result<(u32, u32, Vec<u8>), AppError> {
        let _ = self.set_running(false);
        self.stop();
        let capture = self
            .shared
            .lock()
            .take()
            .ok_or_else(|| AppError::internal("the scroll capture is over"))?;
        let (width, height, rgba) = capture.into_picture();
        if height == 0 {
            return Err(AppError::internal("nothing was captured"));
        }
        Ok((width, height, rgba))
    }
}

impl Drop for ScrollSession {
    fn drop(&mut self) {
        self.stop();
    }
}

/// `rect` as the overlay window sees it: relative to the window's top-left corner and cut to
/// the window.
fn within_window(window: DesktopRect, rect: DesktopRect) -> DesktopRect {
    let cut = rect.intersect(&window);
    DesktopRect {
        left: cut.left - window.left,
        top: cut.top - window.top,
        right: cut.right - window.left,
        bottom: cut.bottom - window.top,
    }
}

/// Runs `job` on the UI thread and waits for what it returns. Runs at once when called on
/// that thread already.
fn on_ui_thread<T: Send + 'static>(
    app: &tauri::AppHandle,
    job: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    let (done, result) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = done.send(job());
    })
    .map_err(|_| AppError::internal("failed to reach the UI thread"))?;
    result
        .recv_timeout(UI_THREAD_TIMEOUT)
        .map_err(|_| AppError::internal("the UI thread did not answer in time"))
}

/// A scrolling capture through the overlay window: the capture itself and the hole in the
/// window it looks through. Dropping it ends the capture and closes the hole.
pub(crate) struct OverlayScroll {
    session: Option<ScrollSession>,
    app: tauri::AppHandle,
    /// The overlay window, and the desktop area it covers.
    hwnd: isize,
    window: DesktopRect,
    area: DesktopRect,
    controls: Option<DesktopRect>,
}

impl OverlayScroll {
    /// Opens a hole over `area` in the overlay window `hwnd`, which covers `window`, and
    /// prepares a capture of what shows through. The capture does not run yet.
    pub(crate) fn open(
        app: &tauri::AppHandle,
        hwnd: isize,
        window: DesktopRect,
        area: DesktopRect,
        controls: Option<DesktopRect>,
    ) -> Result<Self, AppError> {
        if area.is_empty() || area.intersect(&window) != area {
            return Err(AppError::internal("the scroll area is not on the capture"));
        }
        let controls = controls
            .map(|r| r.intersect(&area))
            .filter(|r| !r.is_empty());
        on_ui_thread(app, move || {
            open_hole_with_controls(hwnd as *mut c_void, window, area, None, controls)
        })??;
        // From here on the hole is closed again whatever happens.
        let mut scroll = Self {
            session: None,
            app: app.clone(),
            hwnd,
            window,
            area,
            controls,
        };
        let manual = wheel_is_blocked(area);
        let app_for_events = app.clone();
        scroll.session = Some(ScrollSession::start(
            area,
            manual,
            Box::new(OverlayDesk { controls }),
            Box::new(move |progress| {
                let _ =
                    app_for_events.emit_to(SNAPSHOT_OVERLAY_LABEL, SCROLL_PROGRESS_EVENT, progress);
            }),
        )?);
        Ok(scroll)
    }

    fn session(&self) -> Result<&ScrollSession, AppError> {
        self.session
            .as_ref()
            .ok_or_else(|| AppError::internal("the scroll capture is over"))
    }

    pub(crate) fn progress(&self) -> Result<ScrollProgress, AppError> {
        self.session()?.progress()
    }

    /// Keeps `notice`, a part of the area, covered by the overlay window, so that the UI can
    /// show a message there; `None` uncovers the whole area again.
    pub(crate) fn set_notice(&self, notice: Option<DesktopRect>) -> Result<(), AppError> {
        let (hwnd, window, area, controls) = (self.hwnd, self.window, self.area, self.controls);
        on_ui_thread(&self.app, move || {
            open_hole_with_controls(hwnd as *mut c_void, window, area, notice, controls)
        })?
    }

    /// Starts, continues or stops the capture. A notice is taken away before it runs: it
    /// would end up in the picture.
    pub(crate) fn set_running(&self, running: bool) -> Result<ScrollProgress, AppError> {
        if running {
            self.set_notice(None)?;
            // Where the wheel goes to the window with the keyboard, the scrolled one gets it.
            give_wheel_to(self.area);
        }
        self.session()?.set_running(running)
    }

    pub(crate) fn preview(
        &self,
        max_width: u32,
        max_height: u32,
    ) -> Result<Option<(u32, u32, Vec<u8>)>, AppError> {
        self.session()?.preview(max_width, max_height)
    }

    /// A paused session survives a busy clipboard, a cancelled dialog or a write error.
    pub(crate) fn export(&self, save: Option<&std::path::Path>) -> Result<(), AppError> {
        let guard = self.session()?.shared.lock();
        let capture = guard
            .as_ref()
            .filter(|c| c.height() > 0 && c.state() != ScrollState::Running)
            .ok_or_else(|| AppError::internal("no paused scroll picture"))?;
        if let Some(path) = save {
            let png = omniview_snapshot::png::encode_png_rgba(
                capture.rgba(),
                capture.width(),
                capture.height(),
            )?;
            std::fs::write(path, png).map_err(|_| AppError::internal("write snapshot png"))
        } else {
            super::write_rgba_to_clipboard(capture.width(), capture.height(), capture.rgba())
        }
    }
}

impl Drop for OverlayScroll {
    fn drop(&mut self) {
        // The thread first: it must not look through a hole that is closing.
        self.session = None;
        let hwnd = self.hwnd;
        let _ = self
            .app
            .run_on_main_thread(move || close_hole(hwnd as *mut c_void));
    }
}

/// Cuts `area` out of the overlay window `hwnd`, which covers `window`: what lies behind
/// shows through and gets the mouse. `notice` is a part of the area that stays covered.
/// Must be called on the UI thread.
#[cfg(all(test, target_os = "windows"))]
fn open_hole(
    hwnd: *mut c_void,
    window: DesktopRect,
    area: DesktopRect,
    notice: Option<DesktopRect>,
) -> Result<(), AppError> {
    open_hole_with_controls(hwnd, window, area, notice, None)
}

fn open_hole_with_controls(
    hwnd: *mut c_void,
    window: DesktopRect,
    area: DesktopRect,
    notice: Option<DesktopRect>,
    controls: Option<DesktopRect>,
) -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        win32::open_hole(hwnd, window, area, notice, controls)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, window, area, notice, controls);
        Err(AppError::internal(
            "scrolling capture is not implemented on this platform",
        ))
    }
}

/// Makes the overlay window whole again. Must be called on the UI thread.
pub(crate) fn close_hole(hwnd: *mut c_void) {
    #[cfg(target_os = "windows")]
    win32::close_hole(hwnd);
    #[cfg(not(target_os = "windows"))]
    let _ = hwnd;
}

/// Whether the wheel cannot be turned for the window that shows in the middle of `area`: a
/// program running with more rights than this one takes input from the user only.
fn wheel_is_blocked(area: DesktopRect) -> bool {
    #[cfg(target_os = "windows")]
    {
        win32::wheel_is_blocked(area)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = area;
        false
    }
}

/// On a system that sends the wheel to the window with the keyboard instead of the one under
/// the pointer, hands the keyboard to the window in the middle of `area`.
fn give_wheel_to(area: DesktopRect) {
    #[cfg(target_os = "windows")]
    win32::give_wheel_to(area);
    #[cfg(not(target_os = "windows"))]
    let _ = area;
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use std::ptr::null_mut;

    type Hwnd = *mut c_void;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct MouseInput {
        dx: i32,
        dy: i32,
        mouse_data: u32,
        flags: u32,
        time: u32,
        extra_info: usize,
    }

    /// `INPUT` for a mouse event; the mouse member is the largest of its union.
    #[repr(C)]
    pub(super) struct Input {
        kind: u32,
        mouse: MouseInput,
    }

    const RGN_OR: i32 = 2;
    const RGN_DIFF: i32 = 4;
    const GA_ROOT: u32 = 2;
    const INPUT_MOUSE: u32 = 0;
    const MOUSEEVENTF_WHEEL: u32 = 0x0800;
    /// One notch towards the user: the content moves up.
    const WHEEL_NOTCH_DOWN: i32 = -120;
    const SPI_GETMOUSEWHEELROUTING: u32 = 0x201C;
    const MOUSEWHEEL_ROUTING_FOCUS: u32 = 0;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_ELEVATION: u32 = 20;

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowRgn(hwnd: Hwnd, region: *mut c_void, redraw: i32) -> i32;
        fn SetWindowDisplayAffinity(hwnd: Hwnd, affinity: u32) -> i32;
        fn GetWindowDisplayAffinity(hwnd: Hwnd, affinity: *mut u32) -> i32;
        fn IsWindow(hwnd: Hwnd) -> i32;
        fn WindowFromPoint(point: Point) -> Hwnd;
        fn GetAncestor(hwnd: Hwnd, flags: u32) -> Hwnd;
        fn GetWindowThreadProcessId(hwnd: Hwnd, process_id: *mut u32) -> u32;
        fn GetCursorPos(point: *mut Point) -> i32;
        fn SendInput(count: u32, inputs: *const Input, size: i32) -> u32;
        fn SystemParametersInfoW(action: u32, param: u32, data: *mut c_void, flags: u32) -> i32;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateRectRgn(left: i32, top: i32, right: i32, bottom: i32) -> *mut c_void;
        fn CombineRgn(dst: *mut c_void, a: *mut c_void, b: *mut c_void, mode: i32) -> i32;
        fn DeleteObject(object: *mut c_void) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> *mut c_void;
        fn GetCurrentProcess() -> *mut c_void;
        fn GetCurrentProcessId() -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(process: *mut c_void, access: u32, token: *mut *mut c_void) -> i32;
        fn GetTokenInformation(
            token: *mut c_void,
            class: u32,
            info: *mut c_void,
            length: u32,
            returned: *mut u32,
        ) -> i32;
    }

    /// `region` with `rect` taken out (`RGN_DIFF`) or put in (`RGN_OR`).
    fn combine(region: *mut c_void, rect: DesktopRect, mode: i32) -> bool {
        if rect.is_empty() {
            return true;
        }
        let piece = unsafe { CreateRectRgn(rect.left, rect.top, rect.right, rect.bottom) };
        if piece.is_null() {
            return false;
        }
        let combined = unsafe { CombineRgn(region, region, piece, mode) };
        unsafe {
            DeleteObject(piece);
        }
        combined != 0
    }

    /// The top-level window showing at `point`.
    fn root_window_at(point: Point) -> Hwnd {
        let hwnd = unsafe { WindowFromPoint(point) };
        if hwnd.is_null() {
            return hwnd;
        }
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        if root.is_null() {
            hwnd
        } else {
            root
        }
    }

    fn middle(area: DesktopRect) -> Point {
        Point {
            x: area.left + area.width() / 2,
            y: area.top + area.height() / 2,
        }
    }

    pub(super) fn open_hole(
        hwnd: Hwnd,
        window: DesktopRect,
        area: DesktopRect,
        notice: Option<DesktopRect>,
        controls: Option<DesktopRect>,
    ) -> Result<(), AppError> {
        if hwnd.is_null() || unsafe { IsWindow(hwnd) } == 0 {
            return Err(AppError::internal("the capture window is gone"));
        }
        let hole = within_window(window, area);
        if hole.is_empty() {
            return Err(AppError::internal("the scroll area is not on the capture"));
        }
        let region = unsafe { CreateRectRgn(0, 0, window.width(), window.height()) };
        if region.is_null() {
            return Err(AppError::internal("CreateRectRgn failed"));
        }
        let patch = notice.map(|rect| within_window(window, rect.intersect(&area)));
        // A full-monitor capture has nowhere outside the selection for the toolbar. Keep its
        // hit target, while excluding this application's own window from the captured pixels.
        let protected = controls.is_none()
            || unsafe {
                let mut affinity = 0;
                SetWindowDisplayAffinity(hwnd, 0x11) != 0
                    && GetWindowDisplayAffinity(hwnd, &mut affinity) != 0
                    && affinity == 0x11
            };
        let shaped = protected
            && combine(region, hole, RGN_DIFF)
            && patch.is_none_or(|rect| combine(region, rect, RGN_OR))
            && controls.is_none_or(|rect| combine(region, within_window(window, rect), RGN_OR));
        // On success the window owns the region; it is freed here only on failure.
        if !shaped || unsafe { SetWindowRgn(hwnd, region, 1) } == 0 {
            unsafe {
                DeleteObject(region);
            }
            close_hole(hwnd);
            return Err(AppError::internal("SetWindowRgn failed"));
        }
        // The hole has to let the pointer through, or nothing behind it can be scrolled.
        // A corner of the area is asked: a notice may cover its middle.
        let probe = Point {
            x: area.left,
            y: area.top,
        };
        if !notice.is_some_and(|r| r.contains(probe.x, probe.y))
            && !controls.is_some_and(|r| r.contains(probe.x, probe.y))
            && root_window_at(probe) == hwnd
        {
            close_hole(hwnd);
            return Err(AppError::internal(
                "the capture window cannot be opened up for scrolling",
            ));
        }
        Ok(())
    }

    pub(super) fn close_hole(hwnd: Hwnd) {
        if hwnd.is_null() || unsafe { IsWindow(hwnd) } == 0 {
            return;
        }
        unsafe {
            SetWindowRgn(hwnd, null_mut(), 1);
            SetWindowDisplayAffinity(hwnd, 0);
        }
    }

    pub(super) fn pointer_inside(area: DesktopRect) -> bool {
        let mut point = Point::default();
        unsafe { GetCursorPos(&mut point) != 0 && area.contains(point.x, point.y) }
    }

    pub(super) fn wheel_input() -> Input {
        Input {
            kind: INPUT_MOUSE,
            mouse: MouseInput {
                dx: 0,
                dy: 0,
                mouse_data: WHEEL_NOTCH_DOWN as u32,
                flags: MOUSEEVENTF_WHEEL,
                time: 0,
                extra_info: 0,
            },
        }
    }

    pub(super) fn wheel_down() {
        let input = wheel_input();
        unsafe {
            SendInput(1, &input, std::mem::size_of::<Input>() as i32);
        }
    }

    /// Whether `process` runs with raised rights; `None` when that cannot be found out.
    fn is_elevated(process: *mut c_void) -> Option<bool> {
        let mut token = null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 || token.is_null() {
            return None;
        }
        let mut elevated = 0u32;
        let mut returned = 0u32;
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_ELEVATION,
                (&mut elevated as *mut u32).cast(),
                std::mem::size_of::<u32>() as u32,
                &mut returned,
            )
        };
        unsafe {
            CloseHandle(token);
        }
        (ok != 0).then_some(elevated != 0)
    }

    pub(super) fn wheel_is_blocked(area: DesktopRect) -> bool {
        let target = root_window_at(middle(area));
        if target.is_null() {
            return false;
        }
        let mut process_id = 0u32;
        unsafe {
            GetWindowThreadProcessId(target, &mut process_id);
        }
        if process_id == 0 || process_id == unsafe { GetCurrentProcessId() } {
            return false;
        }
        // With raised rights of its own, this program may turn the wheel for anyone.
        if is_elevated(unsafe { GetCurrentProcess() }) == Some(true) {
            return false;
        }
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id) };
        if process.is_null() {
            // Not even its rights may be asked for: it will not take the wheel either.
            return true;
        }
        let elevated = is_elevated(process);
        unsafe {
            CloseHandle(process);
        }
        elevated.unwrap_or(true)
    }

    pub(super) fn give_wheel_to(area: DesktopRect) {
        let mut routing = u32::MAX;
        let known = unsafe {
            SystemParametersInfoW(
                SPI_GETMOUSEWHEELROUTING,
                0,
                (&mut routing as *mut u32).cast(),
                0,
            )
        };
        if known == 0 || routing != MOUSEWHEEL_ROUTING_FOCUS {
            return;
        }
        let target = root_window_at(middle(area));
        if !target.is_null() {
            unsafe {
                SetForegroundWindow(target);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> DesktopRect {
        DesktopRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn places_the_hole_in_window_coordinates() {
        // The overlay covers a desktop whose left monitor has negative coordinates.
        let window = rect(-1920, 0, 2560, 1440);
        assert_eq!(
            within_window(window, rect(-1800, 100, -1000, 700)),
            rect(120, 100, 920, 700)
        );
        // What sticks out of the window is cut off.
        assert_eq!(
            within_window(window, rect(2000, 1000, 3000, 2000)),
            rect(3920, 1000, 4480, 1440)
        );
        assert!(within_window(window, rect(3000, 0, 3100, 100)).is_empty());
    }

    #[test]
    fn reports_progress_in_the_shape_the_ui_decodes() {
        let progress = ScrollProgress {
            state: ScrollPhase::AtEnd,
            manual: false,
            width: 650,
            height: 2800,
            revision: 31,
        };
        assert_eq!(
            serde_json::to_string(&progress).expect("serialize"),
            r#"{"state":"at_end","manual":false,"width":650,"height":2800,"revision":31}"#
        );
        for (phase, name) in [
            (ScrollPhase::Running, "\"running\""),
            (ScrollPhase::Paused, "\"paused\""),
            (ScrollPhase::Full, "\"full\""),
        ] {
            assert_eq!(serde_json::to_string(&phase).expect("serialize"), name);
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn the_wheel_event_has_the_layout_the_system_expects() {
        // INPUT is 40 bytes on 64-bit Windows and 28 on 32-bit.
        let expected = if cfg!(target_pointer_width = "64") {
            40
        } else {
            28
        };
        assert_eq!(std::mem::size_of::<win32::Input>(), expected);
        let _ = win32::wheel_input();
    }

    const PAGE_WIDTH: usize = 48;
    const AREA_HEIGHT: usize = 40;
    const PAGE_ROWS: usize = 100;
    const NOTCH_ROWS: usize = 25;

    fn page_row(y: usize) -> Vec<u8> {
        (0..PAGE_WIDTH)
            .flat_map(|x| {
                let v = (y * 37 + x * 11 + (x * y) % 29) as u8;
                [v, v.wrapping_mul(3), (y % 251) as u8, 255]
            })
            .collect()
    }

    /// A page in a window that scrolls when the wheel is turned.
    struct PageDesk {
        offset: AtomicUsize,
        wheels: AtomicUsize,
        pointer_inside: AtomicBool,
    }

    impl ScrollDesk for Arc<PageDesk> {
        fn look(&self, area: DesktopRect, pixels: &mut [u8]) -> Result<(), AppError> {
            assert_eq!((area.width(), area.height()), (48, 40));
            let offset = self.offset.load(Ordering::SeqCst);
            let rows: Vec<u8> = (offset..offset + AREA_HEIGHT).flat_map(page_row).collect();
            pixels.copy_from_slice(&rows);
            Ok(())
        }

        fn pointer_inside(&self, _area: DesktopRect) -> bool {
            self.pointer_inside.load(Ordering::SeqCst)
        }

        fn wheel_down(&self) {
            self.wheels.fetch_add(1, Ordering::SeqCst);
            let offset = self.offset.load(Ordering::SeqCst);
            self.offset.store(
                (offset + NOTCH_ROWS).min(PAGE_ROWS - AREA_HEIGHT),
                Ordering::SeqCst,
            );
        }
    }

    /// Runs in real time: about five seconds.
    #[test]
    fn a_session_scrolls_a_page_to_its_end_and_hands_out_the_picture() {
        let desk = Arc::new(PageDesk {
            offset: AtomicUsize::new(0),
            wheels: AtomicUsize::new(0),
            pointer_inside: AtomicBool::new(true),
        });
        let reports = Arc::new(Mutex::new(Vec::<ScrollProgress>::new()));
        let for_notify = Arc::clone(&reports);
        let session = ScrollSession::start(
            rect(100, 200, 148, 240),
            false,
            Box::new(Arc::clone(&desk)),
            Box::new(move |progress| {
                for_notify
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .push(progress);
            }),
        )
        .expect("session");

        // Created stopped: nothing is looked at, nothing scrolls.
        std::thread::sleep(Duration::from_millis(400));
        let idle = session.progress().expect("progress");
        assert_eq!(
            (idle.state, idle.height, idle.width),
            (ScrollPhase::Paused, 0, 48)
        );
        assert_eq!(desk.wheels.load(Ordering::SeqCst), 0);
        assert!(session.preview(100, 100).expect("preview").is_none());

        let running = session.set_running(true).expect("run");
        assert_eq!(running.state, ScrollPhase::Running);
        let deadline = Instant::now() + Duration::from_secs(30);
        while session.progress().expect("progress").state == ScrollPhase::Running {
            assert!(
                Instant::now() < deadline,
                "the capture did not reach the end"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        let ended = session.progress().expect("progress");
        assert_eq!((ended.state, ended.height), (ScrollPhase::AtEnd, 100));
        // Three notches reach the end, two more show it.
        assert_eq!(desk.wheels.load(Ordering::SeqCst), 5);
        let (width, height, preview) = session.preview(24, 1000).expect("preview").expect("some");
        assert_eq!((width, height, preview.len()), (24, 50, 24 * 50 * 4));

        // Every report came with a higher revision; the last one tells of the end.
        let reports = reports.lock().unwrap_or_else(|p| p.into_inner()).clone();
        assert!(reports
            .windows(2)
            .all(|pair| pair[0].revision < pair[1].revision));
        assert_eq!(reports.last().map(|p| p.state), Some(ScrollPhase::AtEnd));

        let (width, height, rgba) = session.finish().expect("finish");
        assert_eq!((width, height), (48, 100));
        let page: Vec<u8> = (0..PAGE_ROWS).flat_map(page_row).collect();
        assert!(rgba == page, "the picture is the page");
    }

    #[test]
    fn a_session_that_saw_nothing_has_no_picture() {
        let desk = Arc::new(PageDesk {
            offset: AtomicUsize::new(0),
            wheels: AtomicUsize::new(0),
            pointer_inside: AtomicBool::new(false),
        });
        let session =
            ScrollSession::start(rect(0, 0, 48, 40), true, Box::new(desk), Box::new(|_| {}))
                .expect("session");
        assert!(session.progress().expect("progress").manual);
        assert!(session.finish().is_err());

        // An area without a size cannot be captured.
        assert!(ScrollSession::start(
            rect(0, 0, 0, 40),
            false,
            Box::new(LiveDesk),
            Box::new(|_| {})
        )
        .is_err());
    }

    /// Opens a hole in a real window and asks the system who is hit where. Shows a small
    /// window for a moment and injects no input:
    /// `cargo test -p omniview-desktop -- --ignored --nocapture scroll_probe`.
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "creates a window on the live desktop"]
    fn scroll_probe_opens_and_closes_a_hole_in_a_window() {
        use std::ptr::{null, null_mut};

        #[repr(C)]
        #[derive(Clone, Copy)]
        struct Point {
            x: i32,
            y: i32,
        }

        #[link(name = "user32")]
        extern "system" {
            fn SetThreadDpiAwarenessContext(context: isize) -> isize;
            fn CreateWindowExW(
                ex_style: u32,
                class_name: *const u16,
                window_name: *const u16,
                style: u32,
                x: i32,
                y: i32,
                width: i32,
                height: i32,
                parent: *mut c_void,
                menu: *mut c_void,
                instance: *mut c_void,
                param: *mut c_void,
            ) -> *mut c_void;
            fn DestroyWindow(hwnd: *mut c_void) -> i32;
            fn WindowFromPoint(point: Point) -> *mut c_void;
        }
        const PER_MONITOR_AWARE_V2: isize = -4;
        const WS_POPUP: u32 = 0x8000_0000;
        const WS_VISIBLE: u32 = 0x1000_0000;
        const WS_EX_TOPMOST: u32 = 0x0000_0008;
        const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
        const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

        unsafe {
            SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2);
        }
        // WindowFromPoint deliberately skips static text controls even before a hole exists.
        let class: Vec<u16> = "BUTTON\0".encode_utf16().collect();
        let window = rect(120, 140, 520, 440);
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                class.as_ptr(),
                null(),
                WS_POPUP | WS_VISIBLE,
                window.left,
                window.top,
                window.width(),
                window.height(),
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            )
        };
        assert!(!hwnd.is_null(), "probe window");
        let hit = |x: i32, y: i32| unsafe { WindowFromPoint(Point { x, y }) } == hwnd;

        let area = rect(220, 200, 420, 380);
        let outcome = std::panic::catch_unwind(|| {
            assert!(
                hit(320, 290) && hit(130, 150),
                "the whole window is hit at first"
            );

            open_hole(hwnd, window, area, None).expect("open the hole");
            assert!(
                !hit(320, 290),
                "the middle of the area lets the pointer through"
            );
            assert!(!hit(220, 200) && !hit(419, 379), "so do its corners");
            assert!(
                hit(219, 290) && hit(420, 290),
                "left and right of it the window is hit"
            );
            assert!(hit(320, 199) && hit(320, 380), "above and below it too");

            // A notice in the middle of the area stays covered.
            let notice = rect(260, 270, 380, 310);
            open_hole(hwnd, window, area, Some(notice)).expect("hole with a notice");
            assert!(
                hit(320, 290) && hit(260, 270) && hit(379, 309),
                "the notice is hit"
            );
            assert!(
                !hit(259, 290) && !hit(320, 269) && !hit(380, 290),
                "around it nothing is"
            );

            open_hole(hwnd, window, area, None).expect("hole without the notice");
            assert!(!hit(320, 290));

            close_hole(hwnd);
            assert!(hit(320, 290) && hit(220, 200), "whole again");

            // Looking at the area gives a frame of its size.
            let mut pixels = vec![0u8; (area.width() * area.height() * 4) as usize];
            LiveDesk.look(area, &mut pixels).expect("look");
            assert!(pixels.as_chunks::<4>().0.iter().all(|px| px[3] == 255));
            eprintln!(
                "probe: hole opened and closed; the wheel is {} for the window behind",
                if wheel_is_blocked(area) {
                    "blocked"
                } else {
                    "free"
                }
            );
        });
        unsafe {
            DestroyWindow(hwnd);
        }
        if let Err(panic) = outcome {
            std::panic::resume_unwind(panic);
        }
    }
}
