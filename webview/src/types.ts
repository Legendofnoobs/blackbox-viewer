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

export interface GraphResult {
  rootPath: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  routes: HttpEndpoint[];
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

export interface WorkspaceMetadata {
  savedFlows: SavedFlow[];
  notes: Record<string, string>;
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

export type HostMessage =
  | { type: 'engine:status'; payload: PingResult }
  | { type: 'repo:graphResult'; payload: GraphResult }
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
