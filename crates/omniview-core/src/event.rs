use crate::anchor::AnchorCoordinate;
use crate::uri::ResourceUri;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Zero-dependency cancellation token for background rendering, search, and hashing tasks.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// Asynchronous engine events pushed to any host shell via `EventSink`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum EngineEvent {
    SearchHitBatch {
        request_id: u64,
        doc_id: u64,
        anchors: Vec<AnchorCoordinate>,
    },
    PluginDownloadProgress {
        plugin_id: String,
        received_bytes: u64,
        total_bytes: Option<u64>,
    },
    HashComputed {
        file_id: String,
        canonical_key: String,
    },
    SyncHandoffReceived {
        file_id: String,
        source_device: String,
    },
    PluginCrashed {
        plugin_id: String,
        doc_id: u64,
    },
    DocumentExternalModified {
        doc_id: u64,
        uri: ResourceUri,
    },
    TextIndexCompleted {
        doc_id: u64,
        total_lines: u64,
    },
    PdfSearchProgress {
        request_id: u64,
        doc_id: u64,
        scanned_pages: u32,
        total_pages: u32,
        matches: serde_json::Value,
        truncated: bool,
        done: bool,
    },
}

pub trait EventSink: Send + Sync {
    fn emit(&self, event: EngineEvent);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_token_propagates_across_clones() {
        let token = CancelToken::new();
        let worker_copy = token.clone();
        assert!(!worker_copy.is_cancelled());
        token.cancel();
        assert!(worker_copy.is_cancelled());
    }
}
