use super::OmniViewEngine;
use omniview_core::{AppError, PluginStatus, ResourceUri};
use omniview_vfs::uri_to_local_path;

impl OmniViewEngine {
    pub fn plugin_status(&self, plugin_id: &str) -> PluginStatus {
        self.plugin_host.status(plugin_id)
    }

    pub fn plugin_list(&self) -> Vec<PluginStatus> {
        self.plugin_host.list_plugins()
    }

    pub fn plugin_install(
        &self,
        plugin_id: &str,
        local_source_uri: Option<&str>,
    ) -> Result<PluginStatus, AppError> {
        let local_path = match local_source_uri {
            Some(raw) if !raw.trim().is_empty() => {
                let parsed = ResourceUri::parse(raw)?;
                Some(uri_to_local_path(&parsed)?)
            }
            _ => None,
        };
        self.plugin_host.install_plugin(
            plugin_id,
            self.host.as_ref(),
            self.sink.as_ref(),
            local_path.as_deref(),
            None,
        )
    }

    pub fn plugin_uninstall(&self, plugin_id: &str) -> Result<bool, AppError> {
        self.plugin_host.uninstall_plugin(plugin_id)
    }
}
