use crate::session::SharedThumbCache;
use crate::tile_pyramid::{ByteLruCache, MAX_THUMB_CACHE_BYTES};
use crate::{ImageSiblingItem, ImageViewerSession};
use omniview_core::{
    AppError, CancelToken, DocumentProvider, DocumentSession, OpenRequest, ProviderInvokeContext,
    ResourceHandle, ResourceUri, VfsAccessor,
};
use serde::Deserialize;
use std::collections::VecDeque;
use std::io::Read;
use std::sync::{Arc, Mutex};

type ImagePrefetchQueue = Arc<Mutex<VecDeque<(String, Arc<ImageViewerSession>)>>>;

pub struct ImageViewerProvider {
    vfs: Option<Arc<dyn VfsAccessor>>,
    prefetch_cache: ImagePrefetchQueue,
    prefetch_cancel: Mutex<CancelToken>,
    thumb_cache: SharedThumbCache,
}

impl ImageViewerProvider {
    pub fn new(vfs: Option<Arc<dyn VfsAccessor>>) -> Self {
        Self {
            vfs,
            prefetch_cache: Arc::new(Mutex::new(VecDeque::with_capacity(4))),
            prefetch_cancel: Mutex::new(CancelToken::new()),
            thumb_cache: Arc::new(Mutex::new(ByteLruCache::new(MAX_THUMB_CACHE_BYTES))),
        }
    }

    pub fn prefetch(&self, uris: Vec<String>) {
        let Some(vfs) = self.vfs.as_ref().map(Arc::clone) else {
            return;
        };
        let cancel = {
            let mut guard = self
                .prefetch_cancel
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            guard.cancel();
            let next = CancelToken::new();
            *guard = next.clone();
            next
        };
        let cache = Arc::clone(&self.prefetch_cache);
        let thumb_cache = Arc::clone(&self.thumb_cache);
        std::thread::spawn(move || {
            for raw in uris.into_iter().take(4) {
                if cancel.is_cancelled() {
                    break;
                }
                let Ok(uri) = ResourceUri::parse(&raw) else {
                    continue;
                };
                {
                    let guard = cache.lock().unwrap_or_else(|p| p.into_inner());
                    if guard.iter().any(|(u, _)| u == uri.as_str()) {
                        continue;
                    }
                }
                let Ok(handle) = vfs.open_read(&uri) else {
                    continue;
                };
                let Some(mime_or_ext) = sniff_image_handle(handle.as_ref()) else {
                    continue;
                };
                let handle_arc: Arc<dyn ResourceHandle> = Arc::from(handle);
                if let Ok(mut session) = ImageViewerSession::open(handle_arc, &mime_or_ext) {
                    session.set_vfs(Arc::clone(&vfs));
                    session.set_thumb_cache(Arc::clone(&thumb_cache));
                    let mut guard = cache.lock().unwrap_or_else(|p| p.into_inner());
                    if !guard.iter().any(|(u, _)| u == uri.as_str()) {
                        if guard.len() >= 4 {
                            guard.pop_front();
                        }
                        guard.push_back((uri.as_str().to_string(), Arc::new(session)));
                    }
                }
            }
        });
    }
}

#[derive(Deserialize)]
struct PrefetchArgs {
    uris: Vec<String>,
}

