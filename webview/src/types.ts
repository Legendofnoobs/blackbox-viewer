export type FileVisibility = 'shown' | 'hiddenByDefault';

export type FileCategory =
  | 'uiComponent'
  | 'pageOrEntry'
  | 'apiClient'
  | 'routeOrRouter'
  | 'controllerOrHandler'
  | 'serviceOrDomain'
  | 'dataOrSchema'
  | 'utility'
  | 'source'
  | 'config'
  | 'test'
  | 'generated'
  | 'asset'
  | 'docs';

export type Language =
  | 'typeScript'
  | 'tsx'
  | 'javaScript'
  | 'jsx'
  | 'python'
  | 'rust'
  | 'go'
  | 'java'
  | 'cSharp'
  | 'json'
  | 'yaml'
  | 'toml'
  | 'markdown'
  | 'css'
  | 'html'
  | 'sql'
  | 'other';

export type SymbolKind =
  | 'function'
  | 'method'
  | 'class'
  | 'struct'
  | 'interface'
  | 'enum'
  | 'component'
  | 'const';

export interface SymbolInfo {
  name: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  exported: boolean;
}

export type EdgeKind = 'import' | 'routeCall' | 'cochange' | 'asyncEvent' | 'dbAccess';

export interface GraphEdge {
  source: string;
  target: string;
  kind: EdgeKind;
  label: string;
  line: number;
  targetLine?: number | null;
  isTypeOnly?: boolean;
  isCycleEdge: boolean;
  isBackwardsEdge?: boolean;
  isRuleViolation?: boolean;
  ruleViolation?: string | null;
}

export interface ScannedFile {
  relativePath: string;
  name: string;
  directory: string;
  sizeBytes: number;
  lineCount: number;
  language: Language;
  category: FileCategory;
  visibility: FileVisibility;
}

export interface GraphNode {
  file: ScannedFile;
  symbols: SymbolInfo[];
  imports: string[];
  previewLines: string[];
  outgoingCount: number;
  incomingCount: number;
  inCycle: boolean;
  backwardsCount?: number;
  ruleViolationCount?: number;
  cochangeCount?: number;
  hotspotScore?: number;
  isHub: boolean;
  isUnreferenced: boolean;
  churnCount: number;
  gitStatus: string | null;
  summary: string | null;
}

export interface GraphStats {
  totalNodes: number;
  hiddenFiles: number;
  totalEdges: number;
  totalSymbols: number;
  ruleViolations?: number;
  cochangePairs?: number;
  healthScore?: number;
  scanDurationMs: number;
  parseDurationMs: number;
}

export type FrameworkKind =
  | 'frontend'
  | 'backend'
  | 'fullstack'
  | 'mobile'
  | 'orm'
  | 'testing'
  | 'buildTool'
  | 'styling'
  | 'other';

export interface DetectedFramework {
  id: string;
  name: string;
  kind: FrameworkKind;
  ecosystem: string;
  source: string;
  version?: string | null;
}

export interface GraphResult {
  rootPath: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  routes: HttpEndpoint[];
  frameworks?: DetectedFramework[];
  stats: GraphStats;
}

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ANY';

export interface HttpEndpoint {
  method: RouteMethod;
  rawPath: string;
  normalizedPath: string;
  filePath: string;
  line: number;
  handlerName: string;
  framework: string;
}

export interface TraceStep {
  filePath: string;
  role: FileCategory;
  detail: string;
  line: number;
  edgeKind: EdgeKind | null;
}

export interface TraceResult {
  originPath: string;
  steps: TraceStep[];
  matchedRoute: HttpEndpoint | null;
  truncated?: boolean;
  totalReachable?: number;
}

export interface BlastRadiusSummary {
  totalFiles: number;
  uiComponents: number;
  apiClients: number;
  routes: number;
}

