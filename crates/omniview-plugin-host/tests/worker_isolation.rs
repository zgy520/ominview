use omniview_core::{
    AppError, CancelToken, DocumentCapabilities, DocumentMetadata, DocumentProvider, EngineEvent,
    EventSink, InvokeContext, OpenRequest, ReadSeek, ResourceHandle, ResourceUri,
};
use omniview_plugin_host::{
    encode_binary_asset_frame, read_frame, write_frame, FrameKind, WorkerDocumentProvider,
    WorkerLaunchSpec, WorkerProcessSupervisor, WorkerRequest, WorkerResponse,
};
use serde_json::json;
use std::io::{self, Cursor};
use std::sync::Arc;

const WORKER_ENV_FLAG: &str = "OMNIVIEW_MOCK_WORKER_MODE";

struct NoopSink;
impl EventSink for NoopSink {
    fn emit(&self, _event: EngineEvent) {}
}

struct MemoryHandle {
    uri: ResourceUri,
    data: Vec<u8>,
}

impl ResourceHandle for MemoryHandle {
    fn uri(&self) -> &ResourceUri {
        &self.uri
    }
    fn size_bytes(&self) -> Option<u64> {
        Some(self.data.len() as u64)
    }
    fn try_local_path(&self) -> Option<&std::path::Path> {
        None
    }
    fn open_reader(&self) -> Result<Box<dyn io::Read + Send>, AppError> {
        Ok(Box::new(Cursor::new(self.data.clone())))
    }
    fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
        Ok(Box::new(Cursor::new(self.data.clone())))
    }
}

fn run_mock_worker_loop() {
    let mut stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    let mut next_session = 100u64;

    while let Ok((kind, payload)) = read_frame(&mut stdin) {
        if kind != FrameKind::JsonRpc {
            break;
        }
        let req: WorkerRequest = match serde_json::from_slice(&payload) {
            Ok(r) => r,
            Err(_) => break,
        };

        match req.method.as_str() {
            "shutdown" => break,
            "doc.open" => {
                next_session += 1;
                let resp = WorkerResponse {
                    id: req.id,
                    ok: true,
                    result: Some(json!({
                        "session_id": next_session,
                        "capabilities": DocumentCapabilities::default(),
                        "metadata": DocumentMetadata {
                            title: req.params["display_name"].as_str().unwrap_or("doc").to_string(),
                            mime_or_ext: "ofd".to_string(),
                            size_bytes: req.params["size_bytes"].as_u64(),
                        }
                    })),
                    error: None,
                };
                let bytes = serde_json::to_vec(&resp).expect("serialize open");
                write_frame(&mut stdout, FrameKind::JsonRpc, &bytes).expect("write open");
            }
            "doc.invoke" => {
                let action = req.params["action"].as_str().unwrap_or("");
                if action == "simulate_crash" {
                    // Immediately abort child process without sending a response.
                    std::process::exit(137);
                }
                let resp = WorkerResponse {
                    id: req.id,
                    ok: true,
                    result: Some(json!({
                        "echo_action": action,
                        "session_id": req.params["session_id"],
                        "payload": req.params["payload"],
                    })),
                    error: None,
                };
                let bytes = serde_json::to_vec(&resp).expect("serialize invoke");
                write_frame(&mut stdout, FrameKind::JsonRpc, &bytes).expect("write invoke");
            }
            "doc.read_asset" => {
                let raw_png_stub: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
                let frame = encode_binary_asset_frame(req.id, "image/png", &raw_png_stub);
                write_frame(&mut stdout, FrameKind::BinaryAsset, &frame).expect("write asset");
            }
            "doc.outline" => {
                let resp = WorkerResponse {
                    id: req.id,
                    ok: true,
                    result: Some(json!([])),
                    error: None,
                };
                let bytes = serde_json::to_vec(&resp).expect("serialize outline");
                write_frame(&mut stdout, FrameKind::JsonRpc, &bytes).expect("write outline");
            }
            "doc.close" => {
                let resp = WorkerResponse {
                    id: req.id,
                    ok: true,
                    result: Some(json!(true)),
                    error: None,
                };
                let bytes = serde_json::to_vec(&resp).expect("serialize close");
                let _ = write_frame(&mut stdout, FrameKind::JsonRpc, &bytes);
            }
            other => {
                let resp = WorkerResponse {
                    id: req.id,
                    ok: false,
                    result: None,
                    error: Some(AppError::unsupported_action("ofd", other)),
                };
                let bytes = serde_json::to_vec(&resp).expect("serialize err");
                write_frame(&mut stdout, FrameKind::JsonRpc, &bytes).expect("write err");
            }
        }
    }
}

