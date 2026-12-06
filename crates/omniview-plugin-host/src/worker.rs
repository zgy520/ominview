use omniview_core::{
    AppError, AssetPayload, AssetProvider, CancelToken, DocumentCapabilities, DocumentMetadata,
    DocumentProvider, DocumentSession, InvokeContext, OpenRequest, OutlineNode, TextChunk,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

pub const WORKER_FRAME_MAGIC: [u8; 4] = *b"OVWK";
pub const MAX_WORKER_FRAME_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    JsonRpc = 1,
    BinaryAsset = 2,
}

impl FrameKind {
    fn from_byte(byte: u8) -> Result<Self, AppError> {
        match byte {
            1 => Ok(Self::JsonRpc),
            2 => Ok(Self::BinaryAsset),
            other => Err(AppError::corrupted_document(format!(
                "unknown worker frame kind: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerRequest {
    pub id: u64,
    pub method: String,
    pub params: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerResponse {
    pub id: u64,
    pub ok: bool,
    pub result: Option<serde_json::Value>,
    pub error: Option<AppError>,
}

/// Writes a framed packet (`"OVWK" + u32_le len + u8 kind + payload`) to a stream.
pub fn write_frame<W: Write>(
    writer: &mut W,
    kind: FrameKind,
    payload: &[u8],
) -> Result<(), io::Error> {
    if payload.len() > MAX_WORKER_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "worker frame exceeds cap",
        ));
    }
    let len_bytes = (payload.len() as u32).to_le_bytes();
    writer.write_all(&WORKER_FRAME_MAGIC)?;
    writer.write_all(&len_bytes)?;
    writer.write_all(&[kind as u8])?;
    writer.write_all(payload)?;
    writer.flush()
}

/// Reads a single framed packet from a stream, enforcing magic header and maximum frame size.
pub fn read_frame<R: Read>(reader: &mut R) -> Result<(FrameKind, Vec<u8>), io::Error> {
    let mut header = [0u8; 9];
    reader.read_exact(&mut header)?;
    if header[0..4] != WORKER_FRAME_MAGIC {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid worker frame magic",
        ));
    }
    let payload_len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if payload_len > MAX_WORKER_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "worker frame payload exceeds cap",
        ));
    }
    let kind = FrameKind::from_byte(header[8])
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid worker frame kind"))?;
    let mut buf = vec![0u8; payload_len];
    reader.read_exact(&mut buf)?;
    Ok((kind, buf))
}

/// Encodes a binary asset frame body: `[u64_le req_id][u32_le mime_len][mime][raw bytes]`.
pub fn encode_binary_asset_frame(req_id: u64, mime: &str, bytes: &[u8]) -> Vec<u8> {
    let mime_bytes = mime.as_bytes();
    let mut out = Vec::with_capacity(8 + 4 + mime_bytes.len() + bytes.len());
    out.extend_from_slice(&req_id.to_le_bytes());
    out.extend_from_slice(&(mime_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(mime_bytes);
    out.extend_from_slice(bytes);
    out
}

fn canonical_asset_mime(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/webp" => "image/webp",
        "image/svg+xml" => "image/svg+xml",
        "image/gif" => "image/gif",
        "image/bmp" => "image/bmp",
        "image/tiff" => "image/tiff",
        "application/pdf" => "application/pdf",
        "application/json" => "application/json",
        "text/html" | "text/html; charset=utf-8" => "text/html; charset=utf-8",
        "text/css" | "text/css; charset=utf-8" => "text/css; charset=utf-8",
        "text/plain" | "text/plain; charset=utf-8" => "text/plain; charset=utf-8",
        "font/woff2" => "font/woff2",
        "font/woff" => "font/woff",
        "font/ttf" => "font/ttf",
        "font/otf" => "font/otf",
        _ => "application/octet-stream",
    }
}

/// Decodes a binary asset frame body into `(req_id, AssetPayload)`.
pub fn decode_binary_asset_frame(payload: &[u8]) -> Result<(u64, AssetPayload), AppError> {
    if payload.len() < 12 {
        return Err(AppError::corrupted_document("truncated binary asset frame"));
    }
    let req_id = u64::from_le_bytes([
        payload[0], payload[1], payload[2], payload[3], payload[4], payload[5], payload[6],
        payload[7],
    ]);
    let mime_len = u32::from_le_bytes([payload[8], payload[9], payload[10], payload[11]]) as usize;
    let body_offset = 12usize.saturating_add(mime_len);
    if body_offset > payload.len() {
        return Err(AppError::corrupted_document(
            "invalid mime length in binary asset frame",
        ));
    }
    let mime_raw = std::str::from_utf8(&payload[12..body_offset])
        .map_err(|_| AppError::corrupted_document("non-utf8 mime in binary asset frame"))?;
    let mime = canonical_asset_mime(mime_raw);
    let bytes: Arc<[u8]> = Arc::from(&payload[body_offset..]);
    Ok((req_id, AssetPayload { bytes, mime }))
}

#[derive(Debug, Clone)]
pub struct WorkerLaunchSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
}

