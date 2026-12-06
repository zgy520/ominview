use crate::manifest::{IsolationMode, PDFIUM_PLUGIN_ID};

const DEFAULT_PDFIUM_VERSION: &str = "1.0.0";

/// Data-driven descriptor defining how a plugin is discovered, downloaded, verified, and isolated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginDescriptor {
    pub id: String,
    pub default_version: String,
    pub entry_filename: String,
    pub download_url: Option<String>,
    pub min_app_version: String,
    pub isolation_mode: IsolationMode,
    pub allow_bundled_discovery: bool,
}

pub fn current_platform_tag() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "windows-x86_64"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "windows-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "macos-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "macos-x86_64"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "linux-x86_64"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "linux-aarch64"
    }
    #[cfg(not(any(
        all(
            target_os = "windows",
            any(target_arch = "x86_64", target_arch = "aarch64")
        ),
        all(
            target_os = "macos",
            any(target_arch = "aarch64", target_arch = "x86_64")
        ),
        all(
            target_os = "linux",
            any(target_arch = "x86_64", target_arch = "aarch64")
        ),
    )))]
    {
        "unknown"
    }
}

pub fn pdfium_entry_filename() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "pdfium.dll"
    }
    #[cfg(target_os = "macos")]
    {
        "libpdfium.dylib"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        "libpdfium.so"
    }
}

fn pdfium_download_url() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-win-x64.tgz"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-win-arm64.tgz"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-mac-arm64.tgz"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-mac-x64.tgz"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-linux-arm64.tgz"
    }
    #[cfg(not(any(
        all(
            target_os = "windows",
            any(target_arch = "x86_64", target_arch = "aarch64")
        ),
        all(
            target_os = "macos",
            any(target_arch = "aarch64", target_arch = "x86_64")
        ),
        all(target_os = "linux", target_arch = "aarch64"),
    )))]
    {
        "https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-linux-x64.tgz"
    }
}

/// Default descriptor for desktop bundled / downloadable PDFium plugin.
pub fn builtin_pdfium_descriptor() -> PluginDescriptor {
    PluginDescriptor {
        id: PDFIUM_PLUGIN_ID.to_string(),
        default_version: DEFAULT_PDFIUM_VERSION.to_string(),
        entry_filename: pdfium_entry_filename().to_string(),
        download_url: Some(pdfium_download_url().to_string()),
        min_app_version: "0.1.0".to_string(),
        isolation_mode: IsolationMode::InProcessFfi,
        allow_bundled_discovery: true,
    }
}
