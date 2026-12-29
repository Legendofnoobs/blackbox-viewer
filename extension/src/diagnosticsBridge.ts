import * as path from 'node:path';
import * as vscode from 'vscode';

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

export class DiagnosticsBridge implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private rootPath: string,
    private readonly postToWebview: (message: unknown) => void
  ) {
    const sub = vscode.languages.onDidChangeDiagnostics(() => {
      this.schedulePush();
    });
    this.disposables.push(sub);
  }

  public setRootPath(rootPath: string): void {
    this.rootPath = rootPath;
  }

  public pushSnapshot(): void {
    if (!this.rootPath) {
      return;
    }

    const entries: FileDiagnosticsPayload[] = [];
    for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
      if (uri.scheme !== 'file' || diagnostics.length === 0) {
        continue;
      }
      const rel = this.toRelativePosix(uri.fsPath);
      if (!rel || this.isNoisePath(rel)) {
        continue;
      }

      let errorCount = 0;
      let warningCount = 0;
      const lines: DiagnosticLine[] = [];

      for (const diag of diagnostics) {
        if (diag.severity === vscode.DiagnosticSeverity.Error) {
          errorCount++;
          lines.push({
            line: diag.range.start.line + 1,
            severity: 'error',
            message: diag.message,
          });
        } else if (diag.severity === vscode.DiagnosticSeverity.Warning) {
          warningCount++;
          lines.push({
            line: diag.range.start.line + 1,
            severity: 'warning',
            message: diag.message,
          });
        }
      }

      if (errorCount > 0 || warningCount > 0) {
        entries.push({
          relativePath: rel,
          errorCount,
          warningCount,
          lines,
        });
      }
    }

    this.postToWebview({ type: 'diagnostics:update', payload: entries });
  }

  private schedulePush(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      this.pushSnapshot();
    }, 120);
  }

  private toRelativePosix(fsPath: string): string | null {
    if (!this.rootPath) {
      return null;
    }
    const rel = path.relative(this.rootPath, fsPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    return rel.split(path.sep).join('/');
  }

  private isNoisePath(rel: string): boolean {
    const lower = rel.toLowerCase();
    return (
      lower.startsWith('.git/') ||
      lower.includes('/node_modules/') ||
      lower.startsWith('node_modules/') ||
      lower.startsWith('target/') ||
      lower.includes('/target/') ||
      lower.startsWith('dist/') ||
      lower.includes('/dist/')
    );
  }

  public dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
