use crate::descriptor::{
    builtin_pdfium_descriptor, current_platform_tag, pdfium_entry_filename, PluginDescriptor,
};
use crate::manifest::{PluginManifest, PluginStatus, CURRENT_ABI_VERSION, PDFIUM_PLUGIN_ID};
use crate::verify::{extract_entry_from_tgz, sha256_file, verify_plugin_dir};
use omniview_core::{
    AppError, EngineEvent, EventSink, PlatformHost, PluginHostPort, PluginPolicy, PluginResolver,
};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

pub struct PluginManager {
    plugin_root: PathBuf,
    bundled_dirs: Vec<PathBuf>,
    policy: PluginPolicy,
    descriptors: RwLock<HashMap<String, PluginDescriptor>>,
}

impl PluginManager {
    pub fn new(plugin_root: PathBuf, policy: PluginPolicy) -> Self {
        Self::with_bundled_dirs(plugin_root, Vec::new(), policy)
    }

    pub fn with_bundled_dirs(
        plugin_root: PathBuf,
        bundled_dirs: Vec<PathBuf>,
        policy: PluginPolicy,
    ) -> Self {
        let _ = fs::create_dir_all(&plugin_root);
        let mut descriptors = HashMap::new();
        let pdfium = builtin_pdfium_descriptor();
        descriptors.insert(pdfium.id.clone(), pdfium);
        Self {
            plugin_root,
            bundled_dirs,
            policy,
            descriptors: RwLock::new(descriptors),
        }
    }

    /// Registers or overrides a data-driven plugin descriptor without changing host or engine code.
    pub fn register_descriptor(&self, descriptor: PluginDescriptor) {
        let mut guard = self
            .descriptors
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(descriptor.id.clone(), descriptor);
    }

    pub fn descriptor(&self, plugin_id: &str) -> Option<PluginDescriptor> {
        let guard = self
            .descriptors
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.get(plugin_id).cloned()
    }

