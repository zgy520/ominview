use crate::state::AppState;
use std::sync::Arc;
use tauri::{http::Response, Manager, UriSchemeContext, UriSchemeResponder};

fn empty_404() -> Response<Vec<u8>> {
    Response::builder()
        .status(404)
        .body(Vec::<u8>::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub(crate) fn handle_asset_protocol<R: tauri::Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let path = request.uri().path().to_string();
    let query = request.uri().query().map(ToString::to_string);
    let engine = Arc::clone(&ctx.app_handle().state::<AppState>().engine);
    tauri::async_runtime::spawn_blocking(move || {
        let resp = match engine.read_asset_uri(&path, query.as_deref()) {
            Some(Ok(asset)) => Response::builder()
                .status(200)
                .header("Content-Type", asset.mime)
                .header("Access-Control-Allow-Origin", "*")
                .header("Cache-Control", "private, max-age=300")
                .body(asset.bytes.to_vec())
                .unwrap_or_else(|_| Response::new(Vec::new())),
            Some(Err(_)) | None => empty_404(),
        };
        responder.respond(resp);
    });
}

pub(crate) fn handle_epub_protocol<R: tauri::Runtime>(
    ctx: UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let path = request.uri().path().to_string();
    let engine = Arc::clone(&ctx.app_handle().state::<AppState>().engine);
    tauri::async_runtime::spawn_blocking(move || {
        let resp = match engine.read_epub_asset_path(&path) {
            Some(Ok(asset)) => Response::builder()
                .status(200)
                .header("Content-Type", asset.mime)
                .header("Access-Control-Allow-Origin", "*")
                .header(
                    "Content-Security-Policy",
                    "default-src 'none'; script-src 'none';",
                )
                .header("Cache-Control", "private, max-age=300")
                .body(asset.bytes.to_vec())
                .unwrap_or_else(|_| Response::new(Vec::new())),
            Some(Err(_)) | None => empty_404(),
        };
        responder.respond(resp);
    });
}
