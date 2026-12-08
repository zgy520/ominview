use crate::error::AppError;
use serde::{Deserialize, Serialize};
use url::Url;

/// Canonical RFC 3986 / 8089 resource identifier (`file://`, `disk://`, `content://`, `https://`, `archive://`).
/// Raw OS paths are forbidden inside core, IPC, UI, and SQLite.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ResourceUri(String);

impl ResourceUri {
    /// Parses and canonicalizes a resource URI, rejecting path-traversal segments (`..` or encoded `%2e%2e`).
    pub fn parse(raw: &str) -> Result<Self, AppError> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.contains('\\') {
            return Err(AppError::invalid_uri(raw));
        }

        let lower = trimmed.to_ascii_lowercase();
        // Reject raw or percent-encoded traversal segments before URL normalization masks them.
        if contains_traversal_segment(&lower) {
            return Err(AppError::invalid_uri(raw));
        }

        let parsed = Url::parse(trimmed).map_err(|_| AppError::invalid_uri(raw))?;
        let scheme = parsed.scheme();
        // Reject single-letter pseudo-schemes so Windows drive paths like `D:/...` never pass as URIs.
        if scheme.len() < 2 {
            return Err(AppError::invalid_uri(raw));
        }

        if let Some(segments) = parsed.path_segments() {
            for seg in segments {
                let seg_lower = seg.to_ascii_lowercase();
                if seg_lower == ".."
                    || seg_lower == "%2e%2e"
                    || seg_lower == "%2e."
                    || seg_lower == ".%2e"
                {
                    return Err(AppError::invalid_uri(raw));
                }
            }
        }

        Ok(Self(parsed.into()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn scheme(&self) -> &str {
        self.0.split(':').next().unwrap_or("")
    }

    /// Resolves a safe relative path (no leading `/`, no scheme, no `..` traversal) against this URI's parent directory.
    pub fn resolve_relative(&self, rel_path: &str) -> Result<Self, AppError> {
        let trimmed = rel_path.trim().split(['?', '#']).next().unwrap_or("");
        if trimmed.is_empty()
            || trimmed.starts_with('/')
            || trimmed.starts_with('\\')
            || trimmed.contains('\\')
            || trimmed.contains('\0')
        {
            return Err(AppError::invalid_uri(rel_path));
        }
        let lower = trimmed.to_ascii_lowercase();
        // Encoded separators survive URL joining as part of a single segment, but local adapters
        // decode them into real separators (`..%5C..%5Cx` becomes `..\..\x` on Windows).
        if contains_traversal_segment(&lower) || contains_encoded_separator(&lower) {
            return Err(AppError::invalid_uri(rel_path));
        }
        if let Some((prefix, _)) = lower.split_once(':') {
            if !prefix.contains('/') {
                return Err(AppError::invalid_uri(rel_path));
            }
        }
        let base = Url::parse(&self.0).map_err(|_| AppError::invalid_uri(&self.0))?;
        let joined = base
            .join(trimmed)
            .map_err(|_| AppError::invalid_uri(rel_path))?;
        Self::parse(joined.as_str())
    }
}

fn contains_traversal_segment(lower: &str) -> bool {
    lower
        .split(['/', '\\'])
        .any(|seg| seg == ".." || seg == "%2e%2e" || seg == "%2e." || seg == ".%2e")
}

/// Detects percent-encoded `/`, `\` or NUL in an already lower-cased path.
fn contains_encoded_separator(lower: &str) -> bool {
    lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00")
}

impl TryFrom<String> for ResourceUri {
    type Error = AppError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse(&value)
    }
}

impl From<ResourceUri> for String {
    fn from(uri: ResourceUri) -> Self {
        uri.0
    }
}

impl AsRef<str> for ResourceUri {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn accepts_valid_windows_file_and_web_uris() {
        let win = ResourceUri::parse("file:///D:/docs/hello%20world/%E4%B8%AD%E6%96%87.txt")
            .expect("valid windows file uri");
        assert_eq!(win.scheme(), "file");

        let web = ResourceUri::parse("https://example.com/docs?page=1").expect("valid https uri");
        assert_eq!(web.scheme(), "https");

        let disk = ResourceUri::parse("disk://volumes").expect("valid disk uri");
        assert_eq!(disk.scheme(), "disk");
    }

    #[test]
    fn rejects_empty_relative_and_traversal_uris() {
        for bad in [
            "",
            "D:\\docs\\file.txt",
            "file:///D:/docs/../secret.txt",
            "file:///D:/docs/%2e%2e/secret.txt",
            "https://example.com/a/%2E./b",
        ] {
            let err = ResourceUri::parse(bad).expect_err("should reject invalid or traversal uri");
            assert_eq!(err.code, ErrorCode::InvalidResourceUri, "input: {bad}");
        }
    }

    #[test]
    fn resolves_safe_relative_paths_and_blocks_traversal() {
        let base =
            ResourceUri::parse("file:///D:/docs/guide/README.md").expect("valid base file uri");
        let resolved = base
            .resolve_relative("./images/diagram.png?v=1#top")
            .expect("should resolve sibling subdir");
        assert_eq!(
            resolved.as_str(),
            "file:///D:/docs/guide/images/diagram.png"
        );

        let spaced = base
            .resolve_relative("assets/my chart.svg")
            .expect("should encode spaces safely");
        assert_eq!(
            spaced.as_str(),
            "file:///D:/docs/guide/assets/my%20chart.svg"
        );

        for bad in [
            "../secret.png",
            "images/../../secret.png",
            "/etc/passwd.png",
            "C:\\Windows\\win.png",
            "",
            "..%5C..%5Csecret.png",
            "..%5c..%5csecret.png",
            "a%2F..%2F..%2Fsecret.png",
            "a%2f..%2f..%2fsecret.png",
            "images%5Cdiagram.png",
            "diagram%00.png",
        ] {
            let err = base
                .resolve_relative(bad)
                .expect_err("should reject traversal or absolute path");
            assert_eq!(err.code, ErrorCode::InvalidResourceUri, "input: {bad}");
        }

        let percent = base
            .resolve_relative("100%25%20done.png")
            .expect("ordinary percent escapes stay allowed");
        assert_eq!(percent.as_str(), "file:///D:/docs/guide/100%25%20done.png");
    }
}
