//! Resizing of RGBA pictures: what a pinned image shows after it has been zoomed.

use omniview_core::AppError;

/// One destination pixel of an axis: the first source pixel it draws from and the share each
/// of the following source pixels has in it. The shares add up to one.
struct Tap {
    first: usize,
    weights: Vec<f32>,
}

/// How `dst` pixels are made of `src` pixels along one axis. Shrinking averages every source
/// pixel a destination pixel covers, by the part it covers; enlarging interpolates between the
/// two nearest source pixels.
fn taps(src: usize, dst: usize) -> Vec<Tap> {
    let ratio = src as f64 / dst as f64;
    (0..dst)
        .map(|i| {
            if ratio >= 1.0 {
                let left = i as f64 * ratio;
                let right = left + ratio;
                let first = left.floor() as usize;
                let last = (right.ceil() as usize).clamp(first + 1, src);
                let weights = (first..last)
                    .map(|k| {
                        let covered = (right.min(k as f64 + 1.0) - left.max(k as f64)).max(0.0);
                        (covered / ratio) as f32
                    })
                    .collect();
                Tap { first, weights }
            } else {
                let centre = ((i as f64 + 0.5) * ratio - 0.5).clamp(0.0, (src - 1) as f64);
                let first = (centre.floor() as usize).min(src - 1);
                let part = (centre - first as f64) as f32;
                if first + 1 >= src || part == 0.0 {
                    Tap {
                        first,
                        weights: vec![1.0],
                    }
                } else {
                    Tap {
                        first,
                        weights: vec![1.0 - part, part],
                    }
                }
            }
        })
        .collect()
}

fn checked_len(width: u32, height: u32) -> Result<usize, AppError> {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("picture size overflow"))
}

/// Resizes top-down RGBA pixels to `dst_width` by `dst_height`. The result does not depend on
/// anything but the picture and the two sizes, so a pinned image looks the same whenever it
/// returns to a size.
pub fn resize_rgba(
    rgba: &[u8],
    width: u32,
    height: u32,
    dst_width: u32,
    dst_height: u32,
) -> Result<Vec<u8>, AppError> {
    let expected = checked_len(width, height)?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(AppError::internal("invalid rgba dimensions for resizing"));
    }
    if dst_width == 0 || dst_height == 0 {
        return Err(AppError::internal("cannot resize a picture to nothing"));
    }
    let out_len = checked_len(dst_width, dst_height)?;
    if (width, height) == (dst_width, dst_height) {
        return Ok(rgba.to_vec());
    }
    let (sw, sh) = (width as usize, height as usize);
    let (dw, dh) = (dst_width as usize, dst_height as usize);

    // Across first: every source row becomes a row of the destination width.
    let across = taps(sw, dw);
    let mut rows = vec![0f32; dw * sh * 4];
    for y in 0..sh {
        let src_row = &rgba[y * sw * 4..(y + 1) * sw * 4];
        let dst_row = &mut rows[y * dw * 4..(y + 1) * dw * 4];
        for (x, tap) in across.iter().enumerate() {
            let mut sum = [0f32; 4];
            for (k, weight) in tap.weights.iter().enumerate() {
                let px = &src_row[(tap.first + k) * 4..(tap.first + k) * 4 + 4];
                for (acc, &value) in sum.iter_mut().zip(px) {
                    *acc += f32::from(value) * weight;
                }
            }
            dst_row[x * 4..x * 4 + 4].copy_from_slice(&sum);
        }
    }

    // Then down.
    let down = taps(sh, dh);
    let mut out = vec![0u8; out_len];
    for (y, tap) in down.iter().enumerate() {
        let dst_row = &mut out[y * dw * 4..(y + 1) * dw * 4];
        for x in 0..dw {
            let mut sum = [0f32; 4];
            for (k, weight) in tap.weights.iter().enumerate() {
                let at = ((tap.first + k) * dw + x) * 4;
                for (acc, value) in sum.iter_mut().zip(&rows[at..at + 4]) {
                    *acc += value * weight;
                }
            }
            for (slot, value) in dst_row[x * 4..x * 4 + 4].iter_mut().zip(sum) {
                *slot = value.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gray(values: &[u8]) -> Vec<u8> {
        values.iter().flat_map(|&v| [v, v, v, 255]).collect()
    }

    fn reds(rgba: &[u8]) -> Vec<u8> {
        rgba.as_chunks::<4>().0.iter().map(|px| px[0]).collect()
    }

    #[test]
    fn keeps_a_picture_of_the_same_size_and_rejects_bad_input() {
        let picture = gray(&[1, 2, 3, 4]);
        assert_eq!(
            resize_rgba(&picture, 2, 2, 2, 2).expect("same size"),
            picture
        );
        assert!(resize_rgba(&picture, 2, 2, 0, 2).is_err());
        assert!(resize_rgba(&picture, 3, 2, 2, 2).is_err());
        assert!(resize_rgba(&[], 0, 0, 2, 2).is_err());
    }

    #[test]
    fn shrinking_averages_the_pixels_each_new_pixel_covers() {
        // 4 x 2 -> 2 x 1: each new pixel is the mean of a 2 x 2 block.
        let picture = gray(&[0, 100, 200, 240, 20, 80, 160, 200]);
        assert_eq!(
            reds(&resize_rgba(&picture, 4, 2, 2, 1).expect("halve")),
            vec![50, 200]
        );
        // 3 -> 2: every new pixel covers one and a half old ones.
        let row = gray(&[0, 90, 240]);
        assert_eq!(
            reds(&resize_rgba(&row, 3, 1, 2, 1).expect("3 to 2")),
            vec![30, 190]
        );
        // The alpha channel is averaged like the colours and stays opaque here.
        let halved = resize_rgba(&picture, 4, 2, 2, 1).expect("halve");
        assert!(halved.as_chunks::<4>().0.iter().all(|px| px[3] == 255));
    }

    #[test]
    fn enlarging_interpolates_between_neighbours_and_keeps_the_ends() {
        let row = gray(&[0, 100]);
        // Centres of the four new pixels lie at -0.25, 0.25, 0.75 and 1.25 of the old row.
        assert_eq!(
            reds(&resize_rgba(&row, 2, 1, 4, 1).expect("double")),
            vec![0, 25, 75, 100]
        );
        // A flat picture stays flat at every size.
        let flat = gray(&[77; 6]);
        for (w, h) in [(1, 1), (5, 4), (2, 7), (9, 9)] {
            let out = resize_rgba(&flat, 3, 2, w, h).expect("flat");
            assert_eq!(out.len(), (w * h * 4) as usize);
            assert!(out
                .as_chunks::<4>()
                .0
                .iter()
                .all(|px| *px == [77, 77, 77, 255]));
        }
    }

    #[test]
    fn resizes_both_directions_at_once() {
        // Wider and lower: 2 x 4 -> 4 x 2.
        let picture = gray(&[0, 0, 0, 0, 200, 200, 200, 200]);
        let out = resize_rgba(&picture, 2, 4, 4, 2).expect("mixed");
        assert_eq!(reds(&out), vec![0, 0, 0, 0, 200, 200, 200, 200]);
    }
}