    pub fn platform_tag() -> &'static str {
        current_platform_tag()
    }

    pub fn pdfium_entry_filename() -> &'static str {
        pdfium_entry_filename()
    }

    fn find_bundled_plugin(&self, desc: &PluginDescriptor) -> Option<(PluginManifest, PathBuf)> {
        if !desc.allow_bundled_discovery {
            return None;
        }
        let entry_name = &desc.entry_filename;
        for dir in &self.bundled_dirs {
            for candidate in [dir.join(entry_name), dir.join("resources").join(entry_name)] {
                if candidate.is_file() {
                    if let Ok(sha256) = sha256_file(&candidate) {
                        let manifest = PluginManifest {
                            id: desc.id.clone(),
                            version: "bundled".to_string(),
                            abi_version: CURRENT_ABI_VERSION,
                            platform: Self::platform_tag().to_string(),
                            entry: entry_name.clone(),
                            sha256,
                            min_app_version: desc.min_app_version.clone(),
                            isolation_mode: desc.isolation_mode,
                        };
                        return Some((manifest, candidate));
                    }
                }
            }
        }
        None
    }

    fn find_verified_plugin(&self, plugin_id: &str) -> Result<(PluginManifest, PathBuf), AppError> {
        let base_dir = self.plugin_root.join(plugin_id);
        let mut last_err = AppError::plugin_not_installed(plugin_id);

        if let Ok(entries) = fs::read_dir(&base_dir) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            versions.sort();
            versions.reverse();

            for ver_dir in versions {
                match verify_plugin_dir(&ver_dir, plugin_id) {
                    Ok(found) => return Ok(found),
                    Err(err) => last_err = err,
                }
            }
        }

        if let Some(desc) = self.descriptor(plugin_id) {
            if let Some(bundled) = self.find_bundled_plugin(&desc) {
                return Ok(bundled);
            }
        }

        Err(last_err)
    }

    pub fn resolve_verified_entry(&self, plugin_id: &str) -> Result<PathBuf, AppError> {
        self.find_verified_plugin(plugin_id).map(|(_, p)| p)
    }

    pub fn status(&self, plugin_id: &str) -> PluginStatus {
        match self.find_verified_plugin(plugin_id) {
            Ok((manifest, entry_path)) => PluginStatus {
                plugin_id: plugin_id.to_string(),
                installed: true,
                version: Some(manifest.version),
                abi_version: Some(manifest.abi_version),
                policy: self.policy,
                entry_ready: entry_path.is_file(),
                sha256: Some(manifest.sha256),
            },
            Err(_) => PluginStatus {
                plugin_id: plugin_id.to_string(),
                installed: false,
                version: None,
                abi_version: None,
                policy: self.policy,
                entry_ready: false,
                sha256: None,
            },
        }
    }

    pub fn list_plugins(&self) -> Vec<PluginStatus> {
        let mut ids: Vec<String> = {
            let guard = self
                .descriptors
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.keys().cloned().collect()
        };
        ids.sort();
        ids.into_iter().map(|id| self.status(&id)).collect()
    }

    /// Installs any registered plugin from a local archive/binary or its configured download URL.
    pub fn install_plugin(
        &self,
        plugin_id: &str,
        host: &dyn PlatformHost,
        sink: &dyn EventSink,
        local_source: Option<&Path>,
        expected_sha256: Option<&str>,
    ) -> Result<PluginStatus, AppError> {
        let desc = self
            .descriptor(plugin_id)
            .ok_or_else(|| AppError::plugin_not_installed(plugin_id))?;

        if self.policy != PluginPolicy::DynamicDownload && local_source.is_none() {
            return Err(AppError::plugin_not_installed(plugin_id));
        }

        let target_dir = self.plugin_root.join(&desc.id).join(&desc.default_version);
        fs::create_dir_all(&target_dir)
            .map_err(|e| AppError::internal(format!("mkdir plugin ver: {e}")))?;

        let entry_name = &desc.entry_filename;
        let dest_entry = target_dir.join(entry_name);

        match local_source {
            Some(src) => {
                let lower = src.to_string_lossy().to_ascii_lowercase();
                if lower.ends_with(".tgz") || lower.ends_with(".tar.gz") {
                    extract_entry_from_tgz(src, entry_name, &dest_entry)?;
                } else if src.is_file() {
                    fs::copy(src, &dest_entry)
                        .map_err(|e| AppError::internal(format!("copy plugin binary: {e}")))?;
                } else {
                    return Err(AppError::file_not_found(&src.to_string_lossy()));
                }
            }
            None => {
                let url = desc
                    .download_url
                    .as_deref()
                    .ok_or_else(|| AppError::plugin_not_installed(plugin_id))?;
                let tmp_tgz = target_dir.join("plugin-download.tgz");
                let plugin_id_owned = desc.id.clone();
                host.download_file(url, &tmp_tgz, &|recv, total| {
                    sink.emit(EngineEvent::PluginDownloadProgress {
                        plugin_id: plugin_id_owned.clone(),
                        received_bytes: recv,
                        total_bytes: total,
                    });
                })?;
                let extract_res = extract_entry_from_tgz(&tmp_tgz, entry_name, &dest_entry);
                let _ = fs::remove_file(&tmp_tgz);
                extract_res?;
            }
        }

        let actual_sha = sha256_file(&dest_entry)?;
        if let Some(expected) = expected_sha256 {
            if !actual_sha.eq_ignore_ascii_case(expected.trim()) {
                let _ = fs::remove_file(&dest_entry);
                return Err(AppError::plugin_verification_failed(&desc.id));
            }
        }

        let manifest = PluginManifest {
            id: desc.id.clone(),
            version: desc.default_version.clone(),
            abi_version: CURRENT_ABI_VERSION,
            platform: Self::platform_tag().to_string(),
            entry: entry_name.clone(),
            sha256: actual_sha,
            min_app_version: desc.min_app_version.clone(),
            isolation_mode: desc.isolation_mode,
        };
        let manifest_json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| AppError::internal(format!("serialize manifest: {e}")))?;
        fs::write(target_dir.join("manifest.json"), manifest_json)
            .map_err(|e| AppError::internal(format!("write manifest: {e}")))?;

        let _ = verify_plugin_dir(&target_dir, &desc.id)?;
        Ok(self.status(&desc.id))
    }

    pub fn uninstall_plugin(&self, plugin_id: &str) -> Result<bool, AppError> {
        let base_dir = self.plugin_root.join(plugin_id);
        if !base_dir.exists() {
            return Ok(false);
        }
        fs::remove_dir_all(&base_dir)
            .map_err(|e| AppError::internal(format!("remove plugin dir: {e}")))?;
        Ok(true)
    }

    /// Backwards-compatible helper delegating to the generic [`PluginManager::install_plugin`] path.
    pub fn install_pdfium(
        &self,
        host: &dyn PlatformHost,
        sink: &dyn EventSink,
        local_source: Option<&Path>,
        expected_sha256: Option<&str>,
    ) -> Result<PluginStatus, AppError> {
        self.install_plugin(PDFIUM_PLUGIN_ID, host, sink, local_source, expected_sha256)
    }
}