impl DocumentProvider for ImageViewerProvider {
    fn id(&self) -> &'static str {
        "omniview.viewer.image"
    }

    fn viewer_kind(&self) -> &'static str {
        "image"
    }

    fn sniff_magic(&self, header: &[u8], _ext: Option<&str>) -> Option<String> {
        sniff_image_magic(header)
    }

    fn match_extension(&self, ext: &str) -> Option<String> {
        match_image_ext(ext)
    }

    fn open(&self, req: &OpenRequest<'_>) -> Result<Arc<dyn DocumentSession>, AppError> {
        let cached = {
            let mut cache = self
                .prefetch_cache
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            cache
                .iter()
                .position(|(u, _)| u == req.uri.as_str())
                .and_then(|pos| cache.remove(pos))
                .map(|(_, s)| s)
        };
        let session = match cached {
            Some(s) => s,
            None => {
                let mut opened =
                    ImageViewerSession::open(Arc::clone(&req.handle), req.mime_or_ext)?;
                if let Some(vfs) = &self.vfs {
                    opened.set_vfs(Arc::clone(vfs));
                }
                opened.set_thumb_cache(Arc::clone(&self.thumb_cache));
                Arc::new(opened)
            }
        };
        Ok(session)
    }

    fn invoke_provider(
        &self,
        action: &str,
        payload: serde_json::Value,
        _ctx: &ProviderInvokeContext,
    ) -> Result<serde_json::Value, AppError> {
        match action {
            "image.prefetch" => {
                let args: PrefetchArgs = serde_json::from_value(payload)
                    .map_err(|e| AppError::internal(format!("invalid image.prefetch: {e}")))?;
                self.prefetch(args.uris);
                Ok(serde_json::Value::Null)
            }
            _ => Err(AppError::unsupported_action("image", action)),
        }
    }
}

pub(crate) fn sniff_image_magic(header: &[u8]) -> Option<String> {
    if header.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png".into());
    }
    if header.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpeg".into());
    }
    if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        return Some("gif".into());
    }
    if header.len() >= 12 && &header[..4] == b"RIFF" && &header[8..12] == b"WEBP" {
        return Some("webp".into());
    }
    if header.starts_with(b"BM") && header.len() >= 14 {
        return Some("bmp".into());
    }
    if header.starts_with(&[0x49, 0x49, 0x2A, 0x00])
        || header.starts_with(&[0x4D, 0x4D, 0x00, 0x2A])
    {
        return Some("tiff".into());
    }
    if header.starts_with(&[0x00, 0x00, 0x01, 0x00]) && header.len() >= 6 {
        return Some("ico".into());
    }
    None
}

pub(crate) fn match_image_ext(ext: &str) -> Option<String> {
    match ext {
        "svg" => Some("svg".into()),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tiff" | "tif" | "ico" => {
            Some(ext.to_string())
        }
        _ => None,
    }
}

pub(crate) fn is_supported_image_name(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    match_image_ext(&ext.to_ascii_lowercase()).is_some()
}

fn sniff_image_handle(handle: &dyn ResourceHandle) -> Option<String> {
    let mut reader = handle.open_reader().ok()?;
    let mut buf = [0u8; 32];
    let n = reader.read(&mut buf).ok()?;
    if let Some(m) = sniff_image_magic(&buf[..n]) {
        return Some(m);
    }
    let path_part = handle.uri().as_str().split(['?', '#']).next()?;
    let last_seg = path_part.rsplit('/').next()?;
    let (_, ext) = last_seg.rsplit_once('.')?;
    match_image_ext(&ext.to_ascii_lowercase())
}

pub(crate) fn list_siblings_via_vfs(
    vfs: &dyn VfsAccessor,
    uri: &ResourceUri,
) -> Result<Vec<ImageSiblingItem>, AppError> {
    let entry = vfs.stat(uri)?;
    let Some(parent_uri) = entry.parent_uri else {
        return Ok(vec![ImageSiblingItem {
            uri: uri.as_str().to_string(),
            display_name: entry.name,
        }]);
    };
    let entries = vfs.list_dir(&parent_uri)?;
    let mut siblings: Vec<ImageSiblingItem> = entries
        .into_iter()
        .filter(|e| e.kind == omniview_core::ResourceKind::File && is_supported_image_name(&e.name))
        .map(|e| ImageSiblingItem {
            uri: e.uri.as_str().to_string(),
            display_name: e.name,
        })
        .collect();
    if siblings.is_empty() {
        siblings.push(ImageSiblingItem {
            uri: uri.as_str().to_string(),
            display_name: entry.name,
        });
    }
    Ok(siblings)
}
