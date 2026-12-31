import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { isNoisePath, resolveWithinRoot, toRelativePosix } from './pathUtils';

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

const TSC_LINE_RE = /^(.+?)\((\d+),\d+\):\s*(error|warning)\s+(TS\d+:\s*.+)$/;
const MAX_WARMUP_FILES = 120;

export class DiagnosticsBridge implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private tscTimer: ReturnType<typeof setTimeout> | undefined;
  private tscRunning = false;
  private tscPending = false;
  private tscDiagnostics = new Map<string, FileDiagnosticsPayload>();
  private warmedRoot = '';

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
    if (this.tscTimer) {
      clearTimeout(this.tscTimer);
      this.tscTimer = undefined;
    }
    this.rootPath = rootPath;
    this.tscDiagnostics.clear();
    this.warmedRoot = '';
    if (!rootPath) {
      this.postToWebview({ type: 'diagnostics:update', payload: [] });
    }
  }

  /**
   * Ensures diagnostics are computed for closed files too:
   * - If a local `tsc` + `tsconfig.json` exist, runs `tsc --noEmit --pretty false` in the background.
   * - Otherwise warms up closed code documents via `openTextDocument` (no editor tabs opened)
   *   so VS Code's built-in language servers populate diagnostics.
   */
  public warmUpWorkspace(relativePaths: string[]): void {
    if (!this.rootPath) {
      return;
    }
    const localTsc = this.findLocalTsc();
    const tsconfig = path.join(this.rootPath, 'tsconfig.json');
    if (localTsc && fs.existsSync(tsconfig)) {
      this.scheduleTscCheck(localTsc);
      return;
    }
    if (this.warmedRoot === this.rootPath) {
      return;
    }
    this.warmedRoot = this.rootPath;
    const codeExts = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
    const targets = relativePaths
      .filter((rel) => codeExts.has(path.extname(rel).toLowerCase()) && !isNoisePath(rel))
      .slice(0, MAX_WARMUP_FILES);
    void this.openDocumentsInBatches(targets);
  }

  public scheduleProjectCheck(): void {
    const localTsc = this.findLocalTsc();
    const tsconfig = this.rootPath ? path.join(this.rootPath, 'tsconfig.json') : '';
    if (localTsc && tsconfig && fs.existsSync(tsconfig)) {
      this.scheduleTscCheck(localTsc);
    }
  }

  private findLocalTsc(): string | null {
    if (!this.rootPath) {
      return null;
    }
    const binName = process.platform === 'win32' ? 'tsc.cmd' : 'tsc';
    let dir = this.rootPath;
    for (let depth = 0; depth < 3; depth++) {
      const candidate = path.join(dir, 'node_modules', '.bin', binName);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
    // Fallback to the extension's own node_modules/.bin/tsc when the workspace doesn't have one
    const extCandidate = path.resolve(__dirname, '..', 'node_modules', '.bin', binName);
    if (fs.existsSync(extCandidate)) {
      return extCandidate;
    }
    return null;
  }

  private scheduleTscCheck(tscBin: string): void {
    if (this.tscTimer) {
      clearTimeout(this.tscTimer);
    }
    this.tscTimer = setTimeout(() => {
      this.tscTimer = undefined;
      void this.runTscCheck(tscBin);
    }, 1000);
  }

  private async runTscCheck(tscBin: string): Promise<void> {
    if (!this.rootPath) {
      return;
    }
    if (this.tscRunning) {
      this.tscPending = true;
      return;
    }
    this.tscRunning = true;
    const root = this.rootPath;
    try {
      const hasVscodeTsDiags = vscode.languages
        .getDiagnostics()
        .some(([uri, diags]) => diags.length > 0 && /\.(ts|tsx|mts|cts)$/i.test(uri.fsPath));
      if (hasVscodeTsDiags) {
        return;
      }
      const tsconfig = path.join(root, 'tsconfig.json');
      const output = await new Promise<string>((resolve) => {
        execFile(
          tscBin,
          ['--noEmit', '--pretty', 'false', '-p', tsconfig],
          { cwd: root, maxBuffer: 4 * 1024 * 1024, timeout: 30_000 },
          (_err, stdout, stderr) => {
            resolve(`${stdout ?? ''}\n${stderr ?? ''}`);
          }
        );
      });
      if (root !== this.rootPath) {
        return;
      }
      const next = new Map<string, FileDiagnosticsPayload>();
      for (const rawLine of output.split('\n')) {
        const line = rawLine.trim();
        const m = line.match(TSC_LINE_RE);
        if (!m) {
          continue;
        }
        const absOrRel = m[1];
        const absPath = path.isAbsolute(absOrRel) ? absOrRel : path.resolve(root, absOrRel);
        const rel = toRelativePosix(root, absPath);
        if (!rel || isNoisePath(rel)) {
          continue;
        }
        const lineNo = Number(m[2]);
        const severity: 'error' | 'warning' = m[3] === 'warning' ? 'warning' : 'error';
        const message = m[4];
        let entry = next.get(rel);
        if (!entry) {
          entry = { relativePath: rel, errorCount: 0, warningCount: 0, lines: [] };
          next.set(rel, entry);
        }
        if (severity === 'error') {
          entry.errorCount++;
        } else {
          entry.warningCount++;
        }
        entry.lines.push({ line: lineNo, severity, message });
      }
      this.tscDiagnostics = next;
      this.pushSnapshot();
    } finally {
      this.tscRunning = false;
      if (this.tscPending) {
        this.tscPending = false;
        this.scheduleTscCheck(tscBin);
      }
    }
  }

  private async openDocumentsInBatches(relativePaths: string[]): Promise<void> {
    const root = this.rootPath;
    for (let i = 0; i < relativePaths.length; i += 8) {
      if (root !== this.rootPath) {
        return;
      }
      const batch = relativePaths.slice(i, i + 8);
      await Promise.all(
        batch.map(async (rel) => {
          const full = resolveWithinRoot(root, rel);
          if (!full) {
            return;
          }
          try {
            await vscode.workspace.openTextDocument(vscode.Uri.file(full));
          } catch {
            // Ignore unreadable or binary files
          }
        })
      );
    }
  }

  public pushSnapshot(): void {
    if (!this.rootPath) {
      this.postToWebview({ type: 'diagnostics:update', payload: [] });
      return;
    }

    // Prefer live VS Code diagnostics for any file that already has them; fill gaps from tsc
    const merged = new Map<string, FileDiagnosticsPayload>();
    for (const [rel, payload] of this.tscDiagnostics.entries()) {
      merged.set(rel, payload);
    }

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
        merged.set(rel, {
          relativePath: rel,
          errorCount,
          warningCount,
          lines,
        });
      }
    }

    this.postToWebview({ type: 'diagnostics:update', payload: Array.from(merged.values()) });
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
    if (this.tscTimer) {
      clearTimeout(this.tscTimer);
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