impl PluginResolver for PluginManager {
    fn resolve_verified_entry(&self, plugin_id: &str) -> Result<PathBuf, AppError> {
        PluginManager::resolve_verified_entry(self, plugin_id)
    }
}

impl PluginHostPort for PluginManager {
    fn status(&self, plugin_id: &str) -> PluginStatus {
        PluginManager::status(self, plugin_id)
    }

    fn list_plugins(&self) -> Vec<PluginStatus> {
        PluginManager::list_plugins(self)
    }

    fn install_plugin(
        &self,
        plugin_id: &str,
        host: &dyn PlatformHost,
        sink: &dyn EventSink,
        local_source: Option<&Path>,
        expected_sha256: Option<&str>,
    ) -> Result<PluginStatus, AppError> {
        PluginManager::install_plugin(self, plugin_id, host, sink, local_source, expected_sha256)
    }

    fn uninstall_plugin(&self, plugin_id: &str) -> Result<bool, AppError> {
        PluginManager::uninstall_plugin(self, plugin_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::IsolationMode;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use omniview_core::{ErrorCode, FormFactor, PlatformKind, ResourceUri, VfsProvider};
    use std::fs::File;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct DummyHost;
    impl PlatformHost for DummyHost {
        fn platform_kind(&self) -> PlatformKind {
            PlatformKind::Windows
        }
        fn form_factor(&self) -> FormFactor {
            FormFactor::Desktop
        }
        fn plugin_policy(&self) -> PluginPolicy {
            PluginPolicy::DynamicDownload
        }
        fn device_id(&self) -> &str {
            "dummy"
        }
        fn app_data_dir_uri(&self) -> Result<ResourceUri, AppError> {
            Err(AppError::unsupported_scheme("file"))
        }
        fn cache_dir_uri(&self) -> Result<ResourceUri, AppError> {
            Err(AppError::unsupported_scheme("file"))
        }
        fn plugin_dir_uri(&self) -> Result<ResourceUri, AppError> {
            Err(AppError::unsupported_scheme("file"))
        }
        fn log_dir_uri(&self) -> Result<ResourceUri, AppError> {
            Err(AppError::unsupported_scheme("file"))
        }
        fn system_locale(&self) -> Option<String> {
            None
        }
        fn secure_store_get(&self, _key: &str) -> Result<Option<String>, AppError> {
            Ok(None)
        }
        fn secure_store_set(&self, _key: &str, _value: &str) -> Result<(), AppError> {
            Ok(())
        }
        fn register_platform_vfs_providers(&self) -> Vec<Box<dyn VfsProvider>> {
            Vec::new()
        }
    }

    struct NoopSink;
    impl EventSink for NoopSink {
        fn emit(&self, _event: EngineEvent) {}
    }

    fn build_tar_header(name: &str, size: u64) -> [u8; 512] {
        let mut h = [0u8; 512];
        let nb = name.as_bytes();
        h[..nb.len()].copy_from_slice(nb);
        h[100..107].copy_from_slice(b"000755\0");
        h[108..115].copy_from_slice(b"000000\0");
        h[116..123].copy_from_slice(b"000000\0");
        let sz_str = format!("{size:011o}\0");
        h[124..136].copy_from_slice(sz_str.as_bytes());
        h[136..148].copy_from_slice(b"00000000000\0");
        h[148..156].copy_from_slice(b"        ");
        h[156] = b'0';
        h[257..263].copy_from_slice(b"ustar\0");
        h[263..265].copy_from_slice(b"00");
        let sum: u32 = h.iter().map(|&b| u32::from(b)).sum();
        let sum_str = format!("{sum:06o}\0 ");
        h[148..156].copy_from_slice(sum_str.as_bytes());
        h
    }

    #[test]
    fn verifies_sha256_abi_and_installs_from_tgz_or_rejects_tampering() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("omniview_plugin_test_{nanos}"));
        fs::create_dir_all(&root).expect("mkdir");
        let mgr = PluginManager::new(root.clone(), PluginPolicy::DynamicDownload);
        assert!(!mgr.status(PDFIUM_PLUGIN_ID).installed);

        let tgz_path = root.join("sample_pdfium.tgz");
        let payload = b"MZ-synthetic-pdfium-binary-for-sha256-test";
        {
            let f = File::create(&tgz_path).expect("create tgz");
            let mut gz = GzEncoder::new(f, Compression::default());
            let entry_path = format!("bin/{}", PluginManager::pdfium_entry_filename());
            gz.write_all(&build_tar_header(&entry_path, payload.len() as u64))
                .expect("write hdr");
            gz.write_all(payload).expect("write payload");
            let pad = 512 - (payload.len() % 512);
            if pad < 512 {
                gz.write_all(&vec![0u8; pad]).expect("pad");
            }
            gz.write_all(&[0u8; 1024]).expect("eof");
            gz.finish().expect("finish gz");
        }

        let status = mgr
            .install_pdfium(&DummyHost, &NoopSink, Some(&tgz_path), None)
            .expect("install from tgz");
        assert!(status.installed);
        assert!(status.entry_ready);
        let entry = mgr
            .resolve_verified_entry(PDFIUM_PLUGIN_ID)
            .expect("resolve verified entry");
        assert_eq!(fs::read(&entry).expect("read entry"), payload);

        // Tamper binary and verify failure
        fs::write(&entry, b"tampered-binary").expect("tamper");
        assert!(!mgr.status(PDFIUM_PLUGIN_ID).installed);
        let err = mgr
            .resolve_verified_entry(PDFIUM_PLUGIN_ID)
            .expect_err("tampered binary must fail verification");
        assert_eq!(err.code, ErrorCode::PluginVerificationFailed);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn discovers_bundled_pdfium_without_download() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("omniview_bundled_pdfium_{nanos}"));
        let plugin_root = root.join("plugins");
        let res_dir = root.join("resources");
        fs::create_dir_all(&res_dir).expect("mkdir res");
        let dll_path = res_dir.join(PluginManager::pdfium_entry_filename());
        fs::write(&dll_path, b"MZ-bundled-pdfium").expect("write bundled");

