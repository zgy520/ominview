use crate::manifest::{IsolationMode, PDFIUM_PLUGIN_ID};

// Keep these pins aligned with scripts/fetch_pdfium.py (checked in CI).
pub const PDFIUM_RELEASE: &str = "chromium/8193";
pub const PDFIUM_WINDOWS_X64_SHA256: &str =
    "c77f05e64e9f096bf2f1259cb0223510463c895232e4aa4eca210a4f5c972341";

/// Data-driven descriptor defining how a plugin is discovered, downloaded, verified, and isolated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginDescriptor {
    pub id: String,
    pub default_version: String,
    pub entry_filename: String,
    pub download_url: Option<String>,
    /// Trusted SHA-256 of the entry binary, supplied by the host, never by the package itself.
    /// Missing pins disable installation and discovery until this platform is verified.
    pub expected_sha256: Option<String>,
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

/// Default descriptor for desktop bundled / downloadable PDFium plugin.
pub fn builtin_pdfium_descriptor() -> PluginDescriptor {
    let pinned_platform = cfg!(all(target_os = "windows", target_arch = "x86_64"));
    PluginDescriptor {
        id: PDFIUM_PLUGIN_ID.to_string(),
        default_version: PDFIUM_RELEASE.replace('/', "-"),
        entry_filename: pdfium_entry_filename().to_string(),
        download_url: pinned_platform.then(|| format!(
            "https://github.com/bblanchon/pdfium-binaries/releases/download/{PDFIUM_RELEASE}/pdfium-win-x64.tgz"
        )),
        expected_sha256: pinned_platform.then(|| PDFIUM_WINDOWS_X64_SHA256.to_string()),
        min_app_version: "0.1.0".to_string(),
        isolation_mode: IsolationMode::InProcessFfi,
        allow_bundled_discovery: true,
    }
}
