use omniview_core::{AppError, ResourceUri};
use omniview_vfs::{uri_from_local_path, uri_to_local_path};
use std::path::PathBuf;

pub(crate) fn is_allowed_webview_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "omniview-asset" | "omniview-epub" | "about" | "data" | "blob" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some(
                "tauri.localhost"
                    | "localhost"
                    | "127.0.0.1"
                    | "omniview-asset.localhost"
                    | "omniview-epub.localhost"
            )
        ),
        _ => false,
    }
}

pub(crate) fn validate_external_url(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let parsed = tauri::Url::parse(trimmed).map_err(|_| AppError::invalid_uri("external"))?;
    match parsed.scheme() {
        "http" | "https" | "mailto" => Ok(parsed.as_str().to_string()),
        scheme => Err(AppError::unsupported_scheme(scheme)),
    }
}

pub(crate) fn launch_external_url(raw: &str) -> Result<(), AppError> {
    let safe_url = validate_external_url(raw)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &safe_url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| AppError::internal(format!("open external url: {e}")))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| AppError::internal(format!("open external url: {e}")))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&safe_url)
            .spawn()
            .map_err(|e| AppError::internal(format!("open external url: {e}")))?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RevealTarget {
    SelectFile(PathBuf),
    OpenDirectory(PathBuf),
}

pub(crate) fn resolve_reveal_target(uri_raw: &str) -> Result<RevealTarget, AppError> {
    let uri = ResourceUri::parse(uri_raw)?;
    let path = uri_to_local_path(&uri)?;
    if path.is_dir() {
        return Ok(RevealTarget::OpenDirectory(path));
    }
    if path.is_file() {
        return Ok(RevealTarget::SelectFile(path));
    }
    if let Some(parent) = path.parent() {
        if parent.is_dir() {
            return Ok(RevealTarget::OpenDirectory(parent.to_path_buf()));
        }
    }
    Err(AppError::file_not_found(uri.as_str()))
}

#[cfg(target_os = "windows")]
fn sanitize_windows_explorer_path(path: &std::path::Path) -> Result<String, AppError> {
    let raw = path.to_string_lossy();
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };
    let normalized = stripped.replace('/', "\\");
    if normalized.contains(['"', '\0', '\r', '\n']) {
        return Err(AppError::invalid_uri("reveal path"));
    }
    Ok(normalized)
}

pub(crate) fn launch_reveal_in_file_manager(uri_raw: &str) -> Result<(), AppError> {
    let target = resolve_reveal_target(uri_raw)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        match target {
            RevealTarget::SelectFile(file) => {
                let clean = sanitize_windows_explorer_path(&file)?;
                std::process::Command::new("explorer.exe")
                    .raw_arg(format!("/select,\"{clean}\""))
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal file: {e}")))?;
            }
            RevealTarget::OpenDirectory(dir) => {
                let clean = sanitize_windows_explorer_path(&dir)?;
                std::process::Command::new("explorer.exe")
                    .arg(clean)
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal directory: {e}")))?;
            }
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        match target {
            RevealTarget::SelectFile(file) => {
                std::process::Command::new("open")
                    .arg("-R")
                    .arg(&file)
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal file: {e}")))?;
            }
            RevealTarget::OpenDirectory(dir) => {
                std::process::Command::new("open")
                    .arg(&dir)
                    .spawn()
                    .map_err(|e| AppError::internal(format!("reveal directory: {e}")))?;
            }
        }
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = match target {
            RevealTarget::SelectFile(file) => file
                .parent()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(".")),
            RevealTarget::OpenDirectory(dir) => dir,
        };
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| AppError::internal(format!("reveal directory: {e}")))?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

pub(crate) fn normalize_arg_to_uri(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }
    if let Ok(uri) = ResourceUri::parse(trimmed) {
        return Some(uri.into());
    }
    let path = PathBuf::from(trimmed);
    if path.is_file() {
        if let Ok(uri) = uri_from_local_path(&path) {
            return Some(uri.into());
        }
    }
    None
}

pub(crate) fn resolve_launch_uri() -> Option<String> {
    let arg = std::env::args_os().nth(1)?;
    let arg_str = arg.to_string_lossy();
    normalize_arg_to_uri(&arg_str)
}

#[cfg(test)]
mod tests {
    use super::{
        is_allowed_webview_url, resolve_reveal_target, validate_external_url, RevealTarget,
    };
    use omniview_core::ErrorCode;
    use omniview_vfs::uri_from_local_path;

    #[test]
    fn allows_only_app_internal_webview_origins() {
        let allowed = [
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/",
            "http://omniview-asset.localhost/pdf/1/page/0",
            "omniview-epub://localhost/1/chapter1.png",
            "about:blank",
            "blob:http://tauri.localhost/1234",
        ];
        for raw in allowed {
            let url = tauri::Url::parse(raw).expect("valid internal test url");
            assert!(is_allowed_webview_url(&url), "should allow {raw}");
        }

        let blocked = [
            "https://example.com/",
            "http://github.com/tauri-apps",
            "mailto:test@example.com",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
        ];
        for raw in blocked {
            let url = tauri::Url::parse(raw).expect("valid blocked test url");
            assert!(!is_allowed_webview_url(&url), "should block {raw}");
        }
    }

    #[test]
    fn validates_only_safe_external_url_schemes() {
        assert_eq!(
            validate_external_url("  https://example.com/a?b=1&c=2  ").unwrap(),
            "https://example.com/a?b=1&c=2"
        );
        assert_eq!(
            validate_external_url("http://example.org").unwrap(),
            "http://example.org/"
        );
        assert_eq!(
            validate_external_url("mailto:a@b.com").unwrap(),
            "mailto:a@b.com"
        );

        assert!(validate_external_url("file:///C:/test.txt").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("not a url").is_err());
    }

    #[test]
    fn resolves_reveal_target_for_existing_file_missing_file_fallback_and_non_file_scheme() {
        let base_dir =
            std::env::temp_dir().join(format!("omniview_reveal_test_{}", std::process::id()));
        std::fs::create_dir_all(&base_dir).expect("create test dir");

        let file_path = base_dir.join("示例 文档,sample.txt");
        std::fs::write(&file_path, b"hello").expect("write test file");

        let file_uri = uri_from_local_path(&file_path).expect("build file uri");
        assert_eq!(
            resolve_reveal_target(file_uri.as_str()).expect("resolve existing file"),
            RevealTarget::SelectFile(file_path.clone())
        );

        let missing_in_existing_dir = base_dir.join("deleted_externally.txt");
        let missing_uri = uri_from_local_path(&missing_in_existing_dir).expect("missing file uri");
        assert_eq!(
            resolve_reveal_target(missing_uri.as_str()).expect("fallback to parent dir"),
            RevealTarget::OpenDirectory(base_dir.clone())
        );

        let missing_dir_file = base_dir.join("no_such_subdir").join("file.txt");
        let missing_dir_uri = uri_from_local_path(&missing_dir_file).expect("missing dir uri");
        let not_found_err = resolve_reveal_target(missing_dir_uri.as_str()).unwrap_err();
        assert_eq!(not_found_err.code, ErrorCode::FileNotFound);

        let remote_err = resolve_reveal_target("https://example.com/a.pdf").unwrap_err();
        assert_eq!(remote_err.code, ErrorCode::UnsupportedUriScheme);

        let _ = std::fs::remove_dir_all(&base_dir);
    }
}
