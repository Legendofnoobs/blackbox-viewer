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

export type EdgeKind = 'import' | 'call' | 'routeCall';

export interface GraphEdge {
  source: string;
  target: string;
  kind: EdgeKind;
  label: string;
  line: number;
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
  outgoingCount: number;
  incomingCount: number;
}

export interface GraphStats {
  totalNodes: number;
  hiddenFiles: number;
  totalEdges: number;
  totalSymbols: number;
  scanDurationMs: number;
  parseDurationMs: number;
}

export interface GraphResult {
  rootPath: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStats;
}

export interface PingResult {
  engine: string;
  version: string;
  status: string;
}

export type HostMessage =
  | { type: 'engine:status'; payload: PingResult }
  | { type: 'repo:graphResult'; payload: GraphResult }
  | { type: 'engine:error'; payload: { message: string } };
