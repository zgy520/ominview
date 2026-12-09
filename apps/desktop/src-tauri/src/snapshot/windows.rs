//! The windows on the desktop at the moment it is frozen, so that hovering can pick one.

use super::{DesktopRect, WindowNode};

/// Smallest side of a child window worth offering as a pick target.
const MIN_CHILD_SIDE: i32 = 8;
/// Bounds on the walk: an unusual window hierarchy must not delay the capture.
const MAX_TOP_LEVEL: usize = 1_000;
const MAX_CHILD_NODES: usize = 4_000;
const MAX_CHILD_NODES_PER_WINDOW: usize = 600;
const MAX_DEPTH: usize = 12;
const MAX_SIBLINGS: usize = 4_000;

/// Top-level windows visible within `bounds`, front first, each with its visible child
/// windows. Every rectangle is clipped to its parent, top-level ones to `bounds`.
pub(crate) fn window_tree(bounds: DesktopRect) -> Vec<WindowNode> {
    #[cfg(target_os = "windows")]
    {
        win32::window_tree(bounds)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = bounds;
        Vec::new()
    }
}

/// The part of `rect` inside `container`, unless too little of it is left to pick.
fn pickable_part(rect: DesktopRect, container: DesktopRect, min_side: i32) -> Option<DesktopRect> {
    let part = rect.intersect(&container);
    (part.width() >= min_side && part.height() >= min_side).then_some(part)
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::*;
    use std::ffi::c_void;

    const GW_HWNDNEXT: u32 = 2;
    const GW_CHILD: u32 = 5;
    const GWL_STYLE: i32 = -16;
    const GWL_EXSTYLE: i32 = -20;
    const WS_DISABLED: u32 = 0x0800_0000;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const LWA_ALPHA: u32 = 0x0000_0002;
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    const DWMWA_CLOAKED: u32 = 14;

    #[link(name = "user32")]
    extern "system" {
        fn GetTopWindow(hwnd: *mut c_void) -> *mut c_void;
        fn GetWindow(hwnd: *mut c_void, cmd: u32) -> *mut c_void;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, rect: *mut DesktopRect) -> i32;
        fn GetWindowLongW(hwnd: *mut c_void, index: i32) -> i32;
        fn GetLayeredWindowAttributes(
            hwnd: *mut c_void,
            color_key: *mut u32,
            alpha: *mut u8,
            flags: *mut u32,
        ) -> i32;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *mut c_void,
            size: u32,
        ) -> i32;
    }

    /// Whether a top-level window is something the user sees and could mean to capture.
    fn is_pickable_top_level(hwnd: *mut c_void) -> bool {
        if unsafe { IsWindowVisible(hwnd) } == 0 || unsafe { IsIconic(hwnd) } != 0 {
            return false;
        }
        let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        // Click-through windows are overlays drawn on top of the desktop, not content.
        if ex_style & WS_EX_TRANSPARENT != 0 {
            return false;
        }
        if ex_style & WS_EX_LAYERED != 0 {
            let (mut color_key, mut alpha, mut flags) = (0u32, 0u8, 0u32);
            let known =
                unsafe { GetLayeredWindowAttributes(hwnd, &mut color_key, &mut alpha, &mut flags) };
            if known != 0 && flags & LWA_ALPHA != 0 && alpha == 0 {
                return false;
            }
        }
        // Cloaked: on another virtual desktop, or a suspended store app.
        let mut cloaked = 0u32;
        let hr = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                (&mut cloaked as *mut u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            )
        };
        !(hr == 0 && cloaked != 0)
    }

    /// The frame as the user sees it. `GetWindowRect` would add the invisible resize borders.
    fn visible_frame(hwnd: *mut c_void) -> Option<DesktopRect> {
        let mut rect = DesktopRect::default();
        let hr = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&mut rect as *mut DesktopRect).cast::<c_void>(),
                std::mem::size_of::<DesktopRect>() as u32,
            )
        };
        if hr == 0 && !rect.is_empty() {
            return Some(rect);
        }
        (unsafe { GetWindowRect(hwnd, &mut rect) } != 0 && !rect.is_empty()).then_some(rect)
    }

    /// Whether a child window takes part in picking: shown, enabled and not click-through.
    fn is_pickable_child(hwnd: *mut c_void) -> bool {
        if unsafe { IsWindowVisible(hwnd) } == 0 {
            return false;
        }
        let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
        let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        style & WS_DISABLED == 0 && ex_style & WS_EX_TRANSPARENT == 0
    }

    fn children_of(
        parent: *mut c_void,
        parent_rect: DesktopRect,
        depth: usize,
        nodes_left: &mut usize,
    ) -> Vec<WindowNode> {
        let mut out = Vec::new();
        if depth > MAX_DEPTH {
            return out;
        }
        let mut child = unsafe { GetWindow(parent, GW_CHILD) };
        let mut visited = 0usize;
        while !child.is_null() && visited < MAX_SIBLINGS && *nodes_left > 0 {
            visited += 1;
            if is_pickable_child(child) {
                let mut rect = DesktopRect::default();
                if unsafe { GetWindowRect(child, &mut rect) } != 0 {
                    if let Some(part) = pickable_part(rect, parent_rect, MIN_CHILD_SIDE) {
                        *nodes_left -= 1;
                        let children = children_of(child, part, depth + 1, nodes_left);
                        out.push(WindowNode {
                            rect: part,
                            children,
                        });
                    }
                }
            }
            child = unsafe { GetWindow(child, GW_HWNDNEXT) };
        }
        out
    }

    pub(super) fn window_tree(bounds: DesktopRect) -> Vec<WindowNode> {
        // Top-level windows first and all of them, so a window with very many children can
        // never push the ones behind it out of the tree.
        let mut top_level: Vec<(*mut c_void, DesktopRect)> = Vec::new();
        let mut hwnd = unsafe { GetTopWindow(std::ptr::null_mut()) };
        let mut visited = 0usize;
        while !hwnd.is_null() && visited < MAX_SIBLINGS && top_level.len() < MAX_TOP_LEVEL {
            visited += 1;
            if is_pickable_top_level(hwnd) {
                if let Some(part) = visible_frame(hwnd).and_then(|r| pickable_part(r, bounds, 1)) {
                    top_level.push((hwnd, part));
                }
            }
            hwnd = unsafe { GetWindow(hwnd, GW_HWNDNEXT) };
        }

        let mut total_left = MAX_CHILD_NODES;
        top_level
            .into_iter()
            .map(|(hwnd, rect)| {
                let mut nodes_left = total_left.min(MAX_CHILD_NODES_PER_WINDOW);
                let granted = nodes_left;
                let children = children_of(hwnd, rect, 1, &mut nodes_left);
                total_left -= granted - nodes_left;
                WindowNode { rect, children }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> DesktopRect {
        DesktopRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn keeps_the_visible_part_of_a_window_and_drops_slivers() {
        let parent = rect(100, 100, 900, 700);
        // Fully inside: unchanged.
        assert_eq!(
            pickable_part(rect(200, 200, 520, 420), parent, MIN_CHILD_SIDE),
            Some(rect(200, 200, 520, 420))
        );
        // Sticking out: clipped to the parent.
        assert_eq!(
            pickable_part(rect(50, 650, 400, 900), parent, MIN_CHILD_SIDE),
            Some(rect(100, 650, 400, 700))
        );
        // Only a sliver or nothing remains: not a pick target.
        assert_eq!(
            pickable_part(rect(895, 100, 1200, 700), parent, MIN_CHILD_SIDE),
            None
        );
        assert_eq!(
            pickable_part(rect(1000, 100, 1200, 700), parent, MIN_CHILD_SIDE),
            None
        );
        // Top-level windows only need to show at all.
        assert_eq!(
            pickable_part(rect(895, 100, 1200, 700), parent, 1),
            Some(rect(895, 100, 900, 700))
        );
    }

    /// Walks the real windows of the machine running the test, so it is opt-in:
    /// `cargo test -p omniview-desktop -- --ignored --nocapture desktop_probe`.
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "walks the live desktop"]
    fn desktop_probe_window_tree_is_nested_and_within_bounds() {
        #[link(name = "user32")]
        extern "system" {
            fn SetThreadDpiAwarenessContext(context: isize) -> isize;
        }
        const PER_MONITOR_AWARE_V2: isize = -4;
        unsafe {
            SetThreadDpiAwarenessContext(PER_MONITOR_AWARE_V2);
        }

        fn check(
            nodes: &[WindowNode],
            container: DesktopRect,
            depth: usize,
            stats: &mut (usize, usize),
        ) {
            for node in nodes {
                assert!(!node.rect.is_empty());
                assert_eq!(node.rect.intersect(&container), node.rect);
                stats.0 += 1;
                stats.1 = stats.1.max(depth);
                check(&node.children, node.rect, depth + 1, stats);
            }
        }

        let bounds = rect(-32_768, -32_768, 32_767, 32_767);
        let started = std::time::Instant::now();
        let tree = window_tree(bounds);
        let elapsed = started.elapsed();
        assert!(!tree.is_empty());
        let mut stats = (0usize, 0usize);
        check(&tree, bounds, 1, &mut stats);
        eprintln!(
            "probe: {} top-level windows, {} nodes, depth {}, {} ms",
            tree.len(),
            stats.0,
            stats.1,
            elapsed.as_millis()
        );
    }
}
