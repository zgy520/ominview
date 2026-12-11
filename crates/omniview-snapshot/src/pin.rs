//! The picture of a pinned image's window: the image with a faint glow and a border around
//! it and a close button in its corner.

use omniview_core::AppError;

/// Width of the frame around the image, on every side. The window is larger than the image by
/// twice this.
pub const PIN_MARGIN: u32 = 6;

/// Colour of the glow, the border and the tint on the image's edge.
const GLOW_RGB: [u8; 3] = [0xAA, 0xAA, 0xF0];
/// Opacity of the six rings of the frame, from the outermost to the border next to the image.
const RING_ALPHA: [u8; PIN_MARGIN as usize] = [11, 30, 50, 69, 87, 141];
/// The corner pixel of the border is fainter: the border's corners are slightly round.
const BORDER_CORNER_ALPHA: u8 = 92;
/// The outermost rows and columns of the image carry a tint of the glow colour.
const EDGE_TINT_ALPHA: u8 = 64;

/// The close button: a white disc, its middle this far in from the image's top right corner.
const CLOSE_INSET: f32 = 19.5;
const CLOSE_RADIUS: f32 = 10.0;
/// Half the length of the arms of its cross, measured along the axes, and their thickness.
const CROSS_REACH: f32 = 5.25;
const CROSS_THICKNESS: f32 = 1.5;
const CROSS_RGB: [u8; 3] = [0x17, 0x1A, 0x1D];
/// An image smaller than this on either side shows no close button; its menu still closes it.
const CLOSE_MIN_SIDE: u32 = 32;

/// One notch of the wheel changes the height of a pinned image by this many pixels; the width
/// follows in proportion. Measured: 260 high goes to 300, 340, ... and to 220, 180, ...
pub const PIN_ZOOM_STEP: u32 = 40;
/// A notch that would make the image lower or narrower than this is refused: an image 260 high
/// stops at 60.
pub const PIN_MIN_SIDE: u32 = 40;
/// Bound the scale and the total pixel count:
/// they keep a pin from growing into a picture too large to hold.
pub const PIN_MAX_SCALE: u32 = 5;
pub const PIN_MAX_PIXELS: u64 = 16_000_000;

/// Size of a pinned image `steps` notches of the wheel away from its original size (negative:
/// smaller), or `None` when that size is not allowed. Zero steps is always the original size.
pub fn pin_size_at(width: u32, height: u32, steps: i32) -> Option<(u32, u32)> {
    if width == 0 || height == 0 {
        return None;
    }
    if steps == 0 {
        return Some((width, height));
    }
    let new_height = i64::from(height) + i64::from(PIN_ZOOM_STEP) * i64::from(steps);
    if new_height < i64::from(PIN_MIN_SIDE)
        || new_height > i64::from(height) * i64::from(PIN_MAX_SCALE)
    {
        return None;
    }
    // Rounded to the nearest pixel; exact for the measured sizes.
    let new_width =
        (i64::from(width) * new_height * 2 + i64::from(height)) / (i64::from(height) * 2);
    if new_width < i64::from(PIN_MIN_SIDE)
        || new_width > i64::from(crate::payload::MAX_BITMAP_DIM)
        || new_height > i64::from(crate::payload::MAX_BITMAP_DIM)
        || (new_width as u64) * (new_height as u64) > PIN_MAX_PIXELS
    {
        return None;
    }
    Some((new_width as u32, new_height as u32))
}

/// The window of a pinned image, ready for a layered window: top-down BGRA with the colours
/// multiplied by their alpha.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PinFrame {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

/// What a point of a pin's window belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinHit {
    /// The close button.
    Close,
    /// The image: dragging moves the pin.
    Image,
    /// The glow around the image: not part of the pin for the mouse.
    Frame,
}

