use crate::{AppError, EventSink, PlatformHost, PluginPolicy, PluginResolver};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Runtime isolation boundary for native and out-of-process plugins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IsolationMode {
    InProcessFfi,
    WorkerProcess,
    StaticBundled,
    HostNativeBridge,
}

impl IsolationMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::InProcessFfi => "in_process_ffi",
            Self::WorkerProcess => "worker_process",
            Self::StaticBundled => "static_bundled",
            Self::HostNativeBridge => "host_native_bridge",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
pub struct PluginStatus {
    pub plugin_id: String,
    pub installed: bool,
    pub version: Option<String>,
    pub abi_version: Option<u32>,
    pub policy: PluginPolicy,
    pub entry_ready: bool,
    pub sha256: Option<String>,
}

/// Generic plugin lifecycle port decoupling `omniview-engine` from plugin-specific installation logic.
pub trait PluginHostPort: PluginResolver + Send + Sync {
    fn status(&self, plugin_id: &str) -> PluginStatus;

    fn list_plugins(&self) -> Vec<PluginStatus>;

    fn install_plugin(
        &self,
        plugin_id: &str,
        host: &dyn PlatformHost,
        sink: &dyn EventSink,
        local_source: Option<&Path>,
        expected_sha256: Option<&str>,
    ) -> Result<PluginStatus, AppError>;

    fn uninstall_plugin(&self, plugin_id: &str) -> Result<bool, AppError>;
}
