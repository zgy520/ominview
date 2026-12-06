use omniview_core::{
    new_device_id, AppError, EngineEvent, EventSink, FormFactor, PlatformHost, PlatformKind,
    PluginPolicy, ResourceUri, VfsProvider,
};
use omniview_vfs::uri_from_local_path;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

pub struct WindowsDesktopHost {
    data_dir: PathBuf,
    cache_dir: PathBuf,
    plugin_dir: PathBuf,
    log_dir: PathBuf,
    bundled_resource_dir: Option<PathBuf>,
    device_id: String,
    secure_store_path: PathBuf,
    secure_mem: Mutex<HashMap<String, String>>,
}

impl WindowsDesktopHost {
    pub fn from_app(app: &AppHandle) -> Result<Self, AppError> {
        let base_local = app
            .path()
            .app_local_data_dir()
            .map_err(|e| AppError::internal(format!("resolve local data dir: {e}")))?;
        let data_dir = base_local.join("data");
        let cache_dir = base_local.join("cache");
        let plugin_dir = base_local.join("plugins");
        let log_dir = base_local.join("logs");

        for dir in [&data_dir, &cache_dir, &plugin_dir, &log_dir] {
            fs::create_dir_all(dir)
                .map_err(|e| AppError::internal(format!("create app dir: {e}")))?;
        }

        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(res_dir) = app.path().resource_dir() {
            candidates.push(res_dir);
        }
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                candidates.push(exe_dir.to_path_buf());
            }
        }
        candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"));

        let dll_name = if cfg!(target_os = "windows") {
            "pdfium.dll"
        } else if cfg!(target_os = "macos") {
            "libpdfium.dylib"
        } else {
            "libpdfium.so"
        };
        let bundled_resource_dir = candidates
            .iter()
            .find(|dir| {
                dir.join(dll_name).is_file() || dir.join("resources").join(dll_name).is_file()
            })
            .cloned()
            .or_else(|| candidates.into_iter().next());

        let device_file = data_dir.join("device.id");
        let device_id = match fs::read_to_string(&device_file) {
            Ok(id) if !id.trim().is_empty() => id.trim().to_string(),
            _ => {
                let id = new_device_id();
                let _ = fs::write(&device_file, &id);
                id
            }
        };

        let secure_store_path = data_dir.join("secure_store.json");
        let initial_store: HashMap<String, String> = fs::read_to_string(&secure_store_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

        Ok(Self {
            data_dir,
            cache_dir,
            plugin_dir,
            log_dir,
            bundled_resource_dir,
            device_id,
            secure_store_path,
            secure_mem: Mutex::new(initial_store),
        })
    }
}

impl PlatformHost for WindowsDesktopHost {
    fn platform_kind(&self) -> PlatformKind {
        #[cfg(target_os = "windows")]
        {
            PlatformKind::Windows
        }
        #[cfg(target_os = "macos")]
        {
            PlatformKind::MacOs
        }
        #[cfg(target_os = "linux")]
        {
            PlatformKind::Linux
        }
    }

    fn form_factor(&self) -> FormFactor {
        FormFactor::Desktop
    }

    fn plugin_policy(&self) -> PluginPolicy {
        PluginPolicy::DynamicDownload
    }

    fn device_id(&self) -> &str {
        &self.device_id
    }

    fn app_data_dir_uri(&self) -> Result<ResourceUri, AppError> {
        uri_from_local_path(&self.data_dir)
    }

    fn cache_dir_uri(&self) -> Result<ResourceUri, AppError> {
        uri_from_local_path(&self.cache_dir)
    }

    fn plugin_dir_uri(&self) -> Result<ResourceUri, AppError> {
        uri_from_local_path(&self.plugin_dir)
    }

    fn log_dir_uri(&self) -> Result<ResourceUri, AppError> {
        uri_from_local_path(&self.log_dir)
    }

    fn system_locale(&self) -> Option<String> {
        None
    }

    fn secure_store_get(&self, key: &str) -> Result<Option<String>, AppError> {
        let guard = self.secure_mem.lock().unwrap_or_else(|p| p.into_inner());
        Ok(guard.get(key).cloned())
    }

    fn secure_store_set(&self, key: &str, value: &str) -> Result<(), AppError> {
        let mut guard = self.secure_mem.lock().unwrap_or_else(|p| p.into_inner());
        if value.is_empty() {
            guard.remove(key);
        } else {
            guard.insert(key.to_string(), value.to_string());
        }
        let encoded = serde_json::to_string_pretty(&*guard)
            .map_err(|e| AppError::internal(format!("encode secure store: {e}")))?;
        fs::write(&self.secure_store_path, encoded)
            .map_err(|e| AppError::internal(format!("write secure store: {e}")))?;
        Ok(())
    }

    fn register_platform_vfs_providers(&self) -> Vec<Box<dyn VfsProvider>> {
        Vec::new()
    }

    fn bundled_resource_dir_uri(&self) -> Result<Option<ResourceUri>, AppError> {
        match &self.bundled_resource_dir {
            Some(dir) => Ok(Some(uri_from_local_path(dir)?)),
            None => Ok(None),
        }
    }

    fn download_file(
        &self,
        url: &str,
        dest_path: &std::path::Path,
        on_progress: &dyn Fn(u64, Option<u64>),
    ) -> Result<(), AppError> {
        if let Some(parent) = dest_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut cmd = std::process::Command::new("curl.exe");
        cmd.args(["-fL", "--silent", "--show-error", "--output"])
            .arg(dest_path)
            .arg(url);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::internal(format!("spawn download: {e}")))?;

        loop {
            if let Ok(meta) = fs::metadata(dest_path) {
                on_progress(meta.len(), None);
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    if status.success() {
                        let final_len = fs::metadata(dest_path).map(|m| m.len()).unwrap_or(0);
                        on_progress(final_len, Some(final_len));
                        return Ok(());
                    }
                    return Err(AppError::internal(format!(
                        "plugin download failed with status {status}"
                    )));
                }
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(120)),
                Err(e) => return Err(AppError::internal(format!("wait download: {e}"))),
            }
        }
    }
}

pub struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn emit(&self, event: EngineEvent) {
        let _ = self.app.emit("omniview://engine-event", event);
    }
}
