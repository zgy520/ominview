use omniview_core::{AppError, ReadSeek, ResourceHandle};
use std::collections::HashMap;
use std::io::{Cursor, Read, Seek};
use std::sync::{Arc, Mutex};
use zip::ZipArchive;

const SMALL_EPUB_THRESHOLD: u64 = 4 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 16 * 1024 * 1024;

pub struct EpubArchive {
    inner: Mutex<ArchiveKind>,
    index_ci: HashMap<String, String>,
}

enum ArchiveKind {
    Memory(ZipArchive<Cursor<Vec<u8>>>),
    Stream(ZipArchive<Box<dyn ReadSeek + Send>>),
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
            let archive = ZipArchive::new(seeker)
                .map_err(|e| AppError::corrupted_document(format!("invalid epub zip: {e}")))?;
            ArchiveKind::Stream(archive)
        };

        let mut index_ci = HashMap::new();
        let names = match &mut kind {
            ArchiveKind::Memory(z) => collect_names(z),
            ArchiveKind::Stream(z) => collect_names(z),
        };
        for name in names {
            if let Some(norm) = normalize_archive_path(&name) {
                index_ci.insert(norm.to_ascii_lowercase(), name);
            }
        }

        Ok(Self {
            inner: Mutex::new(kind),
            index_ci,
        })
    }

    pub fn has_entry(&self, normalized_path: &str) -> bool {
        self.index_ci
            .contains_key(&normalized_path.to_ascii_lowercase())
    }

    pub fn read_entry(&self, raw_path: &str) -> Result<Vec<u8>, AppError> {
        let normalized = normalize_archive_path(raw_path)
            .ok_or_else(|| AppError::invalid_uri(&format!("epub path: {raw_path}")))?;
        let actual_name = self
            .index_ci
            .get(&normalized.to_ascii_lowercase())
            .cloned()
            .unwrap_or(normalized);

        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        match &mut *guard {
            ArchiveKind::Memory(z) => read_zip_entry(z, &actual_name),
            ArchiveKind::Stream(z) => read_zip_entry(z, &actual_name),
        }
    }
}

fn collect_names<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Vec<String> {
    (0..archive.len())
        .filter_map(|i| archive.by_index(i).ok().map(|f| f.name().to_string()))
        .collect()
}

fn read_zip_entry<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Vec<u8>, AppError> {
    let entry = archive
        .by_name(name)
        .map_err(|_| AppError::file_not_found(name))?;
    if entry.size() > MAX_ENTRY_BYTES {
        return Err(AppError::corrupted_document(format!(
            "epub entry {name} exceeds size cap"
        )));
    }
    let mut out = Vec::with_capacity((entry.size() as usize).min(2 * 1024 * 1024));
    let mut limited = entry.take(MAX_ENTRY_BYTES + 1);
    limited
        .read_to_end(&mut out)
        .map_err(|e| AppError::corrupted_document(format!("read zip entry {name}: {e}")))?;
    if out.len() as u64 > MAX_ENTRY_BYTES {
        return Err(AppError::corrupted_document(format!(
            "epub entry {name} exceeds uncompressed limit"
        )));
    }
    Ok(out)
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
}
