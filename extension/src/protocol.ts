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

export interface ScanStats {
  totalFiles: number;
  shownFiles: number;
  hiddenFiles: number;
  totalLines: number;
  scanDurationMs: number;
}

export interface ScanResult {
  rootPath: string;
  files: ScannedFile[];
  stats: ScanStats;
  warnings?: string[];
}

export interface FileMutationParams {
  rootPath: string;
  filePath: string;
  includeHidden: boolean;
}

export interface ScanParams {
  rootPath: string;
  includeHidden: boolean;
}

export interface PingResult {
  engine: string;
  version: string;
  status: string;
}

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
  isBackwardsEdge: boolean;
}

export interface GraphNode {
  file: ScannedFile;
  symbols: SymbolInfo[];
  imports: string[];
  previewLines: string[];
  outgoingCount: number;
  incomingCount: number;
  inCycle: boolean;
  backwardsCount: number;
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
  warnings?: string[];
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

export interface TraceParams {
  rootPath: string;
  fromPath: string;
  includeHidden: boolean;
}

export interface TraceResult {
  originPath: string;
  steps: TraceStep[];
  matchedRoute: HttpEndpoint | null;
  truncated: boolean;
  totalReachable: number;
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
  truncated: boolean;
  totalReachable: number;
}

export interface ExplodeParams {
  rootPath: string;
  filePath: string;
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

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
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