export interface BlastRadiusResult {
  targetPath: string;
  steps: TraceStep[];
  summary: BlastRadiusSummary;
  truncated?: boolean;
  totalReachable?: number;
}

export interface PingResult {
  engine: string;
  version: string;
  status: string;
}

export interface FileContentPayload {
  relativePath: string;
  content: string;
  version: number;
  languageId: string;
}

export interface ChangedLine {
  line: number;
  kind: 'added' | 'modified' | 'deleted';
}

export interface DiffRow {
  kind: 'context' | 'del' | 'add';
  text: string;
  oldLine?: number;
  newLine?: number;
  span?: [number, number];
}

export interface LiveEditPayload {
  relativePath: string;
  addedLines: number;
  removedLines: number;
  changedLines: ChangedLine[];
  diffRows?: DiffRow[];
  source: 'editor' | 'disk';
  content: string;
  timestamp: number;
}

export interface DiagnosticLine {
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface FileDiagnosticsPayload {
  relativePath: string;
  errorCount: number;
  warningCount: number;
  lines: DiagnosticLine[];
}

export interface SymbolEdge {
  fromSymbol: string;
  toSymbol: string;
  line: number;
  fromLine?: number;
  toLine?: number;
}

export interface ExplodeResult {
  filePath: string;
  symbols: SymbolInfo[];
  edges: SymbolEdge[];
}

export interface SavedFlow {
  name: string;
  fromPath: string;
  mode: 'forward' | 'blast';
}

export interface SavedApiView {
  name: string;
  endpointIds: string[];
  positions?: Record<string, { x: number; y: number }>;
}

export interface WorkspaceMetadata {
  savedFlows: SavedFlow[];
  notes: Record<string, string>;
  dbNotes?: Record<string, string>;
  dbViews?: SavedDbView[];
  apiNotes?: Record<string, string>;
  apiViews?: SavedApiView[];
}

export interface RuntimeRequestEvent {
  method: string;
  path: string;
  normalizedPath: string;
  status: number;
  durationMs: number;
  timestamp: number;
}

export interface RuntimeStatusPayload {
  running: boolean;
  port: number;
}

export interface LspSymbolLink {
  targetPath: string;
  targetLine: number;
  kind: 'definition' | 'reference';
}

export interface LspLinksResult {
  sourcePath: string;
  sourceLine: number;
  symbolName: string;
  links: LspSymbolLink[];
}

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  author: string;
  relativeDate: string;
  subject: string;
}

export interface GitDiffResult {
  label: string;
  diffText: string;
  files: string[];
  truncated?: boolean;
  totalLines?: number;
}

export interface DbPolicy {
  name: string;
  command?: string;
  using?: string;
}

export interface DbHealthPenalty {
  kind: string;
  label: string;
  count: number;
  penalty: number;
  cap: number;
}

export interface DbDiagnostic {
  id: string;
  kind: string;
  severity: 'error' | 'warning' | 'info';
  table?: string;
  column?: string;
  sourcePath: string;
  line: number;
  message: string;
  fixSql?: string;
}

export interface DbColumn {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  defaultValue?: string;
  piiCategory?: string;
  foreignKey?: {
    table: string;
    column: string;
    onDelete?: string;
  };
}

export interface DbIndex {
  name?: string;
  columns: string[];
  unique: boolean;
}

export interface DbTable {
  name: string;
  sourcePath: string;
  line: number;
  columns: DbColumn[];
  primaryKey: string[];
  indexes: DbIndex[];
  comment?: string;
  schemaNamespace?: string;
  isJoinTable?: boolean;
  rlsEnabled?: boolean;
  policies?: DbPolicy[];
}

export interface DbRelation {
  id: string;
  name?: string;
  fromTable: string;
  fromColumns: string[];
  toTable: string;
  toColumns: string[];
  cardinality: '1:1' | '1:N' | 'N:1';
  onDelete?: string;
  sourcePath: string;
  line: number;
}

