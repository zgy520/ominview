use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use omniview_core::{AppError, ResourceHandle};
use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::io::{BufReader, Cursor};
use std::sync::{Arc, Mutex};

pub const TILE_THRESHOLD: u32 = 4096;
pub const PREVIEW_MAX_EDGE: u32 = 1600;
pub const THUMB_MAX_EDGE: u32 = 180;
pub const TILE_SIZE: u32 = 512;
pub const MAX_TILE_CACHE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_THUMB_CACHE_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_DECODE_DIMENSION: u32 = 24_000;
pub const MAX_DECODE_ALLOC_BYTES: u64 = 512 * 1024 * 1024;

pub fn build_decode_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_DIMENSION);
    limits.max_image_height = Some(MAX_DECODE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    limits
}

/// Applies EXIF orientation transform (1..=8) to a decoded `DynamicImage`.
pub fn apply_exif_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

pub fn encode_png(img: &DynamicImage) -> Result<Vec<u8>, AppError> {
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png)
        .map_err(|e| AppError::internal(format!("encode png: {e}")))?;
    Ok(out.into_inner())
}

pub fn decode_with_limits(
    handle: &dyn ResourceHandle,
    format_hint: Option<ImageFormat>,
) -> Result<DynamicImage, AppError> {
    let reader = BufReader::new(handle.open_seekable_reader()?);
    let mut img_reader = ImageReader::new(reader);
    if let Some(fmt) = format_hint {
        img_reader.set_format(fmt);
    } else {
        img_reader = img_reader
            .with_guessed_format()
            .map_err(|e| AppError::corrupted_document(format!("guess image format: {e}")))?;
    }
    img_reader.limits(build_decode_limits());
    let decoder = img_reader
        .into_decoder()
        .map_err(|e| AppError::corrupted_document(format!("image decoder: {e}")))?;
    let (w, h) = decoder.dimensions();
    let bpp = u64::from(decoder.color_type().bytes_per_pixel().max(1));
    let estimated_bytes = u64::from(w) * u64::from(h) * bpp;
    if w == 0
        || h == 0
        || w > MAX_DECODE_DIMENSION
        || h > MAX_DECODE_DIMENSION
        || estimated_bytes > MAX_DECODE_ALLOC_BYTES
    {
        return Err(AppError::corrupted_document(format!(
            "image dimensions {w}x{h} exceed safety limits"
        )));
    }
    DynamicImage::from_decoder(decoder)
        .map_err(|e| AppError::corrupted_document(format!("decode image: {e}")))
}

pub struct ByteLruCache<K> {
    map: HashMap<K, Vec<u8>>,
    order: VecDeque<K>,
    total_bytes: usize,
    max_bytes: usize,
}

impl<K: Eq + Hash + Clone> ByteLruCache<K> {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            total_bytes: 0,
            max_bytes,
        }
    }

    pub fn get(&mut self, key: &K) -> Option<Vec<u8>> {
        if let Some(val) = self.map.get(key).cloned() {
            if let Some(pos) = self.order.iter().position(|k| k == key) {
                self.order.remove(pos);
            }
            self.order.push_back(key.clone());
            return Some(val);
        }
        None
    }

    pub fn insert(&mut self, key: K, bytes: Vec<u8>) {
        if bytes.len() > self.max_bytes {
            return;
        }
        if let Some(old) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        while self.total_bytes + bytes.len() > self.max_bytes {
            let Some(evict_key) = self.order.pop_front() else {
                break;
            };
            if let Some(evicted) = self.map.remove(&evict_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            }
        }
        self.total_bytes += bytes.len();
        self.map.insert(key.clone(), bytes);
        self.order.push_back(key);
    }
}

pub fn resize_max_edge(img: &DynamicImage, max_edge: u32) -> DynamicImage {
    let (w, h) = (img.width(), img.height());
    let cur_max = w.max(h);
    if cur_max <= max_edge {
        return img.clone();
    }
    let scale = f64::from(max_edge) / f64::from(cur_max);
    let tw = (f64::from(w) * scale).round().max(1.0) as u32;
    let th = (f64::from(h) * scale).round().max(1.0) as u32;
    img.resize(tw, th, FilterType::Triangle)
}

pub struct TilePyramid {
    handle: Arc<dyn ResourceHandle>,
    orientation: u32,
    format_hint: Option<ImageFormat>,
    decoded: Mutex<Option<Arc<DynamicImage>>>,
    preview_cache: Mutex<Option<Vec<u8>>>,
    tile_cache: Mutex<ByteLruCache<(u32, u32, u32)>>,
}

impl TilePyramid {
    pub fn new(
        handle: Arc<dyn ResourceHandle>,
        orientation: u32,
        format_hint: Option<ImageFormat>,
    ) -> Self {
        Self {
            handle,
            orientation,
            format_hint,
            decoded: Mutex::new(None),
            preview_cache: Mutex::new(None),
            tile_cache: Mutex::new(ByteLruCache::new(MAX_TILE_CACHE_BYTES)),
        }
    }

    fn ensure_decoded(&self) -> Result<Arc<DynamicImage>, AppError> {
        {
            let guard = self.decoded.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(existing) = guard.as_ref() {
                return Ok(Arc::clone(existing));
            }
        }
        let raw = decode_with_limits(self.handle.as_ref(), self.format_hint)?;
        let oriented = Arc::new(apply_exif_orientation(raw, self.orientation));
        let mut guard = self.decoded.lock().unwrap_or_else(|p| p.into_inner());
        let arc = guard.get_or_insert_with(|| Arc::clone(&oriented));
        Ok(Arc::clone(arc))
    }

    pub fn preview_png(&self) -> Result<Vec<u8>, AppError> {
        {
            let guard = self.preview_cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(bytes) = guard.as_ref() {
                return Ok(bytes.clone());
            }
        }
        let img = self.ensure_decoded()?;
        let preview = resize_max_edge(&img, PREVIEW_MAX_EDGE);
        let encoded = encode_png(&preview)?;
        let mut guard = self.preview_cache.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(encoded.clone());
        Ok(encoded)
    }

    pub fn thumb_png(&self) -> Result<Vec<u8>, AppError> {
        let img = self.ensure_decoded()?;
        let thumb = resize_max_edge(&img, THUMB_MAX_EDGE);
        encode_png(&thumb)
    }

    pub fn tile_png(&self, z: u32, x: u32, y: u32) -> Result<Vec<u8>, AppError> {
        if z != 0 {
            return Err(AppError::invalid_uri(&format!("tile z={z}")));
        }
        {
            let mut cache = self.tile_cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = cache.get(&(z, x, y)) {
                return Ok(hit);
            }
        }

        let img = self.ensure_decoded()?;
        let px_x = x.saturating_mul(TILE_SIZE);
        let px_y = y.saturating_mul(TILE_SIZE);
        if px_x >= img.width() || px_y >= img.height() {
            return Err(AppError::invalid_uri(&format!(
                "tile out of bounds ({x},{y})"
            )));
        }
        let tw = (img.width() - px_x).min(TILE_SIZE);
        let th = (img.height() - px_y).min(TILE_SIZE);
        let cropped = img.crop_imm(px_x, px_y, tw, th);
        let encoded = encode_png(&cropped)?;

        let mut cache = self.tile_cache.lock().unwrap_or_else(|p| p.into_inner());
        cache.insert((z, x, y), encoded.clone());
        Ok(encoded)
    }
}
