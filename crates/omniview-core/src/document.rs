use crate::error::AppError;
use crate::uri::ResourceUri;
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    File,
    Directory,
    Volume,
    WebPage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VfsEntry {
    pub uri: ResourceUri,
    pub parent_uri: Option<ResourceUri>,
    pub name: String,
    pub kind: ResourceKind,
    pub size_bytes: Option<u64>,
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveResourceStat {
    pub size_bytes: u64,
    pub modified_unix_nanos: Option<u128>,
    pub created_unix_nanos: Option<u128>,
}

pub trait ReadSeek: Read + Seek {}
impl<T: Read + Seek> ReadSeek for T {}

pub trait ResourceHandle: Send + Sync {
    fn uri(&self) -> &ResourceUri;
    /// Returns `Some` only when direct local memory-mapping is safe; `None` for remote/virtual streams.
    fn try_local_path(&self) -> Option<&Path>;
    fn size_bytes(&self) -> Option<u64>;
    fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError>;
    fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError>;
    fn live_stat(&self) -> Result<Option<LiveResourceStat>, AppError> {
        Ok(self.size_bytes().map(|size_bytes| LiveResourceStat {
            size_bytes,
            modified_unix_nanos: None,
            created_unix_nanos: None,
        }))
    }
}

pub trait VfsProvider: Send + Sync {
    fn scheme(&self) -> &'static str;
    fn stat(&self, uri: &ResourceUri) -> Result<VfsEntry, AppError>;
    fn list_dir(&self, dir_uri: &ResourceUri) -> Result<Vec<VfsEntry>, AppError>;
    fn open_read(&self, uri: &ResourceUri) -> Result<Box<dyn ResourceHandle>, AppError>;
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentCapabilities {
    pub read: bool,
    pub search: bool,
    pub outline: bool,
    pub text_extract: bool,
    pub edit: bool,
    pub export: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentMetadata {
    pub title: String,
    pub mime_or_ext: String,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutlineNode {
    pub title: String,
    pub level: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextChunk {
    pub text: String,
    pub byte_offset: u64,
}

pub trait DocumentProvider: Send + Sync {
    fn id(&self) -> &'static str;
    fn supported_extensions(&self) -> &'static [&'static str];
    fn sniff_magic(&self, header: &[u8]) -> bool;
    fn open(&self, resource: &dyn ResourceHandle) -> Result<Box<dyn DocumentSession>, AppError>;
}

pub trait DocumentSession: Send + Sync {
    fn capabilities(&self) -> DocumentCapabilities;
    fn metadata(&self) -> Result<DocumentMetadata, AppError>;
    fn outline(&self) -> Result<Vec<OutlineNode>, AppError>;
    fn extract_text_stream(
        &self,
        sink: &mut dyn FnMut(TextChunk) -> Result<(), AppError>,
    ) -> Result<(), AppError>;
}

pub trait EditableDocument: DocumentSession {
    fn apply_patch(&mut self, patch_json: serde_json::Value) -> Result<(), AppError>;
    fn save(&mut self, target_uri: &ResourceUri) -> Result<(), AppError>;
}

pub trait ExportableDocument: DocumentSession {
    fn supported_targets(&self) -> &'static [&'static str];
    fn export_to(&self, target_ext: &str, out_uri: &ResourceUri) -> Result<(), AppError>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntitlementTier {
    Free,
    Pro,
    ProAiAddon,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntitlementStatus {
    pub tier: EntitlementTier,
    pub offline_grace_active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdSlotConfig {
    pub enabled: bool,
    pub delay_ms: u64,
    pub consent_required: bool,
    pub payload_ready: bool,
}
