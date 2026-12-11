use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fmt;

/// Machine-readable error codes mapped to i18n keys (`errors.{CODE}`) on the UI shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    FileNotFound,
    PermissionDenied,
    InvalidResourceUri,
    UnsupportedUriScheme,
    UnsupportedFormat,
    CorruptedDocument,
    EncodingDetectionFailed,
    PluginNotInstalled,
    PluginVerificationFailed,
    EntitlementRequired,
    InternalError,
}

/// Structured error envelope exposed across engine boundaries; never exposes raw panics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
pub struct AppError {
    pub code: ErrorCode,
    pub params: serde_json::Value,
    pub recoverable: bool,
}

impl AppError {
    pub fn new(code: ErrorCode, params: serde_json::Value, recoverable: bool) -> Self {
        Self {
            code,
            params,
            recoverable,
        }
    }

    pub fn file_not_found(uri: &str) -> Self {
        Self::new(ErrorCode::FileNotFound, json!({ "uri": uri }), true)
    }

    pub fn permission_denied(uri: &str) -> Self {
        Self::new(ErrorCode::PermissionDenied, json!({ "uri": uri }), true)
    }

    pub fn invalid_uri(uri: &str) -> Self {
        Self::new(ErrorCode::InvalidResourceUri, json!({ "uri": uri }), true)
    }

    pub fn unsupported_scheme(scheme: &str) -> Self {
        Self::new(
            ErrorCode::UnsupportedUriScheme,
            json!({ "scheme": scheme }),
            true,
        )
    }

    pub fn unsupported_format() -> Self {
        Self::new(ErrorCode::UnsupportedFormat, json!({}), true)
    }

    pub fn unsupported_action(viewer_kind: &str, action: &str) -> Self {
        Self::new(
            ErrorCode::UnsupportedFormat,
            json!({ "viewer_kind": viewer_kind, "action": action }),
            true,
        )
    }

    pub fn corrupted_document(detail: impl Into<String>) -> Self {
        Self::new(
            ErrorCode::CorruptedDocument,
            json!({ "detail": detail.into() }),
            true,
        )
    }

    pub fn plugin_not_installed(plugin_id: &str) -> Self {
        Self::new(
            ErrorCode::PluginNotInstalled,
            json!({ "plugin_id": plugin_id }),
            true,
        )
    }

    pub fn plugin_verification_failed(plugin_id: &str) -> Self {
        Self::new(
            ErrorCode::PluginVerificationFailed,
            json!({ "plugin_id": plugin_id }),
            true,
        )
    }

    pub fn plugin_crashed(plugin_id: &str, detail: impl Into<String>) -> Self {
        Self::new(
            ErrorCode::InternalError,
            json!({
                "plugin_id": plugin_id,
                "reason": "plugin_worker_crashed",
                "detail": detail.into(),
            }),
            true,
        )
    }

    pub fn entitlement_required() -> Self {
        Self::new(ErrorCode::EntitlementRequired, json!({}), true)
    }

    pub fn internal(detail: impl Into<String>) -> Self {
        Self::new(
            ErrorCode::InternalError,
            json!({ "detail": detail.into() }),
            false,
        )
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?} ({})", self.code, self.params)
    }
}

impl std::error::Error for AppError {}
