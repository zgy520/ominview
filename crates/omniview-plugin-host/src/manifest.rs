pub use omniview_core::{IsolationMode, PluginStatus};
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
    pub isolation_mode: IsolationMode,
}
