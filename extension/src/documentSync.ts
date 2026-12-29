import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

export interface LiveEditPayload {
  relativePath: string;
  addedLines: number;
  removedLines: number;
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

      const { addedLines, removedLines } = estimateLineDelta(prevContent, nextContent, event.contentChanges);
      this.emitLiveEdit(rel, addedLines, removedLines, 'editor', nextContent);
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
        const prevContent = this.lastSnapshots.get(rel);
        if (prevContent === nextContent) {
          return;
        }
        this.lastSnapshots.set(rel, nextContent);
        const { addedLines, removedLines } = diffLineCounts(prevContent ?? '', nextContent);
        this.emitLiveEdit(rel, addedLines, removedLines, 'disk', nextContent);
      } catch {
        // Ignore transient or deleted files
      }
    };

    this.watcher.onDidChange(onDiskChange);
    this.watcher.onDidCreate(onDiskChange);
  }

  private emitLiveEdit(
    relativePath: string,
    addedLines: number,
    removedLines: number,
    source: 'editor' | 'disk',
    content: string
  ): void {
    const payload: LiveEditPayload = {
      relativePath,
      addedLines,
      removedLines,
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
      const fullRange = new vscode.Range(
        doc.positionAt(0),
        doc.positionAt(currentText.length)
      );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, fullRange, content);
      await vscode.workspace.applyEdit(edit);
      this.lastSnapshots.set(relativePath, content);
    } finally {
      // Clear on next tick so synchronous onDidChangeTextDocument skips echoing
      setTimeout(() => this.applyingFromCanvas.delete(relativePath), 50);
    }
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

function estimateLineDelta(
  prev: string,
  next: string,
  changes: readonly vscode.TextDocumentContentChangeEvent[]
): { addedLines: number; removedLines: number } {
  if (prev !== next) {
    return diffLineCounts(prev, next);
  }
  let addedLines = 0;
  let removedLines = 0;
  for (const ch of changes) {
    addedLines += ch.text.split('\n').length - 1;
    removedLines += ch.range.end.line - ch.range.start.line;
  }
  return { addedLines: Math.max(0, addedLines), removedLines: Math.max(0, removedLines) };
}

function diffLineCounts(prev: string, next: string): { addedLines: number; removedLines: number } {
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
  return {
    addedLines: Math.max(0, b.length - prefix - suffix),
    removedLines: Math.max(0, a.length - prefix - suffix),
  };
}
