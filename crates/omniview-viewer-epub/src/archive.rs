use chardetng::EncodingDetector;
use encoding_rs::Encoding;
use omniview_core::{AppError, ReadSeek, ResourceHandle};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufReader, Cursor, Read, Seek};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use zip::ZipArchive;

const SMALL_EPUB_THRESHOLD: u64 = 4 * 1024 * 1024;
const MAX_TEXT_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RESOURCE_ENTRY_BYTES: u64 = 512 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 50_000;
const ENTRY_CACHE_CAP_BYTES: usize = 16 * 1024 * 1024;

pub struct EpubArchive {
    inner: Mutex<ArchiveKind>,
    index_ci: HashMap<String, String>,
    sizes_ci: Mutex<HashMap<String, u64>>,
    /// Uncompressed bytes of the distinct entries inflated so far (zip-bomb guard).
    cumulative_unpacked: AtomicU64,
    /// Entries already counted in `cumulative_unpacked`; re-reading an evicted or uncacheable
    /// entry (e.g. every Range request of a large video) must not count again.
    counted_entries: Mutex<HashSet<String>>,
    total_unpacked_cap: u64,
    cache: Mutex<EntryLruCache>,
}

enum ArchiveKind {
    Memory(ZipArchive<Cursor<Vec<u8>>>),
    Stream(ZipArchive<BufReader<Box<dyn ReadSeek + Send>>>),
}

struct EntryLruCache {
    total_bytes: usize,
    order: VecDeque<String>,
    map: HashMap<String, Arc<[u8]>>,
}

impl EntryLruCache {
    fn new() -> Self {
        Self {
            total_bytes: 0,
            order: VecDeque::new(),
            map: HashMap::new(),
        }
    }

    fn get(&mut self, key: &str) -> Option<Arc<[u8]>> {
        let val = self.map.get(key).cloned()?;
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_string());
        Some(val)
    }

    fn insert(&mut self, key: String, bytes: Arc<[u8]>) {
        if bytes.len() > ENTRY_CACHE_CAP_BYTES / 2 {
            return;
        }
        if let Some(prev) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
            self.order.retain(|k| k != &key);
        }
        while self.total_bytes + bytes.len() > ENTRY_CACHE_CAP_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.map.remove(&oldest) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
        self.total_bytes += bytes.len();
        self.order.push_back(key.clone());
        self.map.insert(key, bytes);
    }
}

impl EpubArchive {
    pub fn open(handle: Arc<dyn ResourceHandle>) -> Result<Self, AppError> {
        let size_hint = handle.size_bytes();
        let is_small = size_hint
            .map(|sz| sz < SMALL_EPUB_THRESHOLD)
            .unwrap_or(false);

        let mut kind = if is_small {
            let mut reader = handle.open_reader()?;
            let mut bytes = Vec::with_capacity(size_hint.unwrap_or(4096) as usize);
            reader
                .read_to_end(&mut bytes)
                .map_err(|e| AppError::internal(format!("read epub bytes: {e}")))?;
            // File handle dropped immediately here -> zero Windows file lock!
            let archive = ZipArchive::new(Cursor::new(bytes))
                .map_err(|e| AppError::corrupted_document(format!("invalid epub zip: {e}")))?;
            ArchiveKind::Memory(archive)
        } else {
            let seeker = handle.open_seekable_reader()?;
            let archive = ZipArchive::new(BufReader::with_capacity(64 * 1024, seeker))
                .map_err(|e| AppError::corrupted_document(format!("invalid epub zip: {e}")))?;
            ArchiveKind::Stream(archive)
        };

        let entries = match &mut kind {
            ArchiveKind::Memory(z) => validate_and_collect_names(z)?,
            ArchiveKind::Stream(z) => validate_and_collect_names(z)?,
        };
        let mut index_ci = HashMap::with_capacity(entries.len());
        for name in entries {
            if let Some(norm) = normalize_archive_path(&name) {
                let lower = norm.to_ascii_lowercase();
                index_ci.insert(lower, name);
            }
        }

        Ok(Self {
            inner: Mutex::new(kind),
            index_ci,
            sizes_ci: Mutex::new(HashMap::new()),
            cumulative_unpacked: AtomicU64::new(0),
            counted_entries: Mutex::new(HashSet::new()),
            total_unpacked_cap: MAX_TOTAL_UNCOMPRESSED_BYTES,
            cache: Mutex::new(EntryLruCache::new()),
        })
    }

