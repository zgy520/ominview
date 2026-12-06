use omniview_core::AppError;
use std::io::Read;

pub(crate) const PROBE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedFormat {
    pub viewer_kind: &'static str,
    pub mime_or_ext: String,
}

pub(crate) fn read_probe(reader: &mut dyn Read, buf: &mut [u8]) -> Result<usize, AppError> {
    let mut total = 0usize;
    while total < buf.len() {
        let n = reader
            .read(&mut buf[total..])
            .map_err(|e| AppError::internal(format!("sniff read: {e}")))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

pub(crate) fn extract_extension(uri: &str) -> Option<String> {
    let path_part = uri.split(['?', '#']).next()?;
    let lower_path = path_part.to_ascii_lowercase();
    if lower_path.ends_with("/.git/info/exclude") {
        return Some("gitignore".into());
    }
    let last_seg = path_part.rsplit('/').next()?;
    let (_, ext) = last_seg.rsplit_once('.')?;
    let trimmed = ext.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_dotfile_ignore_and_git_exclude_extensions() {
        assert_eq!(
            extract_extension("file:///D:/repo/.gitignore").as_deref(),
            Some("gitignore")
        );
        assert_eq!(
            extract_extension("file:///D:/repo/.dockerignore").as_deref(),
            Some("dockerignore")
        );
        assert_eq!(
            extract_extension("file:///D:/repo/.git/info/exclude").as_deref(),
            Some("gitignore")
        );
    }
}