export interface DbEnum {
  name: string;
  values: string[];
  sourcePath: string;
  line: number;
}

export type DbSourceKind =
  | 'prisma'
  | 'sql'
  | 'drizzle'
  | 'typeorm'
  | 'mongoose'
  | 'sequelize'
  | 'sqlalchemy'
  | 'django'
  | 'activerecord'
  | 'diesel'
  | 'gorm';

export interface DbSourceFile {
  relativePath: string;
  kind: DbSourceKind;
  isMigration: boolean;
}

export interface DbMigrationStep {
  index: number;
  relativePath: string;
  label: string;
  addedTables: string[];
  droppedTables: string[];
  modifiedTables: string[];
  rollbackSql: string;
  snapshot: DbSchemaResult;
}

export interface DbTableDiff {
  table: string;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  addedColumns: string[];
  removedColumns: string[];
  modifiedColumns: string[];
  destructive: boolean;
}

export interface DbSchemaDiffResult {
  baseRef: string;
  tables: DbTableDiff[];
  summary: { added: number; removed: number; modified: number; destructive: number };
}

export interface TableCodeUsage {
  relativePath: string;
  lines: number[];
  accessKind: 'read' | 'write' | 'both' | 'schema';
}

export interface DbBlastRadiusResult {
  table: string;
  column?: string;
  dependentTables: Array<{ table: string; viaColumn: string; onDelete?: string; depth: number }>;
  affectedFiles: TableCodeUsage[];
}

export interface SavedDbView {
  name: string;
  tables: string[];
  positions?: Record<string, { x: number; y: number }>;
}

export interface DbQueryEvent {
  table: string;
  operation: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'OTHER';
  durationMs: number;
  statement?: string;
  traceId?: string;
  route?: string;
  timestamp: number;
}

export interface DbNPlusOneAlert {
  table: string;
  count: number;
  totalMs: number;
  traceId?: string;
  route?: string;
  timestamp: number;
}

export interface LiveTableInfo {
  name: string;
  rowCount: number;
  sizeBytes?: number;
  columns: Array<{ name: string; type: string; nullable: boolean }>;
}

export interface LiveDriftEntry {
  table: string;
  status: 'missing-in-db' | 'extra-in-db' | 'drifted';
  missingColumns: string[];
  extraColumns: string[];
  typeMismatches: Array<{ column: string; schemaType: string; liveType: string }>;
}

export interface LiveDbIntrospectionResult {
  dialect: 'postgresql' | 'sqlite' | 'mysql';
  tables: LiveTableInfo[];
  drift: LiveDriftEntry[];
  error?: string;
}

export interface LivePreviewResult {
  table: string;
  columns: string[];
  rows: Record<string, unknown>[];
  error?: string;
}

export interface DbSchemaResult {
  rootPath: string;
  dialect: string | null;
  sources: DbSourceFile[];
  tables: DbTable[];
  relations: DbRelation[];
  enums: DbEnum[];
  warnings: string[];
  scanDurationMs: number;
  healthScore?: number;
  healthBreakdown?: DbHealthPenalty[];
  diagnostics?: DbDiagnostic[];
  migrationCount?: number;
}

export type ApiProtocol =
  | 'rest'
  | 'graphql'
  | 'trpc'
  | 'grpc'
  | 'serverAction'
  | 'websocket'
  | 'sse'
  | 'webhook'
  | 'asyncQueue';

export type ApiAuthLevel =
  | 'public'
  | 'authenticated'
  | 'roleRestricted'
  | 'apiKey'
  | 'webhookSigned'
  | 'unknown';

export interface ApiAuthInfo {
  level: ApiAuthLevel;
  roles: string[];
  middlewares: string[];
  validated: boolean;
  rateLimited: boolean;
}

export interface ApiSchemaField {
  name: string;
  fieldType: string;
  required: boolean;
  nullable: boolean;
  nested: ApiSchemaField[];
  sourceRef?: { filePath: string; line: number };
}

