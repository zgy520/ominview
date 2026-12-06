use omniview_core::{AppError, ResourceHandle};
use std::io::Read;

const PROBE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedFormat {
    pub viewer_kind: &'static str,
    pub mime_or_ext: String,
}

/// Four-stage format detection:
/// 1. Magic Bytes > 2. Extension > 3. Text/encoding heuristic > 4. UnsupportedFormat.
pub fn detect_format(handle: &dyn ResourceHandle) -> Result<DetectedFormat, AppError> {
    let mut reader = handle.open_reader()?;
    let mut probe = vec![0u8; PROBE_BYTES];
    let n = read_probe(&mut *reader, &mut probe)?;
    let header = &probe[..n];

    let ext = extract_extension(handle.uri().as_str());

    // 1. Magic bytes sniffing
    if header.starts_with(b"%PDF-") {
        return Ok(DetectedFormat {
            viewer_kind: "pdf",
            mime_or_ext: "pdf".into(),
        });
    }
    if header.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "png".into(),
        });
    }
    if header.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "jpeg".into(),
        });
    }
    if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "gif".into(),
        });
    }
    if header.len() >= 12 && &header[..4] == b"RIFF" && &header[8..12] == b"WEBP" {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "webp".into(),
        });
    }
    if header.starts_with(b"BM") && header.len() >= 14 {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "bmp".into(),
        });
    }
    if header.starts_with(&[0x49, 0x49, 0x2A, 0x00])
        || header.starts_with(&[0x4D, 0x4D, 0x00, 0x2A])
    {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "tiff".into(),
        });
    }
    if header.starts_with(&[0x00, 0x00, 0x01, 0x00]) && header.len() >= 6 {
        return Ok(DetectedFormat {
            viewer_kind: "image",
            mime_or_ext: "ico".into(),
        });
    }
    if header.starts_with(b"PK\x03\x04") {
        if let Some(ref e) = ext {
            match e.as_str() {
                "epub" => {
                    return Ok(DetectedFormat {
                        viewer_kind: "epub",
                        mime_or_ext: "epub".into(),
                    })
                }
                "docx" | "xlsx" | "xlsm" | "xlsb" | "pptx" | "ods" => {
                    return Ok(DetectedFormat {
                        viewer_kind: "office",
                        mime_or_ext: e.clone(),
                    })
                }
                _ => {}
            }
        }
    }
    if header.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        if let Some(ref e) = ext {
            if matches!(e.as_str(), "xls" | "doc" | "ppt") {
                return Ok(DetectedFormat {
                    viewer_kind: "office",
                    mime_or_ext: e.clone(),
                });
            }
        }
    }

    // 2. Extension matching for formats without unique binary headers
    if let Some(ref e) = ext {
        match e.as_str() {
            "svg" => {
                return Ok(DetectedFormat {
                    viewer_kind: "image",
                    mime_or_ext: "svg".into(),
                })
            }
            "epub" => {
                return Ok(DetectedFormat {
                    viewer_kind: "epub",
                    mime_or_ext: "epub".into(),
                })
            }
            "pdf" => {
                return Ok(DetectedFormat {
                    viewer_kind: "pdf",
                    mime_or_ext: "pdf".into(),
                })
            }
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tiff" | "tif" | "ico" => {
                return Ok(DetectedFormat {
                    viewer_kind: "image",
                    mime_or_ext: e.clone(),
                })
            }
            "txt" | "log" | "md" | "markdown" | "json" | "csv" | "tsv" | "rs" | "ts" | "tsx"
            | "js" | "py" | "toml" | "yaml" | "yml" | "xml" | "html" | "css" | "gitignore"
            | "dockerignore" | "npmignore" | "eslintignore" | "prettierignore" | "cursorignore"
            | "hgignore" | "ignore" | "gitattributes" | "diff" | "patch" | "ini" | "cfg"
            | "conf" | "env" | "properties" | "plist" | "csproj" | "xaml" | "pom" => {
                return Ok(DetectedFormat {
                    viewer_kind: "text",
                    mime_or_ext: e.clone(),
                })
            }
            "docx" | "xlsx" | "xlsm" | "xlsb" | "xls" | "ods" | "pptx" | "doc" | "ppt" => {
                return Ok(DetectedFormat {
                    viewer_kind: "office",
                    mime_or_ext: e.clone(),
                })
            }
            _ => {}
        }
    }

    // 3. Text heuristic sampling (UTF-8 / UTF-16 BOM / printable text without NUL bytes)
    if looks_like_text(header) {
        return Ok(DetectedFormat {
            viewer_kind: "text",
            mime_or_ext: ext.unwrap_or_else(|| "txt".into()),
        });
    }

    // 4. Reject unknown binary safely to avoid OOM
    Err(AppError::unsupported_format())
}

fn read_probe(reader: &mut dyn Read, buf: &mut [u8]) -> Result<usize, AppError> {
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

fn extract_extension(uri: &str) -> Option<String> {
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

fn looks_like_text(sample: &[u8]) -> bool {
    if sample.is_empty() {
        return true;
    }
    // UTF-16 LE / BE BOMs
    if sample.starts_with(&[0xFF, 0xFE]) || sample.starts_with(&[0xFE, 0xFF]) {
        return true;
    }
    if sample.contains(&0u8) {
        return false;
    }
    let ctrl_count = sample
        .iter()
        .filter(|&&b| b < 0x20 && b != b'\n' && b != b'\r' && b != b'\t')
        .count();
    ctrl_count * 20 <= sample.len()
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