impl WorkerLaunchSpec {
    pub fn new(program: PathBuf) -> Self {
        Self {
            program,
            args: Vec::new(),
            env: HashMap::new(),
        }
    }

    pub fn with_arg(mut self, arg: impl Into<String>) -> Self {
        self.args.push(arg.into());
        self
    }

    pub fn with_env(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.env.insert(key.into(), value.into());
        self
    }
}

struct RunningWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: ChildStdout,
}

impl RunningWorker {
    fn terminate(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Crash-isolated supervisor managing a `worker_process` child via framed stdin/stdout IPC.
pub struct WorkerProcessSupervisor {
    plugin_id: String,
    launch: WorkerLaunchSpec,
    next_req_id: AtomicU64,
    spawn_count: AtomicU64,
    state: Mutex<Option<RunningWorker>>,
}

impl WorkerProcessSupervisor {
    pub fn new(plugin_id: impl Into<String>, launch: WorkerLaunchSpec) -> Self {
        Self {
            plugin_id: plugin_id.into(),
            launch,
            next_req_id: AtomicU64::new(1),
            spawn_count: AtomicU64::new(0),
            state: Mutex::new(None),
        }
    }

    pub fn plugin_id(&self) -> &str {
        &self.plugin_id
    }

    pub fn restart_count(&self) -> u64 {
        self.spawn_count.load(Ordering::Relaxed).saturating_sub(1)
    }

    fn spawn_worker(&self) -> Result<RunningWorker, AppError> {
        let mut cmd = Command::new(&self.launch.program);
        cmd.args(&self.launch.args)
            .envs(&self.launch.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().map_err(|e| {
            AppError::plugin_crashed(&self.plugin_id, format!("spawn worker failed: {e}"))
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::plugin_crashed(&self.plugin_id, "missing worker stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::plugin_crashed(&self.plugin_id, "missing worker stdout"))?;
        Ok(RunningWorker {
            child,
            stdin,
            stdout,
        })
    }

    fn ensure_running<'a>(
        &self,
        guard: &'a mut Option<RunningWorker>,
    ) -> Result<&'a mut RunningWorker, AppError> {
        let need_spawn = match guard.as_mut() {
            None => true,
            Some(running) => matches!(running.child.try_wait(), Ok(Some(_)) | Err(_)),
        };
        if need_spawn {
            if let Some(old) = guard.take() {
                old.terminate();
            }
            *guard = Some(self.spawn_worker()?);
            self.spawn_count.fetch_add(1, Ordering::Relaxed);
        }
        guard
            .as_mut()
            .ok_or_else(|| AppError::plugin_crashed(&self.plugin_id, "worker unavailable"))
    }

    /// Sends a JSON-RPC request and awaits a JSON-RPC response; isolates worker crashes cleanly.
    pub fn call_json(
        &self,
        method: &str,
        params: serde_json::Value,
        cancel: &CancelToken,
    ) -> Result<serde_json::Value, AppError> {
        if cancel.is_cancelled() {
            return Err(AppError::internal("cancelled"));
        }
        let req_id = self.next_req_id.fetch_add(1, Ordering::Relaxed);
        let req = WorkerRequest {
            id: req_id,
            method: method.to_string(),
            params,
        };
        let encoded = serde_json::to_vec(&req)
            .map_err(|e| AppError::internal(format!("serialize worker request: {e}")))?;

        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let running = self.ensure_running(&mut guard)?;

        if let Err(err) = write_frame(&mut running.stdin, FrameKind::JsonRpc, &encoded) {
            if let Some(dead) = guard.take() {
                dead.terminate();
            }
            return Err(AppError::plugin_crashed(
                &self.plugin_id,
                format!("worker write failed: {err}"),
            ));
        }

        match read_frame(&mut running.stdout) {
            Ok((FrameKind::JsonRpc, payload)) => {
                let resp: WorkerResponse = serde_json::from_slice(&payload).map_err(|e| {
                    AppError::plugin_crashed(
                        &self.plugin_id,
                        format!("invalid worker json response: {e}"),
                    )
                })?;
                if resp.id != req_id {
                    return Err(AppError::plugin_crashed(
                        &self.plugin_id,
                        format!("mismatched worker response id {}", resp.id),
                    ));
                }
                if resp.ok {
                    Ok(resp.result.unwrap_or(serde_json::Value::Null))
                } else {
                    Err(resp.error.unwrap_or_else(|| {
                        AppError::plugin_crashed(&self.plugin_id, "worker returned error")
                    }))
                }
            }
            Ok((FrameKind::BinaryAsset, _)) => Err(AppError::plugin_crashed(
                &self.plugin_id,
                "unexpected binary asset frame for json rpc",
            )),
            Err(err) => {
                if let Some(dead) = guard.take() {
                    dead.terminate();
                }
                Err(AppError::plugin_crashed(
                    &self.plugin_id,
                    format!("worker exited unexpectedly: {err}"),
                ))
            }
        }
    }

    /// Sends a JSON-RPC request expecting a zero-Base64 `FrameKind::BinaryAsset` frame in response.
    pub fn call_binary_asset(
        &self,
        method: &str,
        params: serde_json::Value,
        cancel: &CancelToken,
    ) -> Result<AssetPayload, AppError> {
        if cancel.is_cancelled() {
            return Err(AppError::internal("cancelled"));
        }
        let req_id = self.next_req_id.fetch_add(1, Ordering::Relaxed);
        let req = WorkerRequest {
            id: req_id,
            method: method.to_string(),
            params,
        };
        let encoded = serde_json::to_vec(&req)
            .map_err(|e| AppError::internal(format!("serialize worker asset request: {e}")))?;

        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let running = self.ensure_running(&mut guard)?;

        if let Err(err) = write_frame(&mut running.stdin, FrameKind::JsonRpc, &encoded) {
            if let Some(dead) = guard.take() {
                dead.terminate();
            }
            return Err(AppError::plugin_crashed(
                &self.plugin_id,
                format!("worker asset write failed: {err}"),
            ));
        }

        match read_frame(&mut running.stdout) {
            Ok((FrameKind::BinaryAsset, payload)) => {
                let (resp_id, asset) = decode_binary_asset_frame(&payload)?;
                if resp_id != req_id {
                    return Err(AppError::plugin_crashed(
                        &self.plugin_id,
                        format!("mismatched binary asset response id {resp_id}"),
                    ));
                }
                Ok(asset)
            }
            Ok((FrameKind::JsonRpc, payload)) => {
                let resp: WorkerResponse = serde_json::from_slice(&payload).map_err(|e| {
                    AppError::plugin_crashed(
                        &self.plugin_id,
                        format!("invalid worker error response: {e}"),
                    )
                })?;
                Err(resp.error.unwrap_or_else(|| {
                    AppError::plugin_crashed(&self.plugin_id, "worker asset call failed")
                }))
            }
            Err(err) => {
                if let Some(dead) = guard.take() {
                    dead.terminate();
                }
                Err(AppError::plugin_crashed(
                    &self.plugin_id,
                    format!("worker crashed during asset transfer: {err}"),
                ))
            }
        }
    }

    pub fn shutdown(&self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(mut running) = guard.take() {
            let req = WorkerRequest {
                id: 0,
                method: "shutdown".to_string(),
                params: serde_json::Value::Null,
            };
            if let Ok(bytes) = serde_json::to_vec(&req) {
                let _ = write_frame(&mut running.stdin, FrameKind::JsonRpc, &bytes);
            }
            running.terminate();
        }
    }
}

impl Drop for WorkerProcessSupervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Microkernel `DocumentProvider` backed by a crash-isolated `worker_process` child.
pub struct WorkerDocumentProvider {
    provider_id: &'static str,
    viewer_kind: &'static str,
    extensions: Vec<String>,
    supervisor: Arc<WorkerProcessSupervisor>,
}

impl WorkerDocumentProvider {
    pub fn new(
        provider_id: &'static str,
        viewer_kind: &'static str,
        extensions: Vec<String>,
        supervisor: Arc<WorkerProcessSupervisor>,
    ) -> Self {
        Self {
            provider_id,
            viewer_kind,
            extensions,
            supervisor,
        }
    }

    pub fn supervisor(&self) -> &Arc<WorkerProcessSupervisor> {
        &self.supervisor
    }
}

impl DocumentProvider for WorkerDocumentProvider {
    fn id(&self) -> &'static str {
        self.provider_id
    }

    fn viewer_kind(&self) -> &'static str {
        self.viewer_kind
    }

    fn match_extension(&self, ext: &str) -> Option<String> {
        let lower = ext.to_ascii_lowercase();
        if self.extensions.iter().any(|e| e == &lower) {
            Some(lower)
        } else {
            None
        }
    }

    fn open(&self, req: &OpenRequest<'_>) -> Result<Arc<dyn DocumentSession>, AppError> {
        let cancel = CancelToken::new();
        let opened = self.supervisor.call_json(
            "doc.open",
            json!({
                "uri": req.uri.as_str(),
                "display_name": req.display_name,
                "mime_or_ext": req.mime_or_ext,
                "size_bytes": req.handle.size_bytes(),
            }),
            &cancel,
        )?;

        let remote_session_id = opened
            .get("session_id")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| {
                AppError::plugin_crashed(
                    self.supervisor.plugin_id(),
                    "missing session_id in worker doc.open response",
                )
            })?;
        let capabilities = opened
            .get("capabilities")
            .cloned()
            .and_then(|v| serde_json::from_value::<DocumentCapabilities>(v).ok())
            .unwrap_or_default();
        let metadata = opened
            .get("metadata")
            .cloned()
            .and_then(|v| serde_json::from_value::<DocumentMetadata>(v).ok())
            .unwrap_or(DocumentMetadata {
                title: req.display_name.to_string(),
                mime_or_ext: req.mime_or_ext.to_string(),
                size_bytes: req.handle.size_bytes(),
            });

        Ok(Arc::new(WorkerDocumentSession {
            viewer_kind: self.viewer_kind,
            remote_session_id,
            capabilities,
            metadata,
            supervisor: Arc::clone(&self.supervisor),
        }))
    }
}

pub struct WorkerDocumentSession {
    viewer_kind: &'static str,
    remote_session_id: u64,
    capabilities: DocumentCapabilities,
    metadata: DocumentMetadata,
    supervisor: Arc<WorkerProcessSupervisor>,
}

impl AssetProvider for WorkerDocumentSession {
    fn read_asset(
        &self,
        sub_path: &str,
        query: Option<&str>,
        ctx: &InvokeContext<'_>,
    ) -> Result<AssetPayload, AppError> {
        self.supervisor.call_binary_asset(
            "doc.read_asset",
            json!({
                "session_id": self.remote_session_id,
                "sub_path": sub_path,
                "query": query,
                "request_id": ctx.request_id,
            }),
            &ctx.cancel,
        )
    }
}

impl DocumentSession for WorkerDocumentSession {
    fn viewer_kind(&self) -> &'static str {
        self.viewer_kind
    }