export interface ApiSchemaShape {
  name?: string;
  source: string;
  fields: ApiSchemaField[];
}

export interface ApiResponseShape {
  status: number;
  schema?: ApiSchemaShape;
}

export interface ApiStatusEmit {
  status: number;
  filePath: string;
  line: number;
  detail?: string;
}

export interface ApiContract {
  pathParams: ApiSchemaField[];
  queryParams: ApiSchemaField[];
  headers: ApiSchemaField[];
  requestBody?: ApiSchemaShape;
  responses: ApiResponseShape[];
  statusCodes: ApiStatusEmit[];
  openApiRef?: string;
}

export interface ApiCallerRef {
  filePath: string;
  line: number;
  method: RouteMethod;
  handlesErrors: boolean;
  accessedFields: string[];
}

export interface ApiTableAccess {
  table: string;
  operation: string;
  hasPii: boolean;
  piiColumns: string[];
  filePath: string;
  line: number;
}

export interface ApiHop {
  from: string;
  to: string;
  kind: string;
  sourcePath?: string;
  line?: number;
}

export interface ApiEndpoint {
  id: string;
  method: RouteMethod;
  rawPath: string;
  normalizedPath: string;
  filePath: string;
  line: number;
  handlerName: string;
  framework: string;
  protocol: ApiProtocol;
  version?: string;
  deprecated: boolean;
  serviceScope: string;
  auth: ApiAuthInfo;
  contract: ApiContract;
  callers: ApiCallerRef[];
  touchedTables: ApiTableAccess[];
  outboundDeps: string[];
  hopChain: ApiHop[];
}

export interface UnmatchedClientCall {
  method: RouteMethod;
  rawPath: string;
  normalizedPath: string;
  filePath: string;
  line: number;
  reason?: string;
  suggestion?: string;
}

export interface OutboundApiDep {
  id: string;
  provider: string;
  baseUrl: string;
  method: RouteMethod;
  path: string;
  filePath: string;
  line: number;
  hasTimeout: boolean;
  hasRetry: boolean;
  hasErrorHandling: boolean;
  calledByEndpoints: string[];
}

export interface ApiAsyncFlow {
  id: string;
  key: string;
  kind: string;
  producerFile: string;
  producerLine: number;
  consumerFile?: string;
  consumerLine?: number;
  touchedTables: string[];
}

export interface ApiVersionSummary {
  version: string;
  endpointCount: number;
  deprecatedCount: number;
  callerCount: number;
}

export interface ApiHealthPenalty {
  kind: string;
  label: string;
  count: number;
  penalty: number;
  cap: number;
}

export interface ApiDiagnostic {
  id: string;
  kind: string;
  severity: 'error' | 'warning' | 'info';
  endpointId?: string;
  filePath: string;
  line: number;
  message: string;
  suggestion?: string;
  relatedTable?: string;
}

export interface ApiCatalogResult {
  rootPath: string;
  endpoints: ApiEndpoint[];
  unmatchedCalls: UnmatchedClientCall[];
  outboundDeps: OutboundApiDep[];
  asyncFlows: ApiAsyncFlow[];
  versions: ApiVersionSummary[];
  healthScore: number;
  healthBreakdown: ApiHealthPenalty[];
  diagnostics: ApiDiagnostic[];
  openApiFiles: string[];
  scanDurationMs: number;
}

export interface ApiBlastRadiusResult {
  endpointId: string;
  upstreamCallers: ApiCallerRef[];
  downstreamServices: string[];
  touchedTables: ApiTableAccess[];
  affectedUiComponents: string[];
}

export interface ApiRunResponsePayload {
  endpointId: string;
  ok: boolean;
  status: number;
  statusText: string;
  durationMs: number;
  headers: Record<string, string>;
  body: string;
  error?: string;
}

export interface ApiSnapshotDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

