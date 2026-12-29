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
}

export interface PingResult {
  engine: string;
  version: string;
  status: string;
}

export type HostMessage =
  | { type: 'engine:status'; payload: PingResult }
  | { type: 'repo:scanResult'; payload: ScanResult }
  | { type: 'engine:error'; payload: { message: string } };
