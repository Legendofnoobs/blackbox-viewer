import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import * as vscode from 'vscode';

export interface ChangedLine {
  line: number;
  kind: 'added' | 'modified';
}

export interface LiveEditPayload {
  relativePath: string;
  addedLines: number;
  removedLines: number;
  changedLines: ChangedLine[];
  source: 'editor' | 'disk';
  content: string;
  timestamp: number;
}

export interface FileContentPayload {
  relativePath: string;
  content: string;
  version: number;
  languageId: string;
}

export class DocumentSyncManager implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly applyingFromCanvas = new Set<string>();
  private readonly lastSnapshots = new Map<string, string>();
  private watcher: vscode.FileSystemWatcher | undefined;

  constructor(
    private rootPath: string,
    private readonly postToWebview: (message: unknown) => void
  ) {
    this.setupListeners();
  }

  public setRootPath(rootPath: string): void {
    if (this.rootPath === rootPath) {
      return;
    }
    this.rootPath = rootPath;
    this.watcher?.dispose();
    this.setupFileWatcher();
  }

  private setupListeners(): void {
    const docChange = vscode.workspace.onDidChangeTextDocument((event) => {
      if (!this.rootPath || event.document.uri.scheme !== 'file') {
        return;
      }
      if (event.contentChanges.length === 0) {
        return;
      }

      const rel = this.toRelativePosix(event.document.uri.fsPath);
      if (!rel || this.isNoisePath(rel)) {
        return;
      }
      if (this.applyingFromCanvas.has(rel)) {
        return;
      }

      const nextContent = event.document.getText();
      const prevContent = this.lastSnapshots.get(rel) ?? nextContent;
      this.lastSnapshots.set(rel, nextContent);

      const { addedLines, removedLines, changedLines } = computeLineDiff(prevContent, nextContent);
      this.emitLiveEdit(rel, addedLines, removedLines, changedLines, 'editor', nextContent);
      if (hasImportChange(prevContent, nextContent, changedLines)) {
        this.postToWebview({
          type: 'graph:stale',
          payload: { reason: 'edit', relativePath: rel },
        });
      }
    });

    this.disposables.push(docChange);
    this.setupFileWatcher();
  }

  private setupFileWatcher(): void {
    if (!this.rootPath) {
      return;
    }
    const pattern = new vscode.RelativePattern(this.rootPath, '**/*');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);

    const onDiskChange = async (uri: vscode.Uri) => {
      const rel = this.toRelativePosix(uri.fsPath);
      if (!rel || this.isNoisePath(rel) || this.applyingFromCanvas.has(rel)) {
        return;
      }
      try {
        const stat = await fs.promises.stat(uri.fsPath);
        if (!stat.isFile() || stat.size > 512 * 1024) {
          return;
        }
        const nextContent = await fs.promises.readFile(uri.fsPath, 'utf8');
        let prevContent = this.lastSnapshots.get(rel);
        if (prevContent === nextContent) {
          return;
        }
        if (prevContent === undefined) {
          prevContent = await this.readGitHead(rel);
        }
        this.lastSnapshots.set(rel, nextContent);
        if (prevContent === undefined) {
          // No baseline available; avoid faking a full-file diff
          this.emitLiveEdit(rel, 0, 0, [], 'disk', nextContent);
          return;
        }
        const { addedLines, removedLines, changedLines } = computeLineDiff(prevContent, nextContent);
        this.emitLiveEdit(rel, addedLines, removedLines, changedLines, 'disk', nextContent);
      } catch {
        // Ignore transient or deleted files
      }
    };

    this.watcher.onDidChange(onDiskChange);
    this.watcher.onDidCreate((uri) => {
      onDiskChange(uri);
      const rel = this.toRelativePosix(uri.fsPath);
      if (rel && !this.isNoisePath(rel)) {
        this.postToWebview({
          type: 'graph:stale',
          payload: { reason: 'create', relativePath: rel },
        });
      }
    });
    this.watcher.onDidDelete((uri) => {
      const rel = this.toRelativePosix(uri.fsPath);
      if (!rel || this.isNoisePath(rel)) {
        return;
      }
      this.lastSnapshots.delete(rel);
      this.postToWebview({
        type: 'graph:stale',
        payload: { reason: 'delete', relativePath: rel },
      });
    });
  }

  private emitLiveEdit(
    relativePath: string,
    addedLines: number,
    removedLines: number,
    changedLines: ChangedLine[],
    source: 'editor' | 'disk',
    content: string
  ): void {
    const payload: LiveEditPayload = {
      relativePath,
      addedLines,
      removedLines,
      changedLines,
      source,
      content,
      timestamp: Date.now(),
    };
    this.postToWebview({ type: 'live:edit', payload });
  }

  public async readFile(relativePath: string): Promise<FileContentPayload> {
    const fullPath = path.join(this.rootPath, relativePath);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
    const content = doc.getText();
    this.lastSnapshots.set(relativePath, content);
    return {
      relativePath,
      content,
      version: doc.version,
      languageId: doc.languageId,
    };
  }

  public async applyCanvasEdit(relativePath: string, content: string): Promise<void> {
    const fullPath = path.join(this.rootPath, relativePath);
    const uri = vscode.Uri.file(fullPath);
    const doc = await vscode.workspace.openTextDocument(uri);
    const currentText = doc.getText();
    if (currentText === content) {
      return;
    }

    this.applyingFromCanvas.add(relativePath);
    try {
      const { start, oldEnd, insertText } = computeTextPatch(currentText, content);
      if (start === oldEnd && insertText.length === 0) {
        return;
      }
      const range = new vscode.Range(
        doc.positionAt(start),
        doc.positionAt(oldEnd)
      );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, range, insertText);
      await vscode.workspace.applyEdit(edit);
      this.lastSnapshots.set(relativePath, content);
    } finally {
      // Clear on next tick so synchronous onDidChangeTextDocument skips echoing
      setTimeout(() => this.applyingFromCanvas.delete(relativePath), 50);
    }
  }

  private readGitHead(relativePath: string): Promise<string | undefined> {
    if (!this.rootPath) {
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      execFile(
        'git',
        ['show', `HEAD:${relativePath}`],
        { cwd: this.rootPath, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            resolve(undefined);
          } else {
            resolve(stdout);
          }
        }
      );
    });
  }

  public async saveFile(relativePath: string): Promise<void> {
    const fullPath = path.join(this.rootPath, relativePath);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
    if (doc.isDirty) {
      await doc.save();
    }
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
    this.watcher?.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

function computeLineDiff(
  prev: string,
  next: string
): { addedLines: number; removedLines: number; changedLines: ChangedLine[] } {
  const a = prev.split('\n');
  const b = next.split('\n');
  const minLen = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const addedLines = Math.max(0, b.length - prefix - suffix);
  const removedLines = Math.max(0, a.length - prefix - suffix);

  const changedLines: ChangedLine[] = [];
  const endNew = b.length - suffix;
  const oldChangedEnd = a.length - suffix;
  for (let i = prefix; i < endNew && changedLines.length < 120; i++) {
    changedLines.push({
      line: i + 1,
      kind: i < oldChangedEnd ? 'modified' : 'added',
    });
  }

  return { addedLines, removedLines, changedLines };
}

function hasImportChange(prev: string, next: string, changedLines: ChangedLine[]): boolean {
  if (changedLines.length === 0) {
    return false;
  }
  const importRe = /^\s*(import\b|export\b.*\bfrom\b|from\s+\S+\s+import\b|use\s+|mod\s+|.*require\s*\()/;
  const nextLines = next.split('\n');
  for (const cl of changedLines.slice(0, 40)) {
    const line = nextLines[cl.line - 1] ?? '';
    if (importRe.test(line)) {
      return true;
    }
  }
  const prevLines = prev.split('\n');
  for (const cl of changedLines.slice(0, 20)) {
    const line = prevLines[cl.line - 1] ?? '';
    if (importRe.test(line)) {
      return true;
    }
  }
  return false;
}

function computeTextPatch(
  prev: string,
  next: string
): { start: number; oldEnd: number; insertText: string } {
  const minLen = Math.min(prev.length, next.length);
  let start = 0;
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start++;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  return {
    start,
    oldEnd: prevEnd,
    insertText: next.slice(start, nextEnd),
  };
}
