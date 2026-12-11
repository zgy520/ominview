//! `CF_DIB` encoding for the Windows clipboard.

use omniview_core::AppError;

pub const BITMAPINFOHEADER_SIZE: usize = 40;

fn pixel_bytes(width: u32, height: u32) -> Result<usize, AppError> {
    let bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| AppError::internal("dib size overflow"))?;
    // The header counts the pixel bytes in 32 bits.
    u32::try_from(bytes).map_err(|_| AppError::internal("dib size overflow"))?;
    Ok(bytes)
}

/// Size in bytes of the `CF_DIB` of a picture of `width` by `height` pixels.
pub fn cf_dib_len(width: u32, height: u32) -> Result<usize, AppError> {
    pixel_bytes(width, height)?
        .checked_add(BITMAPINFOHEADER_SIZE)
        .ok_or_else(|| AppError::internal("dib size overflow"))
}

/// Converts top-down RGBA pixels into a bottom-up 32-bit `CF_DIB` buffer (`BITMAPINFOHEADER`
/// followed by BGRA rows), the form chat apps, office suites, Paint and browsers all accept.
pub fn rgba_to_cf_dib(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, AppError> {
    if width == 0 || height == 0 || pixel_bytes(width, height)? != rgba.len() {
        return Err(AppError::internal("invalid rgba dimensions for CF_DIB"));
    }
    let mut out = vec![0u8; cf_dib_len(width, height)?];
    write_cf_dib(width, height, rgba, &mut out)?;
    Ok(out)
}

/// As [`rgba_to_cf_dib`], written into `out`, which must be [`cf_dib_len`] bytes long: a long
/// picture goes straight into the memory the clipboard takes over.
pub fn write_cf_dib(width: u32, height: u32, rgba: &[u8], out: &mut [u8]) -> Result<(), AppError> {
    let expected = pixel_bytes(width, height)?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(AppError::internal("invalid rgba dimensions for CF_DIB"));
    }
    if out.len() != BITMAPINFOHEADER_SIZE + expected {
        return Err(AppError::internal("CF_DIB buffer has the wrong size"));
    }
    out[..BITMAPINFOHEADER_SIZE].fill(0);
    // BITMAPINFOHEADER (40 bytes, little-endian)
    out[0..4].copy_from_slice(&(BITMAPINFOHEADER_SIZE as u32).to_le_bytes()); // biSize
    out[4..8].copy_from_slice(&(width as i32).to_le_bytes()); // biWidth
    out[8..12].copy_from_slice(&(height as i32).to_le_bytes()); // biHeight (positive = bottom-up)
    out[12..14].copy_from_slice(&1u16.to_le_bytes()); // biPlanes
    out[14..16].copy_from_slice(&32u16.to_le_bytes()); // biBitCount
    out[16..20].copy_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    out[20..24].copy_from_slice(&(expected as u32).to_le_bytes()); // biSizeImage

    let row_bytes = (width as usize) * 4;
    for y in 0..(height as usize) {
        let src_row = &rgba[y * row_bytes..(y + 1) * row_bytes];
        let dst_y = (height as usize) - 1 - y;
        let dst_row = &mut out[BITMAPINFOHEADER_SIZE + dst_y * row_bytes
            ..BITMAPINFOHEADER_SIZE + (dst_y + 1) * row_bytes];
        for (src_px, dst_px) in src_row
            .as_chunks::<4>()
            .0
            .iter()
            .zip(dst_row.as_chunks_mut::<4>().0.iter_mut())
        {
            // RGBA -> BGRA, written opaque: many paste targets ignore or mishandle alpha.
            dst_px[0] = src_px[2];
            dst_px[1] = src_px[1];
            dst_px[2] = src_px[0];
            dst_px[3] = 255;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_a_bottom_up_bgra_dib() {
        // 2x2 image: top row red / green, bottom row blue / half-transparent white.
        let rgba: Vec<u8> = vec![
            255, 0, 0, 255, 0, 255, 0, 255, // y = 0
            0, 0, 255, 255, 255, 255, 255, 128, // y = 1
        ];
        let dib = rgba_to_cf_dib(2, 2, &rgba).expect("encode cf_dib");
        assert_eq!(dib.len(), BITMAPINFOHEADER_SIZE + 16);
        assert_eq!(u32::from_le_bytes([dib[0], dib[1], dib[2], dib[3]]), 40);
        assert_eq!(i32::from_le_bytes([dib[4], dib[5], dib[6], dib[7]]), 2);
        assert_eq!(i32::from_le_bytes([dib[8], dib[9], dib[10], dib[11]]), 2);
        // Bottom-up: the DIB starts with image row y = 1 (blue, as BGRA).
        assert_eq!(&dib[40..44], &[255, 0, 0, 255]);
        // The half-transparent white pixel is written opaque.
        assert_eq!(&dib[44..48], &[255, 255, 255, 255]);
        // The second DIB row is image row y = 0 (red, as BGRA).
        assert_eq!(&dib[48..52], &[0, 0, 255, 255]);

        assert!(rgba_to_cf_dib(2, 2, &rgba[..12]).is_err());
        assert!(rgba_to_cf_dib(0, 2, &[]).is_err());

        // Written into memory handed in: the same bytes, whatever was there before.
        assert_eq!(cf_dib_len(2, 2).expect("len"), dib.len());
        let mut out = vec![0xAAu8; dib.len()];
        write_cf_dib(2, 2, &rgba, &mut out).expect("write cf_dib");
        assert_eq!(out, dib);
        assert!(write_cf_dib(2, 2, &rgba, &mut out[1..]).is_err());
        assert!(cf_dib_len(u32::MAX, u32::MAX).is_err());
    }
}