        let mgr = PluginManager::with_bundled_dirs(
            plugin_root,
            vec![res_dir],
            PluginPolicy::DynamicDownload,
        );
        let status = mgr.status(PDFIUM_PLUGIN_ID);
        assert!(status.installed);
        assert!(status.entry_ready);
        assert_eq!(status.version.as_deref(), Some("bundled"));
        assert_eq!(
            mgr.resolve_verified_entry(PDFIUM_PLUGIN_ID)
                .expect("resolve bundled"),
            dll_path
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn registers_installs_lists_and_uninstalls_custom_worker_plugin() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("omniview_custom_plugin_{nanos}"));
        fs::create_dir_all(&root).expect("mkdir");
        let mgr = PluginManager::new(root.join("plugins"), PluginPolicy::DynamicDownload);

        let custom_id = "omniview.worker.ofd";
        mgr.register_descriptor(PluginDescriptor {
            id: custom_id.to_string(),
            default_version: "0.2.0".to_string(),
            entry_filename: "ofd-worker.bin".to_string(),
            download_url: None,
            min_app_version: "0.1.0".to_string(),
            isolation_mode: IsolationMode::WorkerProcess,
            allow_bundled_discovery: false,
        });

        let src_bin = root.join("ofd-worker.bin");
        fs::write(&src_bin, b"synthetic-ofd-worker-binary").expect("write bin");

        let installed = mgr
            .install_plugin(custom_id, &DummyHost, &NoopSink, Some(&src_bin), None)
            .expect("install custom worker plugin");
        assert!(installed.installed);
        assert_eq!(installed.version.as_deref(), Some("0.2.0"));

        let listed = mgr.list_plugins();
        assert!(listed
            .iter()
            .any(|p| p.plugin_id == custom_id && p.installed));
        assert!(listed.iter().any(|p| p.plugin_id == PDFIUM_PLUGIN_ID));

        assert!(mgr.uninstall_plugin(custom_id).expect("uninstall"));
        assert!(!mgr.status(custom_id).installed);

        let _ = fs::remove_dir_all(&root);
    }
}