/// Size of the window around an image of `width` by `height`.
pub fn pin_window_size(width: u32, height: u32) -> (u32, u32) {
    (
        width.saturating_add(PIN_MARGIN * 2),
        height.saturating_add(PIN_MARGIN * 2),
    )
}

fn has_close_button(width: u32, height: u32) -> bool {
    width >= CLOSE_MIN_SIDE && height >= CLOSE_MIN_SIDE
}

/// Middle of the close button in window coordinates.
fn close_centre(width: u32) -> (f32, f32) {
    (
        PIN_MARGIN as f32 + width as f32 - CLOSE_INSET,
        PIN_MARGIN as f32 + CLOSE_INSET,
    )
}

/// What lies at `(x, y)` of the window of an image of `width` by `height`.
pub fn pin_hit_test(x: i32, y: i32, width: u32, height: u32) -> PinHit {
    let margin = PIN_MARGIN as i32;
    let inside = x >= margin
        && y >= margin
        && i64::from(x) < i64::from(margin) + i64::from(width)
        && i64::from(y) < i64::from(margin) + i64::from(height);
    if !inside {
        return PinHit::Frame;
    }
    if has_close_button(width, height) {
        let (cx, cy) = close_centre(width);
        let dx = x as f32 + 0.5 - cx;
        let dy = y as f32 + 0.5 - cy;
        if dx * dx + dy * dy <= CLOSE_RADIUS * CLOSE_RADIUS {
            return PinHit::Close;
        }
    }
    PinHit::Image
}

/// `under` covered by `colour` at `alpha` of 255.
fn blend(under: u8, colour: u8, alpha: u32) -> u8 {
    ((u32::from(under) * (255 - alpha) + u32::from(colour) * alpha + 127) / 255) as u8
}

/// Distance from a point to the segment `a`..`b`.
fn distance_to_segment(px: f32, py: f32, a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len_sq = dx * dx + dy * dy;
    let t = if len_sq == 0.0 {
        0.0
    } else {
        (((px - a.0) * dx + (py - a.1) * dy) / len_sq).clamp(0.0, 1.0)
    };
    ((px - (a.0 + t * dx)).powi(2) + (py - (a.1 + t * dy)).powi(2)).sqrt()
}

