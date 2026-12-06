use crate::exif_meta::{extract_exif, orientation_swaps_axes, ImageExifMetadata};
use crate::svg_sanitize::sanitize_svg;
use crate::tile_pyramid::{
    apply_exif_orientation, build_decode_limits, decode_with_limits, encode_png, TilePyramid,
    PREVIEW_MAX_EDGE, TILE_SIZE, TILE_THRESHOLD,
};
use image::{AnimationDecoder, ImageDecoder, ImageFormat, ImageReader};
use omniview_core::{
    AppError, AssetPayload, AssetProvider, DocumentCapabilities, DocumentMetadata, DocumentSession,
    InvokeContext, OutlineNode, ResourceHandle, TextChunk, VfsAccessor,
};
use serde::{Deserialize, Serialize};
use std::io::{BufReader, Cursor, Read};
use std::sync::Arc;

const SMALL_IMAGE_THRESHOLD: u64 = 4 * 1024 * 1024;
const HEADER_SAMPLE_BYTES: usize = 256 * 1024;
const MAX_SVG_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageDocumentInfo {
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub color_space: String,
    pub file_size: u64,
    pub is_animated: bool,
    pub is_svg: bool,
    pub is_tiled: bool,
    pub tile_size: u32,
    pub tile_cols: u32,
    pub tile_rows: u32,
    pub preview_width: u32,
    pub preview_height: u32,
    pub exif: ImageExifMetadata,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageAssetKind {
    Raw,
    Preview,
    Tile { z: u32, x: u32, y: u32 },
}

enum ImagePayload {
    InMemory {
        bytes: Vec<u8>,
        mime: &'static str,
    },
    StreamHandle {
        handle: Arc<dyn ResourceHandle>,
        mime: &'static str,
    },
    Tiled(TilePyramid),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageSiblingItem {
    pub uri: String,
    pub display_name: String,
}

pub struct ImageViewerSession {
    title: String,
    info: ImageDocumentInfo,
    payload: ImagePayload,
    vfs: Option<Arc<dyn VfsAccessor>>,
}

impl ImageViewerSession {
    pub(crate) fn set_vfs(&mut self, vfs: Arc<dyn VfsAccessor>) {
        self.vfs = Some(vfs);
    }
    pub fn open(handle: Arc<dyn ResourceHandle>, mime_or_ext: &str) -> Result<Self, AppError> {
        let ext_lower = mime_or_ext.to_ascii_lowercase();
        let title = handle
            .uri()
            .as_str()
            .rsplit('/')
            .next()
            .unwrap_or("image")
            .to_string();
        let file_size_hint = handle.size_bytes();

        if ext_lower == "svg" {
            if let Some(sz) = file_size_hint {
                if sz > MAX_SVG_BYTES {
                    return Err(AppError::corrupted_document("SVG exceeds 32 MB limit"));
                }
            }
            let raw = read_all(handle.as_ref(), file_size_hint)?;
            let actual_size = raw.len() as u64;
            let (sanitized, w, h) = sanitize_svg(&raw)?;
            let info = ImageDocumentInfo {
                width: w,
                height: h,
                format: "SVG".to_string(),
                color_space: "Vector".to_string(),
                file_size: actual_size,
                is_animated: false,
                is_svg: true,
                is_tiled: false,
                tile_size: TILE_SIZE,
                tile_cols: 0,
                tile_rows: 0,
                preview_width: w,
                preview_height: h,
                exif: ImageExifMetadata::default(),
            };
            return Ok(Self {
                title,
                info,
                payload: ImagePayload::InMemory {
                    bytes: sanitized,
                    mime: "image/svg+xml",
                },
                vfs: None,
            });
        }

        let is_small = file_size_hint
            .map(|sz| sz < SMALL_IMAGE_THRESHOLD)
            .unwrap_or(false);

        let small_bytes = if is_small {
            Some(read_all(handle.as_ref(), file_size_hint)?)
        } else {
            None
        };

        let header_sample = match &small_bytes {
            Some(bytes) => &bytes[..bytes.len().min(HEADER_SAMPLE_BYTES)],
            None => &[],
        };

        let owned_sample;
        let exif_bytes: &[u8] = if small_bytes.is_some() {
            header_sample
        } else {
            owned_sample = read_up_to(handle.as_ref(), HEADER_SAMPLE_BYTES)?;
            &owned_sample
        };
        let exif = extract_exif(exif_bytes);

        let format_hint = format_from_ext(&ext_lower);
        let (raw_w, raw_h, color_space, detected_fmt, is_animated) =
            probe_raster_metadata(handle.as_ref(), small_bytes.as_deref(), format_hint)?;

        let (width, height) = if orientation_swaps_axes(exif.orientation) {
            (raw_h, raw_w)
        } else {
            (raw_w, raw_h)
        };

        let actual_size = small_bytes
            .as_ref()
            .map(|b| b.len() as u64)
            .or(file_size_hint)
            .unwrap_or(0);

        let is_tiled = width.max(height) > TILE_THRESHOLD;
        let (tile_cols, tile_rows, preview_width, preview_height) = if is_tiled {
            let cols = width.div_ceil(TILE_SIZE);
            let rows = height.div_ceil(TILE_SIZE);
            let scale = f64::from(PREVIEW_MAX_EDGE) / f64::from(width.max(height));
            let pw = (f64::from(width) * scale).round().max(1.0) as u32;
            let ph = (f64::from(height) * scale).round().max(1.0) as u32;
            (cols, rows, pw, ph)
        } else {
            (0, 0, width, height)
        };

        let format_label = format_display_name(detected_fmt, &ext_lower);
        let info = ImageDocumentInfo {
            width,
            height,
            format: format_label.to_string(),
            color_space,
            file_size: actual_size,
            is_animated,
            is_svg: false,
            is_tiled,
            tile_size: TILE_SIZE,
            tile_cols,
            tile_rows,
            preview_width,
            preview_height,
            exif: exif.clone(),
        };

        if is_tiled {
            return Ok(Self {
                title,
                info,
                payload: ImagePayload::Tiled(TilePyramid::new(
                    handle,
                    exif.orientation,
                    detected_fmt,
                )),
                vfs: None,
            });
        }

        // TIFF is not decoded natively by WebView2; convert <= 4096px TIFF to PNG bytes in memory.
        if detected_fmt == Some(ImageFormat::Tiff) || ext_lower == "tiff" || ext_lower == "tif" {
            let decoded = match &small_bytes {
                Some(bytes) => {
                    let mut r = ImageReader::new(Cursor::new(bytes.as_slice()));
                    r.set_format(ImageFormat::Tiff);
                    r.limits(build_decode_limits());
                    r.decode()
                        .map_err(|e| AppError::corrupted_document(format!("decode tiff: {e}")))?
                }
                None => decode_with_limits(handle.as_ref(), Some(ImageFormat::Tiff))?,
            };
            let oriented = apply_exif_orientation(decoded, exif.orientation);
            let png_bytes = encode_png(&oriented)?;
            return Ok(Self {
                title,
                info,
                payload: ImagePayload::InMemory {
                    bytes: png_bytes,
                    mime: "image/png",
                },
                vfs: None,
            });
        }

        let mime = mime_for_raster(detected_fmt, &ext_lower);
        let payload = match small_bytes {
            Some(bytes) => ImagePayload::InMemory { bytes, mime },
            None => ImagePayload::StreamHandle { handle, mime },
        };
        Ok(Self {
            title,
            info,
            payload,
            vfs: None,
        })
    }

    pub fn info(&self) -> ImageDocumentInfo {
        self.info.clone()
    }

    pub fn read_asset(&self, kind: ImageAssetKind) -> Result<(Vec<u8>, &'static str), AppError> {
        match (&self.payload, kind) {
            (
                ImagePayload::InMemory { bytes, mime },
                ImageAssetKind::Raw | ImageAssetKind::Preview,
            ) => Ok((bytes.clone(), *mime)),
            (
                ImagePayload::StreamHandle { handle, mime },
                ImageAssetKind::Raw | ImageAssetKind::Preview,
            ) => {
                let bytes = read_all(handle.as_ref(), handle.size_bytes())?;
                Ok((bytes, *mime))
            }
            (ImagePayload::Tiled(pyramid), ImageAssetKind::Preview) => {
                Ok((pyramid.preview_png()?, "image/png"))
            }
            (ImagePayload::Tiled(pyramid), ImageAssetKind::Tile { z, x, y }) => {
                Ok((pyramid.tile_png(z, x, y)?, "image/png"))
            }
            (ImagePayload::Tiled(pyramid), ImageAssetKind::Raw) => {
                Ok((pyramid.preview_png()?, "image/png"))
            }
            (_, ImageAssetKind::Tile { .. }) => {
                Err(AppError::invalid_uri("tiles only valid for tiled images"))
            }
        }
    }
}

fn probe_raster_metadata(
    handle: &dyn ResourceHandle,
    small_bytes: Option<&[u8]>,
    format_hint: Option<ImageFormat>,
) -> Result<(u32, u32, String, Option<ImageFormat>, bool), AppError> {
    match small_bytes {
        Some(bytes) => inspect_reader(Cursor::new(bytes), format_hint, Some(bytes)),
        None => inspect_reader(
            BufReader::new(handle.open_seekable_reader()?),
            format_hint,
            None,
        ),
    }
}

impl AssetProvider for ImageViewerSession {
    fn read_asset(
        &self,
        sub_path: &str,
        _query: Option<&str>,
        _ctx: &InvokeContext<'_>,
    ) -> Result<AssetPayload, AppError> {
        let parts: Vec<&str> = sub_path
            .trim_start_matches('/')
            .split('/')
            .filter(|s| !s.is_empty())
            .collect();
        let kind = match parts.as_slice() {
            ["raw"] => ImageAssetKind::Raw,
            ["preview"] => ImageAssetKind::Preview,
            ["tile", z, x, y] => {
                let z = z
                    .parse::<u32>()
                    .map_err(|_| AppError::invalid_uri(sub_path))?;
                let x = x
                    .parse::<u32>()
                    .map_err(|_| AppError::invalid_uri(sub_path))?;
                let y = y
                    .parse::<u32>()
                    .map_err(|_| AppError::invalid_uri(sub_path))?;
                ImageAssetKind::Tile { z, x, y }
            }
            _ => return Err(AppError::invalid_uri(sub_path)),
        };
        let (bytes, mime) = self.read_asset(kind)?;
        Ok(AssetPayload::from_vec(bytes, mime))
    }
}

impl DocumentSession for ImageViewerSession {
    fn viewer_kind(&self) -> &'static str {
        "image"
    }

    fn capabilities(&self) -> DocumentCapabilities {
        DocumentCapabilities {
            read: true,
            search: false,
            outline: false,
            text_extract: false,
            edit: false,
            export: false,
        }
    }

    fn metadata(&self) -> Result<DocumentMetadata, AppError> {
        Ok(DocumentMetadata {
            title: self.title.clone(),
            mime_or_ext: self.info.format.to_ascii_lowercase(),
            size_bytes: Some(self.info.file_size),
        })
    }

    fn outline(&self) -> Result<Vec<OutlineNode>, AppError> {
        Ok(Vec::new())
    }

    fn extract_text_stream(
        &self,
        _sink: &mut dyn FnMut(TextChunk) -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        Ok(())
    }

    fn invoke(
        self: Arc<Self>,
        action: &str,
        _payload: serde_json::Value,
        ctx: &InvokeContext<'_>,
    ) -> Result<serde_json::Value, AppError> {
        let to_json = |val: Result<serde_json::Value, serde_json::Error>| {
            val.map_err(|e| AppError::internal(format!("serialize image response: {e}")))
        };
        match action {
            "image.get_info" => to_json(serde_json::to_value(self.info())),
            "image.list_siblings" => {
                let siblings = match &self.vfs {
                    Some(vfs) => crate::provider::list_siblings_via_vfs(vfs.as_ref(), ctx.doc_uri)?,
                    None => vec![ImageSiblingItem {
                        uri: ctx.doc_uri.as_str().to_string(),
                        display_name: self.title.clone(),
                    }],
                };
                to_json(serde_json::to_value(siblings))
            }
            _ => Err(AppError::unsupported_action("image", action)),
        }
    }

    fn as_asset_provider(&self) -> Option<&dyn AssetProvider> {
        Some(self)
    }
}

fn inspect_reader<R: std::io::BufRead + std::io::Seek>(
    reader: R,
    format_hint: Option<ImageFormat>,
    small_bytes: Option<&[u8]>,
) -> Result<(u32, u32, String, Option<ImageFormat>, bool), AppError> {
    let mut configured = ImageReader::new(reader)
        .with_guessed_format()
        .map_err(|e| AppError::corrupted_document(format!("guess image format: {e}")))?;
    if configured.format().is_none() {
        if let Some(fmt) = format_hint {
            configured.set_format(fmt);
        }
    }
    let detected = configured.format();
    configured.limits(build_decode_limits());
    let decoder = configured
        .into_decoder()
        .map_err(|e| AppError::corrupted_document(format!("corrupted image header: {e}")))?;
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 || w > 24_000 || h > 24_000 {
        return Err(AppError::corrupted_document(format!(
            "invalid image dimensions {w}x{h}"
        )));
    }
    let color = format!("{:?}", decoder.color_type());
    let is_animated = if detected == Some(ImageFormat::Gif) {
        if let Some(bytes) = small_bytes {
            image::codecs::gif::GifDecoder::new(Cursor::new(bytes))
                .map(|gd| gd.into_frames().take(2).count() > 1)
                .unwrap_or(false)
        } else {
            false
        }
    } else {
        false
    };
    Ok((w, h, color, detected, is_animated))
}

fn read_all(handle: &dyn ResourceHandle, size_hint: Option<u64>) -> Result<Vec<u8>, AppError> {
    let mut reader = handle.open_reader()?;
    let mut buf = Vec::with_capacity(size_hint.unwrap_or(4096).min(32 * 1024 * 1024) as usize);
    reader
        .read_to_end(&mut buf)
        .map_err(|e| AppError::internal(format!("read image bytes: {e}")))?;
    Ok(buf)
}

fn read_up_to(handle: &dyn ResourceHandle, limit: usize) -> Result<Vec<u8>, AppError> {
    let mut reader = handle.open_reader()?;
    let mut buf = vec![0u8; limit];
    let mut total = 0usize;
    while total < limit {
        let n = reader
            .read(&mut buf[total..])
            .map_err(|e| AppError::internal(format!("read header bytes: {e}")))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

fn format_from_ext(ext: &str) -> Option<ImageFormat> {
    match ext {
        "png" => Some(ImageFormat::Png),
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "webp" => Some(ImageFormat::WebP),
        "gif" => Some(ImageFormat::Gif),
        "bmp" => Some(ImageFormat::Bmp),
        "ico" => Some(ImageFormat::Ico),
        "tif" | "tiff" => Some(ImageFormat::Tiff),
        _ => None,
    }
}

fn format_display_name(fmt: Option<ImageFormat>, ext: &str) -> &'static str {
    match fmt {
        Some(ImageFormat::Png) => "PNG",
        Some(ImageFormat::Jpeg) => "JPEG",
        Some(ImageFormat::WebP) => "WebP",
        Some(ImageFormat::Gif) => "GIF",
        Some(ImageFormat::Bmp) => "BMP",
        Some(ImageFormat::Ico) => "ICO",
        Some(ImageFormat::Tiff) => "TIFF",
        _ => match ext {
            "jpg" | "jpeg" => "JPEG",
            "webp" => "WebP",
            "gif" => "GIF",
            "bmp" => "BMP",
            "ico" => "ICO",
            "tif" | "tiff" => "TIFF",
            _ => "PNG",
        },
    }
}

fn mime_for_raster(fmt: Option<ImageFormat>, ext: &str) -> &'static str {
    match fmt {
        Some(ImageFormat::Png) => "image/png",
        Some(ImageFormat::Jpeg) => "image/jpeg",
        Some(ImageFormat::WebP) => "image/webp",
        Some(ImageFormat::Gif) => "image/gif",
        Some(ImageFormat::Bmp) => "image/bmp",
        Some(ImageFormat::Ico) => "image/x-icon",
        Some(ImageFormat::Tiff) => "image/png",
        _ => match ext {
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            "ico" => "image/x-icon",
            _ => "image/png",
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use omniview_core::{ErrorCode, ReadSeek, ResourceUri};
    use std::path::Path;

    struct MemImageHandle {
        uri: ResourceUri,
        bytes: Arc<Vec<u8>>,
    }

    impl ResourceHandle for MemImageHandle {
        fn uri(&self) -> &ResourceUri {
            &self.uri
        }
        fn try_local_path(&self) -> Option<&Path> {
            None
        }
        fn size_bytes(&self) -> Option<u64> {
            Some(self.bytes.len() as u64)
        }
        fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
            Ok(Box::new(Cursor::new(self.bytes.as_ref().clone())))
        }
        fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
            Ok(Box::new(Cursor::new(self.bytes.as_ref().clone())))
        }
    }

    fn handle_for(name: &str, bytes: Vec<u8>) -> Arc<dyn ResourceHandle> {
        Arc::new(MemImageHandle {
            uri: ResourceUri::parse(&format!("file:///D:/{name}")).unwrap(),
            bytes: Arc::new(bytes),
        })
    }

    #[test]
    fn rejects_corrupted_png_with_corrupted_document_error() {
        let h = handle_for("corrupted.png", b"\x89PNG\r\n\x1a\nbad".to_vec());
        let err = match ImageViewerSession::open(h, "png") {
            Ok(_) => panic!("corrupted png must fail"),
            Err(e) => e,
        };
        assert_eq!(err.code, ErrorCode::CorruptedDocument);
    }

    #[test]
    fn opens_synthetic_tiled_image_and_serves_preview_and_tiles() {
        let img = image::DynamicImage::new_rgb8(4200, 4100);
        let mut raw = Vec::new();
        img.write_to(&mut Cursor::new(&mut raw), ImageFormat::Png)
            .expect("encode 4200x4100 png");

        let session =
            ImageViewerSession::open(handle_for("large.png", raw), "png").expect("open tiled");
        let info = session.info();
        assert!(info.is_tiled);
        assert_eq!((info.width, info.height), (4200, 4100));
        assert_eq!(info.tile_size, TILE_SIZE);
        assert_eq!(info.tile_cols, 4200u32.div_ceil(TILE_SIZE));
        assert_eq!(info.tile_rows, 4100u32.div_ceil(TILE_SIZE));

        let (preview, mime_p) = session
            .read_asset(ImageAssetKind::Preview)
            .expect("preview");
        assert_eq!(mime_p, "image/png");
        assert!(preview.starts_with(b"\x89PNG\r\n\x1a\n"));

        let (tile, mime_t) = session
            .read_asset(ImageAssetKind::Tile { z: 0, x: 1, y: 1 })
            .expect("tile");
        assert_eq!(mime_t, "image/png");
        assert!(tile.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