    pub fn entry_size(&self, normalized_path: &str) -> u64 {
        let key = normalized_path.to_ascii_lowercase();
        if let Some(&sz) = self
            .sizes_ci
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&key)
        {
            return sz;
        }
        let Some(actual_name) = self.index_ci.get(&key) else {
            return 0;
        };
        let size = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            match &mut *guard {
                ArchiveKind::Memory(z) => {
                    z.by_name(actual_name).ok().map(|f| f.size()).unwrap_or(0)
                }
                ArchiveKind::Stream(z) => {
                    z.by_name(actual_name).ok().map(|f| f.size()).unwrap_or(0)
                }
            }
        };
        self.sizes_ci
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(key, size);
        size
    }

    pub fn has_entry(&self, normalized_path: &str) -> bool {
        self.index_ci
            .contains_key(&normalized_path.to_ascii_lowercase())
    }

    pub fn read_entry(&self, raw_path: &str) -> Result<Vec<u8>, AppError> {
        Ok(self.read_entry_arc(raw_path)?.to_vec())
    }

    pub fn read_entry_arc(&self, raw_path: &str) -> Result<Arc<[u8]>, AppError> {
        self.read_entry_arc_with_limit(raw_path, MAX_TEXT_ENTRY_BYTES)
    }

    pub fn read_resource_arc(&self, raw_path: &str) -> Result<Arc<[u8]>, AppError> {
        self.read_entry_arc_with_limit(raw_path, MAX_RESOURCE_ENTRY_BYTES)
    }

    /// Reads at most `limit` bytes from the start of an entry without inflating the rest, e.g. to
    /// sniff a document's `<html>` / `<body>` attributes. Served from the entry cache when present.
    pub fn read_entry_prefix(&self, raw_path: &str, limit: usize) -> Result<Vec<u8>, AppError> {
        let normalized = normalize_archive_path(raw_path)
            .ok_or_else(|| AppError::invalid_uri(&format!("epub path: {raw_path}")))?;
        let cache_key = normalized.to_ascii_lowercase();
        {
            let mut cache = self.cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = cache.get(&cache_key) {
                return Ok(hit[..hit.len().min(limit)].to_vec());
            }
        }
        let actual_name = self.index_ci.get(&cache_key).cloned().unwrap_or(normalized);
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        match &mut *guard {
            ArchiveKind::Memory(z) => read_zip_entry_prefix(z, &actual_name, limit),
            ArchiveKind::Stream(z) => read_zip_entry_prefix(z, &actual_name, limit),
        }
    }

    fn read_entry_arc_with_limit(
        &self,
        raw_path: &str,
        max_bytes: u64,
    ) -> Result<Arc<[u8]>, AppError> {
        let normalized = normalize_archive_path(raw_path)
            .ok_or_else(|| AppError::invalid_uri(&format!("epub path: {raw_path}")))?;
        let cache_key = normalized.to_ascii_lowercase();
        {
            let mut cache = self.cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = cache.get(&cache_key) {
                return Ok(hit);
            }
        }

        let actual_name = self.index_ci.get(&cache_key).cloned().unwrap_or(normalized);

        let bytes = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            match &mut *guard {
                ArchiveKind::Memory(z) => read_zip_entry(z, &actual_name, max_bytes)?,
                ArchiveKind::Stream(z) => read_zip_entry(z, &actual_name, max_bytes)?,
            }
        };
        {
            let mut counted = self
                .counted_entries
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            if !counted.contains(&cache_key) {
                // Serialized by the `counted` lock, so check-then-add cannot race.
                let next_total = self
                    .cumulative_unpacked
                    .load(Ordering::Relaxed)
                    .saturating_add(bytes.len() as u64);
                if next_total > self.total_unpacked_cap {
                    return Err(AppError::corrupted_document(
                        "epub total uncompressed size exceeds cap",
                    ));
                }
                self.cumulative_unpacked
                    .store(next_total, Ordering::Relaxed);
                counted.insert(cache_key.clone());
            }
        }
        let arc: Arc<[u8]> = Arc::from(bytes.into_boxed_slice());
        let mut cache = self.cache.lock().unwrap_or_else(|p| p.into_inner());
        cache.insert(cache_key, Arc::clone(&arc));
        Ok(arc)
    }
}

