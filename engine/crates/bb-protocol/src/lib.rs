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

/// Category of a detected framework or library in a repository.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FrameworkKind {
    Frontend,
    Backend,
    Fullstack,
    Mobile,
    Orm,
    Testing,
    BuildTool,
    Styling,
    Other,
}

/// Detected framework, runtime, or major library discovered from repository manifests or routes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DetectedFramework {
    /// Canonical lowercase identifier (e.g. `react`, `nextjs`, `fastapi`, `gin`, `spring-boot`).
    pub id: String,
    /// Human-readable display name (e.g. `React`, `Next.js`, `FastAPI`, `Gin`, `Spring Boot`).
    pub name: String,
    pub kind: FrameworkKind,
    /// Ecosystem label (e.g. `js/ts`, `python`, `rust`, `go`, `java`, `csharp`, `ruby`, `php`).
    pub ecosystem: String,
    /// Relative path to the manifest or route file where it was detected (e.g. `package.json`, `apps/web/package.json`).
    pub source: String,
    /// Optional detected version constraint (e.g. `^18.2.0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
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
    #[serde(default)]
    pub frameworks: Vec<DetectedFramework>,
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

impl RouteMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
            Self::Put => "PUT",
            Self::Patch => "PATCH",
            Self::Delete => "DELETE",
            Self::Any => "ANY",
        }
    }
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