fn main() {
    if std::env::var(WORKER_ENV_FLAG).ok().as_deref() == Some("1") {
        run_mock_worker_loop();
        return;
    }

    let exe = std::env::current_exe().expect("current test exe");
    let spec = WorkerLaunchSpec::new(exe).with_env(WORKER_ENV_FLAG, "1");
    let supervisor = Arc::new(WorkerProcessSupervisor::new("omniview.worker.ofd", spec));
    let provider = WorkerDocumentProvider::new(
        "worker.ofd",
        "ofd",
        vec!["ofd".to_string()],
        Arc::clone(&supervisor),
    );

    assert_eq!(provider.match_extension("OFD").as_deref(), Some("ofd"));

    let uri = ResourceUri::parse("file:///D:/invoice.ofd").expect("uri");
    let handle: Arc<dyn ResourceHandle> = Arc::new(MemoryHandle {
        uri: uri.clone(),
        data: b"PK\x03\x04mock-ofd".to_vec(),
    });
    let open_req = OpenRequest {
        uri: &uri,
        display_name: "invoice.ofd",
        mime_or_ext: "ofd",
        handle,
    };

    let session = provider.open(&open_req).expect("open via worker_process");
    assert_eq!(session.viewer_kind(), "ofd");
    assert_eq!(
        session.metadata().expect("meta").title,
        "invoice.ofd".to_string()
    );

    let sink: Arc<dyn EventSink> = Arc::new(NoopSink);
    let ctx = InvokeContext {
        doc_id: 1,
        doc_uri: &uri,
        request_id: 42,
        cancel: CancelToken::new(),
        sink: Arc::clone(&sink),
    };

    // 1. Track B invoke over JSON-RPC frame
    let invoke_res = Arc::clone(&session)
        .invoke("page.info", json!({ "page": 1 }), &ctx)
        .expect("worker invoke");
    assert_eq!(invoke_res["echo_action"], json!("page.info"));
    assert_eq!(invoke_res["payload"]["page"], json!(1));

    // 2. Zero-Base64 binary asset over FrameKind::BinaryAsset
    let asset = session
        .as_asset_provider()
        .expect("worker supports assets")
        .read_asset("page/1", Some("dpi=144"), &ctx)
        .expect("worker binary asset");
    assert_eq!(asset.mime, "image/png");
    assert_eq!(
        asset.bytes.as_ref(),
        &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]
    );

    // 3. Simulate fatal worker crash; host must isolate it cleanly and return recoverable error.
    let crash_err = Arc::clone(&session)
        .invoke("simulate_crash", json!({}), &ctx)
        .expect_err("simulated crash must return AppError");
    assert!(crash_err.recoverable);
    assert_eq!(crash_err.params["plugin_id"], json!("omniview.worker.ofd"));
    assert_eq!(crash_err.params["reason"], json!("plugin_worker_crashed"));

    // 4. Subsequent request transparently respawns a fresh isolated worker process.
    let recovered = Arc::clone(&session)
        .invoke("ping_after_crash", json!({ "ok": true }), &ctx)
        .expect("worker must auto-restart after crash");
    assert_eq!(recovered["echo_action"], json!("ping_after_crash"));
    assert_eq!(supervisor.restart_count(), 1);

    drop(session);
    supervisor.shutdown();
}
