//! PNG encoding of snapshot pictures: what a pinned image saves, and later the long picture of
//! a scrolling capture.

use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};
use omniview_core::AppError;

/// Encodes top-down RGBA pixels as a PNG file. The picture is written opaque: a capture has no
/// transparency, and viewers disagree on what to show for a transparent screenshot.
pub fn encode_png_rgba(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, AppError> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("png size overflow"))?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(AppError::internal("invalid rgba dimensions for PNG"));
    }
    let mut rgb = Vec::with_capacity(expected / 4 * 3);
    for px in rgba.as_chunks::<4>().0 {
        rgb.extend_from_slice(&px[..3]);
    }
    let mut out = Vec::new();
    PngEncoder::new_with_quality(&mut out, CompressionType::Default, FilterType::Adaptive)
        .write_image(&rgb, width, height, ExtendedColorType::Rgb8)
        .map_err(|e| AppError::internal(format!("encode png: {e}")))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_a_png_that_decodes_to_the_same_opaque_pixels() {
        // 3 x 2, with one half-transparent pixel: it is saved opaque.
        let rgba: Vec<u8> = vec![
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128, // y = 0
            10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, // y = 1
        ];
        let png = encode_png_rgba(&rgba, 3, 2).expect("encode");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");

        let decoded = image::load_from_memory(&png).expect("decode");
        assert_eq!((decoded.width(), decoded.height()), (3, 2));
        assert_eq!(
            decoded.to_rgb8().into_raw(),
            vec![255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30, 40, 50, 60, 70, 80, 90]
        );
        assert_eq!(decoded.color(), image::ColorType::Rgb8);
    }

    #[test]
    fn rejects_pictures_whose_size_does_not_match() {
        assert!(encode_png_rgba(&[0; 12], 2, 2).is_err());
        assert!(encode_png_rgba(&[], 0, 3).is_err());
    }
}