// ---------------------------------------------------------------------------
// Database Visualizer Protocol Types (`db/*`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbPolicy {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub using: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbForeignKey {
    pub table: String,
    pub column: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_delete: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub col_type: String,
    pub nullable: bool,
    pub primary_key: bool,
    pub unique: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pii_category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foreign_key: Option<DbForeignKey>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbIndex {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub columns: Vec<String>,
    pub unique: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTable {
    pub name: String,
    pub source_path: String,
    pub line: u32,
    pub columns: Vec<DbColumn>,
    pub primary_key: Vec<String>,
    pub indexes: Vec<DbIndex>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema_namespace: Option<String>,
    #[serde(default)]
    pub is_join_table: bool,
    #[serde(default)]
    pub rls_enabled: bool,
    #[serde(default)]
    pub policies: Vec<DbPolicy>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbRelation {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub from_table: String,
    pub from_columns: Vec<String>,
    pub to_table: String,
    pub to_columns: Vec<String>,
    pub cardinality: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_delete: Option<String>,
    pub source_path: String,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbEnum {
    pub name: String,
    pub values: Vec<String>,
    pub source_path: String,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSourceFile {
    pub relative_path: String,
    pub kind: String,
    pub is_migration: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbHealthPenalty {
    pub kind: String,
    pub label: String,
    pub count: u32,
    pub penalty: u32,
    pub cap: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDiagnostic {
    pub id: String,
    pub kind: String,
    pub severity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    pub source_path: String,
    pub line: u32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix_sql: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbInstance {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dialect: Option<String>,
    pub table_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaResult {
    pub root_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dialect: Option<String>,
    pub sources: Vec<DbSourceFile>,
    pub tables: Vec<DbTable>,
    pub relations: Vec<DbRelation>,
    pub enums: Vec<DbEnum>,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[ts(type = "number")]
    pub scan_duration_ms: u64,
    pub health_score: u32,
    #[serde(default)]
    pub health_breakdown: Vec<DbHealthPenalty>,
    #[serde(default)]
    pub diagnostics: Vec<DbDiagnostic>,
    pub migration_count: u32,
    #[serde(default)]
    pub databases: Vec<DbInstance>,
    #[serde(default)]
    pub seed_order: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbMigrationStep {
    pub index: u32,
    pub relative_path: String,
    pub label: String,
    pub added_tables: Vec<String>,
    pub dropped_tables: Vec<String>,
    pub modified_tables: Vec<String>,
    pub rollback_sql: String,
    pub snapshot: DbSchemaResult,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbScanParams {
    pub root_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbCodeUsage {
    pub relative_path: String,
    pub lines: Vec<u32>,
    pub access_kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbCodeUsagesParams {
    pub root_path: String,
    pub table: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDependentTable {
    pub table: String,
    pub via_column: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_delete: Option<String>,
    pub depth: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbBlastRadiusParams {
    pub root_path: String,
    pub table: String,
    #[serde(default)]
    pub column: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbBlastRadiusResult {
    pub table: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    pub dependent_tables: Vec<DbDependentTable>,
    pub affected_files: Vec<DbCodeUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbDiffParams {
    pub root_path: String,
    #[serde(default)]
    pub base_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTableDiff {
    pub table: String,
    pub status: String,
    pub added_columns: Vec<String>,
    pub removed_columns: Vec<String>,
    pub modified_columns: Vec<String>,
    #[serde(default)]
    pub renamed_columns: Vec<String>,
    pub destructive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaDiffSummary {
    pub added: u32,
    pub removed: u32,
    pub modified: u32,
    pub destructive: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbSchemaDiffResult {
    pub base_ref: String,
    pub tables: Vec<DbTableDiff>,
    pub summary: DbSchemaDiffSummary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbTimelineStepParams {
    pub root_path: String,
    pub index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbExportParams {
    pub root_path: String,
    pub format: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DbExportResult {
    pub format: String,
    pub content: String,
}

// ---------------------------------------------------------------------------
// API View & Engine Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ApiProtocol {
    Rest,
    Graphql,
    Trpc,
    Grpc,
    ServerAction,
    Websocket,
    Sse,
    Webhook,
    AsyncQueue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ApiAuthLevel {
    Public,
    Authenticated,
    RoleRestricted,
    ApiKey,
    WebhookSigned,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiAuthInfo {
    pub level: ApiAuthLevel,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub middlewares: Vec<String>,
    #[serde(default)]
    pub validated: bool,
    #[serde(default)]
    pub rate_limited: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiSourceRef {
    pub file_path: String,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiSchemaField {
    pub name: String,
    pub field_type: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub nullable: bool,
    #[serde(default)]
    pub nested: Vec<ApiSchemaField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<ApiSourceRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiSchemaShape {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub source: String,
    #[serde(default)]
    pub fields: Vec<ApiSchemaField>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiResponseShape {
    pub status: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<ApiSchemaShape>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiStatusEmit {
    pub status: u16,
    pub file_path: String,
    pub line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiContract {
    #[serde(default)]
    pub path_params: Vec<ApiSchemaField>,
    #[serde(default)]
    pub query_params: Vec<ApiSchemaField>,
    #[serde(default)]
    pub headers: Vec<ApiSchemaField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_body: Option<ApiSchemaShape>,
    #[serde(default)]
    pub responses: Vec<ApiResponseShape>,
    #[serde(default)]
    pub status_codes: Vec<ApiStatusEmit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_api_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiCallerRef {
    pub file_path: String,
    pub line: u32,
    pub method: RouteMethod,
    #[serde(default)]
    pub handles_errors: bool,
    #[serde(default)]
    pub accessed_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiTableAccess {
    pub table: String,
    pub operation: String,
    #[serde(default)]
    pub has_pii: bool,
    #[serde(default)]
    pub pii_columns: Vec<String>,
    pub file_path: String,
    pub line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiHop {
    pub from: String,
    pub to: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiEndpoint {
    pub id: String,
    pub method: RouteMethod,
    pub raw_path: String,
    pub normalized_path: String,
    pub file_path: String,
    pub line: u32,
    pub handler_name: String,
    pub framework: String,
    pub protocol: ApiProtocol,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default)]
    pub deprecated: bool,
    pub service_scope: String,
    pub auth: ApiAuthInfo,
    pub contract: ApiContract,
    #[serde(default)]
    pub callers: Vec<ApiCallerRef>,
    #[serde(default)]
    pub touched_tables: Vec<ApiTableAccess>,
    #[serde(default)]
    pub outbound_deps: Vec<String>,
    #[serde(default)]
    pub hop_chain: Vec<ApiHop>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UnmatchedClientCall {
    pub method: RouteMethod,
    pub raw_path: String,
    pub normalized_path: String,
    pub file_path: String,
    pub line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OutboundApiDep {
    pub id: String,
    pub provider: String,
    pub base_url: String,
    pub method: RouteMethod,
    pub path: String,
    pub file_path: String,
    pub line: u32,
    #[serde(default)]
    pub has_timeout: bool,
    #[serde(default)]
    pub has_retry: bool,
    #[serde(default)]
    pub has_error_handling: bool,
    #[serde(default)]
    pub called_by_endpoints: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiAsyncFlow {
    pub id: String,
    pub key: String,
    pub kind: String,
    pub producer_file: String,
    pub producer_line: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consumer_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consumer_line: Option<u32>,
    #[serde(default)]
    pub touched_tables: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiVersionSummary {
    pub version: String,
    pub endpoint_count: u32,
    pub deprecated_count: u32,
    pub caller_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiHealthPenalty {
    pub kind: String,
    pub label: String,
    pub count: u32,
    pub penalty: u32,
    pub cap: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiDiagnostic {
    pub id: String,
    pub kind: String,
    pub severity: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint_id: Option<String>,
    pub file_path: String,
    pub line: u32,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub related_table: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiCatalogResult {
    pub root_path: String,
    pub endpoints: Vec<ApiEndpoint>,
    #[serde(default)]
    pub unmatched_calls: Vec<UnmatchedClientCall>,
    #[serde(default)]
    pub outbound_deps: Vec<OutboundApiDep>,
    #[serde(default)]
    pub async_flows: Vec<ApiAsyncFlow>,
    #[serde(default)]
    pub versions: Vec<ApiVersionSummary>,
    pub health_score: u32,
    #[serde(default)]
    pub health_breakdown: Vec<ApiHealthPenalty>,
    #[serde(default)]
    pub diagnostics: Vec<ApiDiagnostic>,
    #[serde(default)]
    pub open_api_files: Vec<String>,
    pub scan_duration_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiBlastRadiusResult {
    pub endpoint_id: String,
    #[serde(default)]
    pub upstream_callers: Vec<ApiCallerRef>,
    #[serde(default)]
    pub downstream_services: Vec<String>,
    #[serde(default)]
    pub touched_tables: Vec<ApiTableAccess>,
    #[serde(default)]
    pub affected_ui_components: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiEndpointDiff {
    pub endpoint_id: String,
    pub method: RouteMethod,
    pub path: String,
    pub status: String,
    pub breaking: bool,
    #[serde(default)]
    pub reasons: Vec<String>,
    #[serde(default)]
    pub impacted_callers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiDiffSummary {
    pub added: u32,
    pub removed: u32,
    pub modified: u32,
    pub breaking: u32,
    pub non_breaking: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiDiffResult {
    pub base_ref: String,
    #[serde(default)]
    pub changes: Vec<ApiEndpointDiff>,
    pub summary: ApiDiffSummary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiScanParams {
    pub root_path: String,
    #[serde(default)]
    pub include_hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiBlastRadiusParams {
    pub root_path: String,
    pub endpoint_id: String,
    #[serde(default)]
    pub include_hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiDiffParams {
    pub root_path: String,
    #[serde(default)]
    pub base_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiExportParams {
    pub root_path: String,
    pub format: String,
    #[serde(default)]
    pub endpoint_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ApiExportResult {
    pub format: String,
    pub content: String,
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