export interface ApiSnapshotDiffResult {
  endpointId: string;
  hasSnapshot: boolean;
  statusChanged: boolean;
  beforeStatus?: number;
  afterStatus?: number;
  latencyDeltaMs?: number;
  entries: ApiSnapshotDiffEntry[];
}

export type HostMessage =
  | { type: 'engine:status'; payload: PingResult }
  | { type: 'repo:graphResult'; payload: GraphResult }
  | { type: 'db:schemaResult'; payload: DbSchemaResult }
  | { type: 'api:catalogResult'; payload: ApiCatalogResult }
  | { type: 'api:blastRadiusResult'; payload: ApiBlastRadiusResult }
  | { type: 'api:runResponse'; payload: ApiRunResponsePayload }
  | { type: 'api:snapshotSaved'; payload: { endpointId: string } }
  | { type: 'api:snapshotDiffResult'; payload: ApiSnapshotDiffResult }
  | { type: 'db:timelineResult'; payload: DbMigrationStep[] }
  | { type: 'db:diffResult'; payload: DbSchemaDiffResult }
  | { type: 'db:codeUsagesResult'; payload: { table: string; usages: TableCodeUsage[] } }
  | { type: 'db:blastRadiusResult'; payload: DbBlastRadiusResult }
  | { type: 'db:queryEvent'; payload: DbQueryEvent }
  | { type: 'db:nPlusOneAlert'; payload: DbNPlusOneAlert }
  | { type: 'db:focusTable'; payload: { table: string } }
  | { type: 'db:liveResult'; payload: LiveDbIntrospectionResult | null }
  | { type: 'db:livePreviewResult'; payload: LivePreviewResult }
  | { type: 'file:content'; payload: FileContentPayload }
  | { type: 'live:edit'; payload: LiveEditPayload }
  | { type: 'live:diffs'; payload: { relativePath: string; changedLines: ChangedLine[]; diffRows?: DiffRow[] }[] }
  | { type: 'diagnostics:update'; payload: FileDiagnosticsPayload[] }
  | { type: 'trace:result'; payload: TraceResult }
  | { type: 'blast:result'; payload: BlastRadiusResult }
  | { type: 'symbol:exploded'; payload: ExplodeResult }
  | { type: 'workspace:metadata'; payload: WorkspaceMetadata }
  | { type: 'runtime:status'; payload: RuntimeStatusPayload }
  | { type: 'runtime:request'; payload: RuntimeRequestEvent }
  | {
      type: 'agent:activity';
      payload: { filePath: string; action: 'read' | 'edit' | 'retry'; isRuleFile: boolean; spanName?: string; timestamp: number };
    }
  | { type: 'pr:overlayResult'; payload: { baseRef: string; files: string[] } }
  | { type: 'mcp:status'; payload: RuntimeStatusPayload & { token?: string } }
  | { type: 'mcp:activity'; payload: { tool: string; detail: string; timestamp: number } }
  | { type: 'canvas:focusFile'; payload: { relativePath: string } }
  | { type: 'git:commitsResult'; payload: { relativePath: string | null; commits: GitCommitSummary[] } }
  | { type: 'git:diffResult'; payload: GitDiffResult }
  | { type: 'workspace:roots'; payload: { roots: { name: string; path: string }[]; activeRoot: string } }
  | { type: 'config:sync'; payload: { includeHidden: boolean } }
  | { type: 'file:saved'; payload: { relativePath: string } }
  | { type: 'graph:stale'; payload: { reason: 'create' | 'delete' | 'edit'; relativePath: string } }
  | { type: 'editor:active'; payload: { relativePath: string } }
  | { type: 'lsp:linksResult'; payload: LspLinksResult }
  | { type: 'canvas:restoreCamera' }
  | { type: 'canvas:visibility'; payload: { visible: boolean } }
  | { type: 'engine:error'; payload: { message: string } };