/// Builds the window picture of a pinned image from its top-down RGBA pixels. The image is
/// taken as opaque.
pub fn compose_pin(rgba: &[u8], width: u32, height: u32) -> Result<PinFrame, AppError> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("pin size overflow"))?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(AppError::internal("invalid rgba dimensions for a pin"));
    }
    let (win_w, win_h) = pin_window_size(width, height);
    let (ww, wh) = (win_w as usize, win_h as usize);
    let (iw, ih) = (width as usize, height as usize);
    let margin = PIN_MARGIN as usize;
    let out_len = ww
        .checked_mul(wh)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("pin size overflow"))?;
    let mut bgra = vec![0u8; out_len];

    // The frame: rings by how far a pixel lies outside the image, on the axis where it is
    // farther. The four outermost corner pixels stay clear.
    for y in 0..wh {
        let out_y = if y < margin {
            margin - y
        } else if y >= margin + ih {
            y - (margin + ih) + 1
        } else {
            0
        };
        for x in 0..ww {
            let out_x = if x < margin {
                margin - x
            } else if x >= margin + iw {
                x - (margin + iw) + 1
            } else {
                0
            };
            let far = out_x.max(out_y);
            if far == 0 {
                continue;
            }
            let alpha = if out_x == margin && out_y == margin {
                0
            } else if out_x == 1 && out_y == 1 {
                BORDER_CORNER_ALPHA
            } else {
                RING_ALPHA[margin - far]
            };
            let alpha = u32::from(alpha);
            let px = &mut bgra[(y * ww + x) * 4..(y * ww + x) * 4 + 4];
            px[0] = ((u32::from(GLOW_RGB[2]) * alpha + 127) / 255) as u8;
            px[1] = ((u32::from(GLOW_RGB[1]) * alpha + 127) / 255) as u8;
            px[2] = ((u32::from(GLOW_RGB[0]) * alpha + 127) / 255) as u8;
            px[3] = alpha as u8;
        }
    }

    // The image, with the tint on its outermost rows and columns (twice in its corners).
    let tint = u32::from(EDGE_TINT_ALPHA);
    for y in 0..ih {
        let src_row = &rgba[y * iw * 4..(y + 1) * iw * 4];
        let edge_row = y == 0 || y == ih - 1;
        for x in 0..iw {
            let src = &src_row[x * 4..x * 4 + 4];
            let mut rgb = [src[0], src[1], src[2]];
            // Once for an edge row, once more for an edge column.
            let layers = usize::from(edge_row) + usize::from(x == 0 || x == iw - 1);
            for _ in 0..layers {
                for (value, glow) in rgb.iter_mut().zip(GLOW_RGB) {
                    *value = blend(*value, glow, tint);
                }
            }
            let at = ((y + margin) * ww + x + margin) * 4;
            bgra[at] = rgb[2];
            bgra[at + 1] = rgb[1];
            bgra[at + 2] = rgb[0];
            bgra[at + 3] = 255;
        }
    }

    // The close button: a white disc with a dark cross, edges smoothed by coverage.
    if has_close_button(width, height) {
        let (cx, cy) = close_centre(width);
        let arm = CROSS_REACH;
        let strokes = [
            ((cx - arm, cy - arm), (cx + arm, cy + arm)),
            ((cx - arm, cy + arm), (cx + arm, cy - arm)),
        ];
        let x0 = (cx - CLOSE_RADIUS - 1.0).floor().max(0.0) as usize;
        let x1 = ((cx + CLOSE_RADIUS + 1.0).ceil() as usize).min(ww);
        let y0 = (cy - CLOSE_RADIUS - 1.0).floor().max(0.0) as usize;
        let y1 = ((cy + CLOSE_RADIUS + 1.0).ceil() as usize).min(wh);
        for y in y0..y1 {
            for x in x0..x1 {
                let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
                let from_centre = ((px - cx).powi(2) + (py - cy).powi(2)).sqrt();
                let disc = (CLOSE_RADIUS + 0.5 - from_centre).clamp(0.0, 1.0);
                if disc == 0.0 {
                    continue;
                }
                let from_cross = strokes
                    .iter()
                    .map(|&(a, b)| distance_to_segment(px, py, a, b))
                    .fold(f32::INFINITY, f32::min);
                let cross = (CROSS_THICKNESS / 2.0 + 0.5 - from_cross).clamp(0.0, 1.0);
                let at = (y * ww + x) * 4;
                // The disc over what is there (always an opaque image pixel), then the cross.
                let disc_alpha = (disc * 255.0).round() as u32;
                let cross_alpha = (cross * 255.0).round() as u32;
                for (slot, channel) in [(0usize, 2usize), (1, 1), (2, 0)] {
                    let with_disc = blend(bgra[at + slot], 255, disc_alpha);
                    bgra[at + slot] = blend(with_disc, CROSS_RGB[channel], cross_alpha);
                }
            }
        }
    }

    Ok(PinFrame {
        width: win_w,
        height: win_h,
        bgra,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
        (0..width * height)
            .flat_map(|_| [rgb[0], rgb[1], rgb[2], 255])
            .collect()
    }

    fn px(frame: &PinFrame, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * frame.width + x) * 4) as usize;
        [
            frame.bgra[at],
            frame.bgra[at + 1],
            frame.bgra[at + 2],
            frame.bgra[at + 3],
        ]
    }

    #[test]
    fn frames_the_image_with_six_glow_rings() {
        let frame = compose_pin(&solid(60, 40, [0, 0, 0]), 60, 40).expect("compose");
        assert_eq!((frame.width, frame.height), (72, 52));
        assert_eq!(pin_window_size(650, 260), (662, 272));
        // Over black the rings show #07070A, #14141D, #21212F, #2E2E41, #3A3A52 and the
        // border #5E5E85: the glow colour times each ring's opacity. Stored premultiplied, BGRA.
        let ring = |d: u32| px(&frame, d, 26);
        assert_eq!(ring(0), [0x0A, 0x07, 0x07, 11]);
        assert_eq!(ring(1), [0x1C, 0x14, 0x14, 30]);
        assert_eq!(ring(2), [0x2F, 0x21, 0x21, 50]);
        assert_eq!(ring(3), [0x41, 0x2E, 0x2E, 69]);
        assert_eq!(ring(4), [0x52, 0x3A, 0x3A, 87]);
        assert_eq!(ring(5), [0x85, 0x5E, 0x5E, 141]);
        // The same rings on the other three sides.
        assert_eq!(px(&frame, 30, 0), ring(0));
        assert_eq!(px(&frame, 71, 26), ring(0));
        assert_eq!(px(&frame, 30, 51), ring(0));
        assert_eq!(px(&frame, 66, 26), ring(5));
        assert_eq!(px(&frame, 30, 46), ring(5));
        // Corners: the outermost pixel is clear, the border's corner fainter; elsewhere the
        // ring of the axis on which the pixel lies farther out.
        assert_eq!(px(&frame, 0, 0), [0, 0, 0, 0]);
        assert_eq!(px(&frame, 71, 51), [0, 0, 0, 0]);
        assert_eq!(px(&frame, 5, 5)[3], 92);
        assert_eq!(px(&frame, 1, 0), ring(0));
        assert_eq!(px(&frame, 3, 5), ring(3));
    }

    #[test]
    fn shows_the_image_opaque_with_a_tint_on_its_outermost_pixels() {
        let frame = compose_pin(&solid(60, 40, [255, 0, 0]), 60, 40).expect("compose");
        // Inside: the image as it is (BGRA).
        assert_eq!(px(&frame, 20, 20), [0, 0, 255, 255]);
        // First row and column: a quarter of the glow colour over the image, giving
        // #EA2B3C over pure red.
        assert_eq!(px(&frame, 20, 6), [0x3C, 0x2B, 0xEA, 255]);
        assert_eq!(px(&frame, 6, 20), [0x3C, 0x2B, 0xEA, 255]);
        assert_eq!(px(&frame, 20, 45), [0x3C, 0x2B, 0xEA, 255]);
        // The image's corner gets the tint of its row and of its column.
        let black = compose_pin(&solid(60, 40, [0, 0, 0]), 60, 40).expect("compose");
        assert_eq!(px(&black, 6, 6), [0x69, 0x4B, 0x4B, 255]);
        assert_eq!(px(&black, 20, 6), [0x3C, 0x2B, 0x2B, 255]);
    }

    #[test]
    fn draws_the_close_button_in_the_top_right_corner_of_larger_images() {
        let frame = compose_pin(&solid(100, 60, [0, 0, 0]), 100, 60).expect("compose");
        // Its middle lies 19.5 in from the image's top right corner: window (86.5, 25.5).
        // The middle is on the cross, dark; beside the cross the disc is white.
        assert_eq!(px(&frame, 86, 25), [0x1D, 0x1A, 0x17, 255]);
        assert_eq!(px(&frame, 86, 19), [255, 255, 255, 255]);
        assert_eq!(px(&frame, 80, 25), [255, 255, 255, 255]);
        // The arms run along the diagonals.
        assert_eq!(px(&frame, 83, 22), [0x1D, 0x1A, 0x17, 255]);
        assert_eq!(px(&frame, 89, 22), [0x1D, 0x1A, 0x17, 255]);
        // Ten pixels from the middle the disc ends.
        assert_eq!(px(&frame, 86, 14), [0, 0, 0, 255]);
        assert_eq!(px(&frame, 74, 25), [0, 0, 0, 255]);

        // A tiny image has no button.
        let tiny = compose_pin(&solid(20, 20, [0, 0, 0]), 20, 20).expect("compose");
        assert!((7..25).all(|x| px(&tiny, x, 12) == [0, 0, 0, 255]));
    }

    #[test]
    fn tells_the_close_button_from_the_image_and_the_frame() {
        assert_eq!(pin_hit_test(86, 25, 100, 60), PinHit::Close);
        assert_eq!(pin_hit_test(78, 25, 100, 60), PinHit::Close);
        assert_eq!(pin_hit_test(75, 25, 100, 60), PinHit::Image);
        assert_eq!(pin_hit_test(86, 37, 100, 60), PinHit::Image);
        assert_eq!(pin_hit_test(6, 6, 100, 60), PinHit::Image);
        assert_eq!(pin_hit_test(105, 65, 100, 60), PinHit::Image);
        // The glow is not the pin's to grab.
        assert_eq!(pin_hit_test(5, 30, 100, 60), PinHit::Frame);
        assert_eq!(pin_hit_test(106, 30, 100, 60), PinHit::Frame);
        assert_eq!(pin_hit_test(50, 66, 100, 60), PinHit::Frame);
        assert_eq!(pin_hit_test(-3, -3, 100, 60), PinHit::Frame);
        // Without a button every point of a tiny image is the image.
        assert_eq!(pin_hit_test(16, 16, 20, 20), PinHit::Image);
    }

    #[test]
    fn zooms_by_forty_pixels_of_height_per_notch_as_measured() {
        // 650 x 260 scales down to 150 x 60, where the next notch is refused.
        let sizes: Vec<_> = (-6..=2).map(|n| pin_size_at(650, 260, n)).collect();
        assert_eq!(
            sizes,
            vec![
                None,
                Some((150, 60)),
                Some((250, 100)),
                Some((350, 140)),
                Some((450, 180)),
                Some((550, 220)),
                Some((650, 260)),
                Some((750, 300)),
                Some((850, 340)),
            ]
        );
        // Fourteen notches up were still accepted there: 2050 x 820.
        assert_eq!(pin_size_at(650, 260, 14), Some((2050, 820)));
        // A portrait image: 300 x 400 goes to 330 x 440, 360 x 480, 390 x 520, and down to 210 x 280.
        assert_eq!(pin_size_at(300, 400, 1), Some((330, 440)));
        assert_eq!(pin_size_at(300, 400, 3), Some((390, 520)));
        assert_eq!(pin_size_at(300, 400, -3), Some((210, 280)));
    }

    #[test]
    fn keeps_a_zoomed_pin_within_sensible_bounds() {
        // Our own limits: five times the original height, and sixteen million pixels.
        assert_eq!(pin_size_at(650, 260, 26), Some((3250, 1300)));
        assert_eq!(pin_size_at(650, 260, 27), None);
        assert_eq!(pin_size_at(3000, 2000, 30), Some((4800, 3200)));
        assert_eq!(pin_size_at(3000, 2000, 34), None);
        // Neither side gets smaller than forty pixels; a narrow image stops by its width.
        assert_eq!(pin_size_at(100, 1000, -15), Some((40, 400)));
        assert_eq!(pin_size_at(100, 1000, -16), None);
        // A small image keeps its size when asked for less and can still grow.
        assert_eq!(pin_size_at(30, 30, 0), Some((30, 30)));
        assert_eq!(pin_size_at(30, 30, -1), None);
        assert_eq!(pin_size_at(30, 30, 1), Some((70, 70)));
        assert_eq!(pin_size_at(0, 30, 0), None);
    }

    #[test]
    fn rejects_pictures_whose_size_does_not_match() {
        assert!(compose_pin(&[0; 12], 2, 2).is_err());
        assert!(compose_pin(&[], 0, 4).is_err());
    }
}
