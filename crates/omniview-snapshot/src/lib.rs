//! Headless bitmap helpers of the snapshot tool: the payload a frozen frame travels in, the
//! clipboard bitmap encoding, PNG encoding, the picture of a pinned image (resizing and its
//! frame), and the scrolling capture: its course and the stitching of its frames. Pure byte
//! work, no platform or UI dependency.

pub mod dib;
pub mod payload;
pub mod pin;
pub mod png;
pub mod scale;
pub mod scroll;
pub mod stitch;
