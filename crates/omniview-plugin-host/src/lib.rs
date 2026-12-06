pub mod descriptor;
pub mod manager;
pub mod manifest;
pub mod verify;
pub mod worker;

pub use descriptor::{
    builtin_pdfium_descriptor, current_platform_tag, pdfium_entry_filename, PluginDescriptor,
};
pub use manager::PluginManager;
pub use manifest::{
    IsolationMode, PluginManifest, PluginStatus, CURRENT_ABI_VERSION, PDFIUM_PLUGIN_ID,
};
pub use verify::{extract_entry_from_tgz, sha256_file, verify_plugin_dir};
pub use worker::{
    decode_binary_asset_frame, encode_binary_asset_frame, read_frame, write_frame, FrameKind,
    WorkerDocumentProvider, WorkerDocumentSession, WorkerLaunchSpec, WorkerProcessSupervisor,
    WorkerRequest, WorkerResponse, MAX_WORKER_FRAME_BYTES, WORKER_FRAME_MAGIC,
};