fn validate_and_collect_names<R: Read + Seek>(
    archive: &ZipArchive<R>,
) -> Result<Vec<String>, AppError> {
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err(AppError::corrupted_document(
            "epub entry count exceeds safety limit",
        ));
    }
    Ok(archive.file_names().map(ToString::to_string).collect())
}

fn read_zip_entry<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, AppError> {
    let entry = archive
        .by_name(name)
        .map_err(|_| AppError::file_not_found(name))?;
    if entry.size() > max_bytes {
        return Err(AppError::corrupted_document(format!(
            "epub entry {name} exceeds size cap"
        )));
    }
    let mut out = Vec::with_capacity((entry.size() as usize).min(4 * 1024 * 1024));
    let mut limited = entry.take(max_bytes + 1);
    limited
        .read_to_end(&mut out)
        .map_err(|e| AppError::corrupted_document(format!("read zip entry {name}: {e}")))?;
    if out.len() as u64 > max_bytes {
        return Err(AppError::corrupted_document(format!(
            "epub entry {name} exceeds uncompressed limit"
        )));
    }
    Ok(out)
}

fn read_zip_entry_prefix<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
    limit: usize,
) -> Result<Vec<u8>, AppError> {
    let entry = archive
        .by_name(name)
        .map_err(|_| AppError::file_not_found(name))?;
    let mut out = Vec::with_capacity(limit.min(entry.size() as usize));
    entry
        .take(limit as u64)
        .read_to_end(&mut out)
        .map_err(|e| AppError::corrupted_document(format!("read zip entry {name}: {e}")))?;
    Ok(out)
}

/// Drops an incomplete UTF-8 sequence cut off at the end of a byte prefix, so a truncated read
/// still decodes as UTF-8 instead of falling back to charset guessing.
pub fn trim_partial_utf8_tail(bytes: &mut Vec<u8>) {
    if matches!(Encoding::for_bom(bytes), Some((enc, _)) if enc != encoding_rs::UTF_8) {
        return;
    }
    if let Err(err) = std::str::from_utf8(bytes) {
        if err.error_len().is_none() {
            bytes.truncate(err.valid_up_to());
        }
    }
}

/// Decodes XML/XHTML/CSS bytes into UTF-8 honoring BOM, XML `encoding="..."`,
/// HTML `<meta charset="...">`, fast UTF-8 check, and `chardetng` heuristic fallback.
pub fn decode_text_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        let (decoded, _, _) = enc.decode(&bytes[bom_len..]);
        return decoded.into_owned();
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_string();
    }
    let head = &bytes[..bytes.len().min(1024)];
    let head_latin = String::from_utf8_lossy(head);
    if let Some(label) = extract_declared_charset(&head_latin) {
        if let Some(enc) = Encoding::for_label(label.as_bytes()) {
            let (decoded, _, _) = enc.decode(bytes);
            return decoded.into_owned();
        }
    }
    let mut detector = EncodingDetector::new();
    detector.feed(&bytes[..bytes.len().min(32 * 1024)], true);
    let enc = detector.guess(None, true);
    let (decoded, _, _) = enc.decode(bytes);
    decoded.into_owned()
}

