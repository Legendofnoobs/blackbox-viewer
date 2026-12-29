use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// High-level visibility tier used by the canvas noise filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FileVisibility {
    /// Meaningful application logic — visible on the canvas by default.
    Shown,
    /// Configs, tests, assets, or generated files — hidden by default, toggleable.
    HiddenByDefault,
}

/// Logical category of a scanned file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FileCategory {
    UiComponent,
    PageOrEntry,
    ApiClient,
    RouteOrRouter,
    ControllerOrHandler,
    ServiceOrDomain,
    DataOrSchema,
    Utility,
    Source,
    Config,
    Test,
    Generated,
    Asset,
    Docs,
}

/// Detected programming language for a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Language {
    TypeScript,
    Tsx,
    JavaScript,
    Jsx,
    Python,
    Rust,
    Go,
    Java,
    CSharp,
    Json,
    Yaml,
    Toml,
    Markdown,
    Css,
    Html,
    Sql,
    Other,
}

/// A scanned file node returned to the extension and canvas.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScannedFile {
    /// Workspace-relative POSIX path (e.g. `src/components/Button.tsx`).
    pub relative_path: String,
    /// Base filename (e.g. `Button.tsx`).
    pub name: String,
    /// Parent directory relative path (e.g. `src/components`, or `` for root).
    pub directory: String,
    /// File size in bytes.
    pub size_bytes: u64,
    /// Estimated line count (0 for binary/uncounted).
    pub line_count: u32,
    pub language: Language,
    pub category: FileCategory,
    pub visibility: FileVisibility,
}

/// Summary counts returned alongside a repository scan.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScanStats {
    pub total_files: u32,
    pub shown_files: u32,
    pub hidden_files: u32,
    pub total_lines: u32,
    pub scan_duration_ms: u32,
}

/// Result payload for `repo/scan`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScanResult {
    pub root_path: String,
    pub files: Vec<ScannedFile>,
    pub stats: ScanStats,
}

/// Parameters for `repo/scan`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ScanParams {
    pub root_path: String,
    #[serde(default)]
    pub include_hidden: bool,
}

/// Result payload for `engine/ping`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PingResult {
    pub engine: String,
    pub version: String,
    pub status: String,
}

/// JSON-RPC 2.0 request envelope.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: serde_json::Value,
    pub method: String,
    #[serde(default)]
    pub params: serde_json::Value,
}

/// JSON-RPC 2.0 error object.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
}

/// JSON-RPC 2.0 response envelope.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    pub id: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    pub fn ok(id: serde_json::Value, result: serde_json::Value) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: serde_json::Value, code: i32, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
                data: None,
            }),
        }
    }
}
