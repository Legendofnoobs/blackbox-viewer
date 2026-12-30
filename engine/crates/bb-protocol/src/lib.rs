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
    #[ts(type = "number")]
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
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// Parameters for `repo/updateFile` and `repo/removeFile`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileMutationParams {
    pub root_path: String,
    pub file_path: String,
    #[serde(default)]
    pub include_hidden: bool,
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

/// Kind of AST symbol extracted from a source file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SymbolKind {
    Function,
    Method,
    Class,
    Struct,
    Interface,
    Enum,
    Component,
    Const,
}

/// Lightweight symbol metadata shown in Meso/Micro zoom tiers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SymbolInfo {
    pub name: String,
    pub kind: SymbolKind,
    pub start_line: u32,
    pub end_line: u32,
    pub exported: bool,
}

/// Kind of dependency relationship between two files/nodes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EdgeKind {
    Import,
    RouteCall,
    Cochange,
    AsyncEvent,
    DbAccess,
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// Directed edge between two file nodes in the code graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphEdge {
    /// Source node relative path.
    pub source: String,
    /// Target node relative path.
    pub target: String,
    pub kind: EdgeKind,
    pub label: String,
    pub line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_line: Option<u32>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_type_only: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_cycle_edge: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_backwards_edge: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_rule_violation: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_violation: Option<String>,
}

/// Enriched file node returned as part of `repo/graph`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphNode {
    pub file: ScannedFile,
    pub symbols: Vec<SymbolInfo>,
    pub imports: Vec<String>,
    pub preview_lines: Vec<String>,
    pub outgoing_count: u32,
    pub incoming_count: u32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub in_cycle: bool,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub backwards_count: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub rule_violation_count: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub cochange_count: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub hotspot_score: u32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_hub: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_unreferenced: bool,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub churn_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

/// Summary statistics for `repo/graph`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphStats {
    pub total_nodes: u32,
    pub hidden_files: u32,
    pub total_edges: u32,
    pub total_symbols: u32,
    #[serde(default)]
    pub rule_violations: u32,
    #[serde(default)]
    pub cochange_pairs: u32,
    #[serde(default)]
    pub health_score: u32,
    pub scan_duration_ms: u32,
    pub parse_duration_ms: u32,
}

/// Result payload for `repo/graph`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphResult {
    pub root_path: String,
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub routes: Vec<HttpEndpoint>,
    pub stats: GraphStats,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// HTTP verb normalized for cross-stack route matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "UPPERCASE")]
#[ts(export)]
pub enum RouteMethod {
    Get,
    Post,
    Put,
    Patch,
    Delete,
    Any,
}

/// A discovered backend HTTP route endpoint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HttpEndpoint {
    pub method: RouteMethod,
    pub raw_path: String,
    pub normalized_path: String,
    pub file_path: String,
    pub line: u32,
    pub handler_name: String,
    pub framework: String,
}

/// One step along an end-to-end request trace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TraceStep {
    pub file_path: String,
    pub role: FileCategory,
    pub detail: String,
    pub line: u32,
    pub edge_kind: Option<EdgeKind>,
}

/// Parameters for `trace/fromFile`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TraceParams {
    pub root_path: String,
    pub from_path: String,
    #[serde(default)]
    pub include_hidden: bool,
}

/// Result payload for `trace/fromFile`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TraceResult {
    pub origin_path: String,
    pub steps: Vec<TraceStep>,
    pub matched_route: Option<HttpEndpoint>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub total_reachable: u32,
}

/// Summary metrics for a reverse Blast Radius upstream impact query.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlastRadiusSummary {
    pub total_files: u32,
    pub ui_components: u32,
    pub api_clients: u32,
    pub routes: u32,
}

/// Result payload for `trace/blastRadius`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlastRadiusResult {
    pub target_path: String,
    pub steps: Vec<TraceStep>,
    pub summary: BlastRadiusSummary,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub total_reachable: u32,
}

/// Parameters for `symbol/explode`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExplodeParams {
    pub root_path: String,
    pub file_path: String,
}

/// Intra-file call edge between two symbols inside an exploded file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SymbolEdge {
    pub from_symbol: String,
    pub to_symbol: String,
    pub line: u32,
    #[serde(default)]
    pub from_line: u32,
    #[serde(default)]
    pub to_line: u32,
}

/// Result payload for `symbol/explode`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExplodeResult {
    pub file_path: String,
    pub symbols: Vec<SymbolInfo>,
    pub edges: Vec<SymbolEdge>,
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
    #[serde(default)]
    pub id: Option<serde_json::Value>,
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