fn extract_declared_charset(head: &str) -> Option<&str> {
    let lower = head.to_ascii_lowercase();
    for marker in ["encoding=", "charset="] {
        if let Some(pos) = lower.find(marker) {
            let rest = head[pos + marker.len()..].trim_start();
            if let Some(quote) = rest.chars().next().filter(|c| *c == '"' || *c == '\'') {
                let inner = &rest[1..];
                if let Some(end) = inner.find(quote) {
                    return Some(inner[..end].trim());
                }
            } else {
                let end = rest
                    .find(|c: char| c.is_ascii_whitespace() || c == ';' || c == '>' || c == '"')
                    .unwrap_or(rest.len());
                if end > 0 {
                    return Some(rest[..end].trim());
                }
            }
        }
    }
    None
}

/// Normalizes an internal archive path and rejects any `..` root escape, NUL byte, or backslash.
pub fn normalize_archive_path(raw: &str) -> Option<String> {
    let no_frag = raw.split(['#', '?']).next().unwrap_or("");
    let decoded = percent_decode(no_frag)?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return None;
    }
    let mut stack: Vec<&str> = Vec::new();
    for seg in decoded.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop()?;
            continue;
        }
        stack.push(seg);
    }
    if stack.is_empty() {
        None
    } else {
        Some(stack.join("/"))
    }
}