    fn capabilities(&self) -> DocumentCapabilities {
        self.capabilities
    }

    fn metadata(&self) -> Result<DocumentMetadata, AppError> {
        Ok(self.metadata.clone())
    }

    fn outline(&self) -> Result<Vec<OutlineNode>, AppError> {
        let val = self.supervisor.call_json(
            "doc.outline",
            json!({ "session_id": self.remote_session_id }),
            &CancelToken::new(),
        )?;
        serde_json::from_value(val).map_err(|e| {
            AppError::plugin_crashed(self.supervisor.plugin_id(), format!("bad outline: {e}"))
        })
    }

    fn extract_text_stream(
        &self,
        _sink: &mut dyn FnMut(TextChunk) -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        Ok(())
    }

    fn invoke(
        self: Arc<Self>,
        action: &str,
        payload: serde_json::Value,
        ctx: &InvokeContext<'_>,
    ) -> Result<serde_json::Value, AppError> {
        self.supervisor.call_json(
            "doc.invoke",
            json!({
                "session_id": self.remote_session_id,
                "action": action,
                "payload": payload,
                "request_id": ctx.request_id,
            }),
            &ctx.cancel,
        )
    }

    fn as_asset_provider(&self) -> Option<&dyn AssetProvider> {
        Some(self)
    }
}

impl Drop for WorkerDocumentSession {
    fn drop(&mut self) {
        let _ = self.supervisor.call_json(
            "doc.close",
            json!({ "session_id": self.remote_session_id }),
            &CancelToken::new(),
        );
    }
}
