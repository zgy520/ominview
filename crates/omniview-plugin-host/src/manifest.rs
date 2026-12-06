use omniview_core::PluginPolicy;
use serde::{Deserialize, Serialize};

pub const CURRENT_ABI_VERSION: u32 = 1;
pub const PDFIUM_PLUGIN_ID: &str = "omniview.viewer.pdfium";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginManifest {
    pub id: String,
    pub version: String,
    pub abi_version: u32,
    pub platform: String,
    pub entry: String,
    pub sha256: String,
    pub min_app_version: String,
    pub isolation_mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginStatus {
    pub plugin_id: String,
    pub installed: bool,
    pub version: Option<String>,
    pub abi_version: Option<u32>,
    pub policy: PluginPolicy,
    pub entry_ready: bool,
    pub sha256: Option<String>,
}
