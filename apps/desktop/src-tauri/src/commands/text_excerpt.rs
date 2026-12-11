//! Desktop-owned save contract and adapter. Document parsing remains in the engine extension.
use omniview_core::{AppError, ResourceUri};
use omniview_engine::OmniViewEngine;
use omniview_vfs::uri_from_local_path;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Debug, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct TextSaveExcerptArgs {
    pub doc_id: u64,
    // Keep the existing shell boundary: the extension validates source/options.
    pub source: Value,
    pub bookmark_lines: Vec<u64>,
    pub sanitize: bool,
    pub max_lines: usize,
    pub default_name: String,
    #[serde(default)]
    #[cfg_attr(feature = "ipc-contract", ts(optional = nullable))]
    pub options: Option<Value>,
}

impl TextSaveExcerptArgs {
    #[cfg(feature = "ipc-contract")]
    pub const COMMAND: &'static str = "text_save_excerpt_file";
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
pub(crate) struct TextSaveExcerptResponse {
    saved: bool,
    line_count: usize,
    redacted_count: usize,
    truncated: bool,
}

pub(crate) struct PreparedExcerpt {
    source_uri: ResourceUri,
    default_name: String,
    is_markdown: bool,
    content: String,
    response: TextSaveExcerptResponse,
}

/// Runs on an engine worker before the native save dialog, as in the original command.
pub(crate) fn prepare_excerpt(
    engine: &OmniViewEngine,
    args: TextSaveExcerptArgs,
) -> Result<PreparedExcerpt, AppError> {
    let is_markdown = args
        .options
        .as_ref()
        .and_then(|o| o.get("format"))
        .and_then(|f| f.as_str())
        == Some("markdown");
    let source_uri = engine.doc_uri(args.doc_id)?;
    let mut payload = serde_json::json!({
        "source": args.source,
        "bookmark_lines": args.bookmark_lines,
        "sanitize": args.sanitize,
        "max_lines": args.max_lines,
    });
    if let Some(opts) = args.options {
        payload["options"] = opts;
    }
    let excerpt = engine.doc_invoke(args.doc_id, "text.build_excerpt", payload, 0)?;
    let default_name = if args.default_name.trim().is_empty() {
        if is_markdown {
            "excerpt-report.md".to_string()
        } else {
            "excerpt.log".to_string()
        }
    } else {
        args.default_name
    };
    Ok(PreparedExcerpt {
        source_uri,
        default_name,
        is_markdown,
        content: excerpt["content"].as_str().unwrap_or("").to_string(),
        response: TextSaveExcerptResponse {
            saved: true,
            line_count: excerpt["line_count"].as_u64().unwrap_or(0) as usize,
            redacted_count: excerpt["redacted_count"].as_u64().unwrap_or(0) as usize,
            truncated: excerpt["truncated"].as_bool().unwrap_or(false),
        },
    })
}

impl PreparedExcerpt {
    /// Only the native picker is replaceable; tests execute the same URI check and file write.
    pub(crate) fn save_with(
        self,
        pick: impl FnOnce(&str, bool) -> Result<Option<PathBuf>, AppError>,
    ) -> Result<TextSaveExcerptResponse, AppError> {
        let Some(os_path) = pick(&self.default_name, self.is_markdown)? else {
            return Ok(TextSaveExcerptResponse {
                saved: false,
                line_count: 0,
                redacted_count: 0,
                truncated: false,
            });
        };
        let target_uri = uri_from_local_path(&os_path)?;
        if target_uri
            .as_str()
            .eq_ignore_ascii_case(self.source_uri.as_str())
        {
            return Err(AppError::internal("REFUSE_OVERWRITE_SOURCE".to_string()));
        }
        std::fs::write(&os_path, self.content.as_bytes())
            .map_err(|e| AppError::internal(format!("write excerpt file: {e}")))?;
        Ok(self.response)
    }
}
