//! Platform side of the snapshot tool: freezing the desktop, describing what is on it, placing
//! the overlay window, feeding the clipboard, naming saved files, showing pinned images and
//! running a scrolling capture. The byte formats, the picture of a pin and the stitching of a
//! scrolling capture live in `omniview-snapshot`.

// Only Windows has an implementation so far; elsewhere the shared pieces are test-only.
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

mod capture;
mod clipboard;
mod filename;
mod overlay;
mod pin;
mod scroll;
mod windows;

pub(crate) use capture::capture_desktop;
pub(crate) use clipboard::write_rgba_to_clipboard;
pub(crate) use filename::default_file_name;
#[cfg(feature = "ipc-contract")]
pub(crate) use overlay::nudged_position;
pub(crate) use overlay::{nudge_cursor, place_overlay};
pub(crate) use pin::{close_all_pins, create_pin, parse_pin_request};
#[cfg(feature = "ipc-contract")]
pub(crate) use pin::{PinLabels, PinRequest};
pub(crate) use scroll::{close_hole, OverlayScroll, ScrollProgress};
#[cfg(feature = "ipc-contract")]
pub(crate) use scroll::{ScrollDesk, ScrollPhase, ScrollSession, SCROLL_PROGRESS_EVENT};

use serde::{Serialize, Serializer};

/// A rectangle in physical desktop pixels; `right` and `bottom` are exclusive. Laid out like
/// the Win32 `RECT`, so the system can fill it in directly. Serialized as `[l, t, r, b]`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct DesktopRect {
    pub(crate) left: i32,
    pub(crate) top: i32,
    pub(crate) right: i32,
    pub(crate) bottom: i32,
}

impl DesktopRect {
    pub(crate) fn width(&self) -> i32 {
        self.right.saturating_sub(self.left).max(0)
    }

    pub(crate) fn height(&self) -> i32 {
        self.bottom.saturating_sub(self.top).max(0)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub(crate) fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    /// The common part of two rectangles; empty when they do not overlap.
    pub(crate) fn intersect(&self, other: &DesktopRect) -> DesktopRect {
        DesktopRect {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }

    /// The smallest rectangle holding both.
    pub(crate) fn union(&self, other: &DesktopRect) -> DesktopRect {
        DesktopRect {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

impl Serialize for DesktopRect {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        [self.left, self.top, self.right, self.bottom].serialize(serializer)
    }
}

/// One monitor of the frozen desktop.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[cfg_attr(feature = "ipc-contract", ts(rename = "SnapshotMonitorMeta"))]
pub(crate) struct Monitor {
    #[cfg_attr(feature = "ipc-contract", ts(as = "[i32; 4]"))]
    pub(crate) rect: DesktopRect,
    /// Display scaling: 1.0 at 100 %, 1.5 at 150 %.
    pub(crate) scale: f64,
    pub(crate) primary: bool,
}

/// A window, or a child window, that was visible when the desktop was frozen. Children come in
/// Z-order, front first, and lie within their parent.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[cfg_attr(feature = "ipc-contract", ts(rename = "SnapshotWindowMeta"))]
pub(crate) struct WindowNode {
    #[serde(rename = "r")]
    #[cfg_attr(feature = "ipc-contract", ts(as = "[i32; 4]"))]
    pub(crate) rect: DesktopRect,
    #[serde(rename = "c", skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "ipc-contract", ts(as = "Option<_>", optional))]
    pub(crate) children: Vec<WindowNode>,
}

/// What the UI needs to know about a frozen frame, sent behind its pixels as JSON. All
/// coordinates are physical desktop pixels; `origin` is where the frame's top-left pixel lies.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[cfg_attr(feature = "ipc-contract", ts(rename = "SnapshotCaptureMeta"))]
pub(crate) struct CaptureMeta {
    pub(crate) origin: [i32; 2],
    pub(crate) monitors: Vec<Monitor>,
    pub(crate) cursor: [i32; 2],
    /// Top-level windows in Z-order, front first.
    pub(crate) windows: Vec<WindowNode>,
}

/// A frozen frame, ready for transfer, and the desktop area it covers.
#[derive(Debug, Clone)]
pub(crate) struct CapturedDesktop {
    pub(crate) bounds: DesktopRect,
    /// `[u32 width][u32 height][RGBA][metadata JSON]`, see `omniview_snapshot::payload`.
    pub(crate) payload: Vec<u8>,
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
    fn desktop_rect_measures_intersects_and_unions_with_exclusive_edges() {
        let primary = rect(0, 0, 1920, 1080);
        let secondary = rect(1920, 0, 4480, 1440);
        assert_eq!((secondary.width(), secondary.height()), (2560, 1440));
        assert!(primary.contains(1919, 1079));
        assert!(!primary.contains(1920, 0));
        assert!(primary.intersect(&secondary).is_empty());
        assert_eq!(primary.union(&secondary), rect(0, 0, 4480, 1440));
        assert_eq!(
            rect(100, 100, 300, 300).intersect(&rect(200, 50, 400, 250)),
            rect(200, 100, 300, 250)
        );
        // A malformed rectangle has no size instead of a negative one.
        assert_eq!(rect(10, 10, 5, 5).width(), 0);
        assert!(rect(10, 10, 5, 5).is_empty());
    }

    #[test]
    fn capture_meta_serializes_to_the_compact_shape_the_ui_decodes() {
        let meta = CaptureMeta {
            origin: [-1920, 0],
            monitors: vec![Monitor {
                rect: rect(-1920, 0, 0, 1080),
                scale: 1.5,
                primary: false,
            }],
            cursor: [-10, 20],
            windows: vec![WindowNode {
                rect: rect(-1900, 10, -100, 900),
                children: vec![WindowNode {
                    rect: rect(-1800, 100, -200, 500),
                    children: Vec::new(),
                }],
            }],
        };
        assert_eq!(
            serde_json::to_string(&meta).expect("serialize"),
            concat!(
                r#"{"origin":[-1920,0],"#,
                r#""monitors":[{"rect":[-1920,0,0,1080],"scale":1.5,"primary":false}],"#,
                r#""cursor":[-10,20],"#,
                r#""windows":[{"r":[-1900,10,-100,900],"c":[{"r":[-1800,100,-200,500]}]}]}"#
            )
        );
    }
}
