import * as vscode from 'vscode';
import { isNoisePath, toRelativePosix } from './pathUtils';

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
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    this.rootPath = rootPath;
    if (!rootPath) {
      this.postToWebview({ type: 'diagnostics:update', payload: [] });
    }
  }

  public pushSnapshot(): void {
    if (!this.rootPath) {
      this.postToWebview({ type: 'diagnostics:update', payload: [] });
      return;
    }

    const entries: FileDiagnosticsPayload[] = [];
    for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
      if (uri.scheme !== 'file' || diagnostics.length === 0) {
        continue;
      }
      const rel = toRelativePosix(this.rootPath, uri.fsPath);
      if (!rel || isNoisePath(rel)) {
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

  public dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