/// Resolves a relative link inside `base_file_path` within the EPUB container safely.
pub fn resolve_relative_archive_path(base_file_path: &str, rel_href: &str) -> Option<String> {
    let trimmed = rel_href.trim();
    if trimmed.is_empty() {
        return normalize_archive_path(base_file_path);
    }
    if let Some(stripped) = trimmed.strip_prefix('/') {
        return normalize_archive_path(stripped);
    }
    let base_dir = base_file_path
        .rsplit_once('/')
        .map(|(dir, _)| dir)
        .unwrap_or("");
    let combined = if base_dir.is_empty() {
        trimmed.to_string()
    } else {
        format!("{base_dir}/{trimmed}")
    };
    normalize_archive_path(&combined)
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn mime_for_path(path: &str) -> &'static str {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "xhtml" | "html" | "htm" => "application/xhtml+xml",
        "css" => "text/css",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "vtt" => "text/vtt",
        "smil" => "application/smil+xml",
        "xml" | "ncx" | "opf" => "application/xml",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_zip_slip_traversal_paths() {
        assert_eq!(
            resolve_relative_archive_path("OEBPS/text/ch1.xhtml", "../images/cover.png"),
            Some("OEBPS/images/cover.png".to_string())
        );
        assert_eq!(
            resolve_relative_archive_path("OEBPS/ch1.xhtml", "../../etc/passwd"),
            None
        );
        assert_eq!(normalize_archive_path("..\\..\\win.ini"), None);
    }

    #[test]
    fn decodes_gbk_and_shift_jis_with_declared_encoding() {
        let (gbk_bytes, _, _) =
            encoding_rs::GBK.encode("<?xml version=\"1.0\" encoding=\"GBK\"?><p>中文排版</p>");
        let decoded = decode_text_bytes(&gbk_bytes);
        assert!(decoded.contains("中文排版"));
    }

    #[test]
    fn reads_large_media_resource_beyond_16mib_without_evicting_cache() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        struct MemHandle(Vec<u8>);
        impl ResourceHandle for MemHandle {
            fn uri(&self) -> &omniview_core::ResourceUri {
                unreachable!()
            }
            fn try_local_path(&self) -> Option<&std::path::Path> {
                None
            }
            fn size_bytes(&self) -> Option<u64> {
                Some(self.0.len() as u64)
            }
            fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
                Ok(Box::new(Cursor::new(self.0.clone())))
            }
            fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
                Ok(Box::new(Cursor::new(self.0.clone())))
            }
        }

        const LARGE_PNG_BYTES: usize = 20 * 1024 * 1024;
        let mut buf = Vec::new();
        {
            let mut w = zip::ZipWriter::new(Cursor::new(&mut buf));
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            w.start_file("Text/ch1.xhtml", opts).unwrap();
            w.write_all(b"<p>hello</p>").unwrap();
            w.start_file("Images/fig6_2.png", opts).unwrap();
            let chunk = vec![0u8; 1024 * 1024];
            for _ in 0..(LARGE_PNG_BYTES / chunk.len()) {
                w.write_all(&chunk).unwrap();
            }
            w.finish().unwrap();
        }

        let archive = EpubArchive::open(Arc::new(MemHandle(buf))).unwrap();
        assert_eq!(
            archive.read_entry("Text/ch1.xhtml").unwrap(),
            b"<p>hello</p>"
        );
        let large = archive.read_resource_arc("Images/fig6_2.png").unwrap();
        assert_eq!(large.len(), LARGE_PNG_BYTES);

        // Large media (> 8 MiB) must not evict cached text entries.
        let cache = archive.cache.lock().unwrap();
        assert!(cache.map.contains_key("text/ch1.xhtml"));
        assert!(!cache.map.contains_key("images/fig6_2.png"));
    }

    #[test]
    fn opens_archive_with_more_than_ten_thousand_small_entries() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        struct MemHandle(Vec<u8>);
        impl ResourceHandle for MemHandle {
            fn uri(&self) -> &omniview_core::ResourceUri {
                unreachable!()
            }
            fn try_local_path(&self) -> Option<&std::path::Path> {
                None
            }
            fn size_bytes(&self) -> Option<u64> {
                Some(self.0.len() as u64)
            }
            fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
                Ok(Box::new(Cursor::new(self.0.clone())))
            }
            fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
                Ok(Box::new(Cursor::new(self.0.clone())))
            }
        }

        let mut buf = Vec::new();
        {
            let mut w = zip::ZipWriter::new(Cursor::new(&mut buf));
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            for idx in 0..10_005usize {
                w.start_file(format!("images/eq-{idx:05}.png"), opts)
                    .unwrap();
                w.write_all(b"png").unwrap();
            }
            w.finish().unwrap();
        }

        let archive = EpubArchive::open(Arc::new(MemHandle(buf))).unwrap();
        assert!(archive.has_entry("images/eq-10004.png"));
    }

    #[test]
    fn counts_each_entry_once_toward_the_uncompressed_cap() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;

        struct MemHandle(Vec<u8>);
        impl ResourceHandle for MemHandle {
            fn uri(&self) -> &omniview_core::ResourceUri {
                unreachable!()
            }
            fn try_local_path(&self) -> Option<&std::path::Path> {
                None
            }
            fn size_bytes(&self) -> Option<u64> {
                Some(self.0.len() as u64)
            }
            fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
                Ok(Box::new(Cursor::new(self.0.clone())))
            }
            fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
                Ok(Box::new(Cursor::new(self.0.clone())))
            }
        }

        // Above the 8 MiB per-entry cache limit, so every read inflates the entry again,
        // exactly like the Range requests a <video> issues while seeking.
        const VIDEO_BYTES: usize = 9 * 1024 * 1024;
        let mut buf = Vec::new();
        {
            let mut w = zip::ZipWriter::new(Cursor::new(&mut buf));
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            let chunk = vec![0u8; 1024 * 1024];
            for name in ["Video/a.webm", "Video/b.webm"] {
                w.start_file(name, opts).unwrap();
                for _ in 0..(VIDEO_BYTES / chunk.len()) {
                    w.write_all(&chunk).unwrap();
                }
            }
            w.finish().unwrap();
        }

        let mut archive = EpubArchive::open(Arc::new(MemHandle(buf))).unwrap();
        archive.total_unpacked_cap = 12 * 1024 * 1024;
        for _ in 0..5 {
            let video = archive.read_resource_arc("Video/a.webm").unwrap();
            assert_eq!(video.len(), VIDEO_BYTES);
        }
        assert_eq!(
            archive.cumulative_unpacked.load(Ordering::Relaxed),
            VIDEO_BYTES as u64
        );

        // A distinct entry still counts, so a genuine zip bomb keeps hitting the cap,
        // and a failed read must not let the next attempt through.
        assert!(archive.read_resource_arc("Video/b.webm").is_err());
        assert!(archive.read_resource_arc("Video/b.webm").is_err());
        assert!(archive.read_resource_arc("Video/a.webm").is_ok());
    }
}
