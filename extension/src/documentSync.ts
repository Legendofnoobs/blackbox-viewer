import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { isNoisePath, resolveWithinRoot, toRelativePosix } from './pathUtils';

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

const MAX_QUICK_PEEK_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENT_GIT_SHOW = 4;
const MAX_SNAPSHOTS = 200;
const STORM_WINDOW_MS = 400;
const STORM_THRESHOLD = 20;
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.rar',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.wasm', '.so', '.dylib', '.dll', '.exe', '.o', '.a',
  '.sqlite', '.db', '.bin', '.lockb', '.mp3', '.mp4', '.mov', '.wav',
]);

function isLikelyBinary(filePath: string, sample?: Buffer): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }
  if (sample) {
    const checkLen = Math.min(sample.length, 4096);
    for (let i = 0; i < checkLen; i++) {
      if (sample[i] === 0) {
        return true;
      }
    }
  }
  return false;
}

export class DocumentSyncManager implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly applyingInFlight = new Map<string, number>();
  private readonly postSaveSuppressUntil = new Map<string, number>();
  private readonly fileQueues = new Map<string, Promise<unknown>>();
  private readonly lastSnapshots = new Map<string, string>();
  private readonly diskDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private watcher: vscode.FileSystemWatcher | undefined;
  private activeGitShows = 0;
  private readonly gitQueue: (() => void)[] = [];
  private diskEventWindowStart = 0;
  private diskEventCount = 0;
  private stormStaleTimer: ReturnType<typeof setTimeout> | undefined;

  private setSnapshot(rel: string, content: string): void {
    if (this.lastSnapshots.has(rel)) {
      this.lastSnapshots.delete(rel);
    }
    this.lastSnapshots.set(rel, content);
    while (this.lastSnapshots.size > MAX_SNAPSHOTS) {
      const oldest = this.lastSnapshots.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.lastSnapshots.delete(oldest);
    }
  }

  constructor(
    private rootPath: string,
    private readonly postToWebview: (message: unknown) => void,
    private readonly onGraphStale?: (relativePath: string, reason: 'create' | 'delete' | 'edit') => void
  ) {
    this.seedOpenDocuments();
    this.setupListeners();
  }

  public setRootPath(rootPath: string): void {
    if (this.rootPath === rootPath) {
      return;
    }
    this.rootPath = rootPath;
    this.lastSnapshots.clear();
    this.applyingInFlight.clear();
    this.postSaveSuppressUntil.clear();
    for (const t of this.diskDebounceTimers.values()) {
      clearTimeout(t);
    }
    this.diskDebounceTimers.clear();
    this.watcher?.dispose();
    this.seedOpenDocuments();
    this.setupFileWatcher();
  }

  private seedOpenDocuments(): void {
    if (!this.rootPath) {
      return;
    }
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== 'file') {
        continue;
      }
      const rel = toRelativePosix(this.rootPath, doc.uri.fsPath);
      if (rel && !isNoisePath(rel)) {
        this.setSnapshot(rel, normalizeLf(doc.getText()));
      }
    }
  }

  private setupListeners(): void {
    const docOpen = vscode.workspace.onDidOpenTextDocument((doc) => {
      if (!this.rootPath || doc.uri.scheme !== 'file') {
        return;
      }
      const rel = toRelativePosix(this.rootPath, doc.uri.fsPath);
      if (rel && !isNoisePath(rel) && !this.lastSnapshots.has(rel)) {
        this.setSnapshot(rel, normalizeLf(doc.getText()));
      }
    });

    const docClose = vscode.workspace.onDidCloseTextDocument((doc) => {
      if (!this.rootPath || doc.uri.scheme !== 'file') {
        return;
      }
      const rel = toRelativePosix(this.rootPath, doc.uri.fsPath);
      if (rel && !doc.isDirty) {
        this.lastSnapshots.delete(rel);
      }
    });

    const docChange = vscode.workspace.onDidChangeTextDocument((event) => {
      if (!this.rootPath || event.document.uri.scheme !== 'file') {
        return;
      }
      if (event.contentChanges.length === 0) {
        return;
      }

      const rel = toRelativePosix(this.rootPath, event.document.uri.fsPath);
      if (!rel || isNoisePath(rel)) {
        return;
      }
      if ((this.applyingInFlight.get(rel) ?? 0) > 0) {
        return;
      }

      const nextContent = normalizeLf(event.document.getText());
      const prevContent = this.lastSnapshots.get(rel);
      this.setSnapshot(rel, nextContent);

      if (prevContent === undefined) {
        this.emitLiveEdit(rel, 0, 0, [], 'editor', nextContent);
        return;
      }
      const diff = computeLineDiff(prevContent, nextContent);
      this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'editor', nextContent);
      if (hasImportChange(prevContent, nextContent)) {
        this.emitStale(rel, 'edit');
      }
    });

    const docSave = vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!this.rootPath || doc.uri.scheme !== 'file') {
        return;
      }
      const rel = toRelativePosix(this.rootPath, doc.uri.fsPath);
      if (rel && !isNoisePath(rel)) {
        this.setSnapshot(rel, normalizeLf(doc.getText()));
        this.postToWebview({
          type: 'file:saved',
          payload: { relativePath: rel },
        });
      }
    });

    this.disposables.push(docOpen, docClose, docSave, docChange);
    this.setupFileWatcher();
  }

  private emitStale(relativePath: string, reason: 'create' | 'delete' | 'edit'): void {
    this.onGraphStale?.(relativePath, reason);
    this.postToWebview({
      type: 'graph:stale',
      payload: { reason, relativePath },
    });
  }

  private setupFileWatcher(): void {
    if (!this.rootPath) {
      return;
    }
    const pattern = new vscode.RelativePattern(this.rootPath, '**/*');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);

    const scheduleDiskChange = (uri: vscode.Uri) => {
      const rel = toRelativePosix(this.rootPath, uri.fsPath);
      if (!rel || isNoisePath(rel) || isLikelyBinary(rel)) {
        return;
      }
      const now = Date.now();
      if (now - this.diskEventWindowStart > STORM_WINDOW_MS) {
        this.diskEventWindowStart = now;
        this.diskEventCount = 0;
      }
      this.diskEventCount++;
      if (this.diskEventCount > STORM_THRESHOLD) {
        // Bulk disk storm (e.g. git checkout / package install): coalesce to one stale signal
        for (const t of this.diskDebounceTimers.values()) {
          clearTimeout(t);
        }
        this.diskDebounceTimers.clear();
        if (this.stormStaleTimer) {
          clearTimeout(this.stormStaleTimer);
        }
        this.stormStaleTimer = setTimeout(() => {
          this.stormStaleTimer = undefined;
          this.emitStale('*', 'edit');
        }, 350);
        return;
      }
      const prev = this.diskDebounceTimers.get(rel);
      if (prev) {
        clearTimeout(prev);
      }
      this.diskDebounceTimers.set(
        rel,
        setTimeout(() => {
          this.diskDebounceTimers.delete(rel);
          void this.handleDiskChange(uri, rel);
        }, 120)
      );
    };

    this.watcher.onDidChange(scheduleDiskChange);
    this.watcher.onDidCreate((uri) => {
      scheduleDiskChange(uri);
      const rel = toRelativePosix(this.rootPath, uri.fsPath);
      if (rel && !isNoisePath(rel)) {
        this.emitStale(rel, 'create');
      }
    });
    this.watcher.onDidDelete((uri) => {
      const rel = toRelativePosix(this.rootPath, uri.fsPath);
      if (!rel || isNoisePath(rel)) {
        return;
      }
      this.lastSnapshots.delete(rel);
      this.emitStale(rel, 'delete');
    });
  }

  private async handleDiskChange(uri: vscode.Uri, rel: string): Promise<void> {
    if ((this.applyingInFlight.get(rel) ?? 0) > 0) {
      return;
    }
    const suppressUntil = this.postSaveSuppressUntil.get(rel) ?? 0;
    if (Date.now() < suppressUntil) {
      return;
    }
    try {
      const stat = await fs.promises.stat(uri.fsPath);
      if (!stat.isFile() || stat.size > 512 * 1024 || isLikelyBinary(uri.fsPath)) {
        return;
      }
      const rawBuf = await fs.promises.readFile(uri.fsPath);
      if (isLikelyBinary(uri.fsPath, rawBuf)) {
        return;
      }
      const nextContent = normalizeLf(rawBuf.toString('utf8'));
      let prevContent = this.lastSnapshots.get(rel);
      if (prevContent === nextContent) {
        return;
      }
      if (prevContent === undefined) {
        prevContent = await this.readGitHead(rel);
      }
      this.setSnapshot(rel, nextContent);
      if (prevContent === undefined) {
        this.emitLiveEdit(rel, 0, 0, [], 'disk', nextContent);
        return;
      }
      const normPrev = normalizeLf(prevContent);
      const diff = computeLineDiff(normPrev, nextContent);
      this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'disk', nextContent);
      if (hasImportChange(normPrev, nextContent)) {
        this.emitStale(rel, 'edit');
      }
    } catch {
      // Ignore transient or deleted files
    }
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

  private enqueueFileOp<T>(relativePath: string, op: () => Promise<T>): Promise<T> {
    const prev = this.fileQueues.get(relativePath) ?? Promise.resolve();
    const next = prev.then(op, op);
    this.fileQueues.set(
      relativePath,
      next.finally(() => {
        if (this.fileQueues.get(relativePath) === next) {
          this.fileQueues.delete(relativePath);
        }
      })
    );
    return next;
  }

  public async readFile(relativePath: string): Promise<FileContentPayload> {
    const fullPath = resolveWithinRoot(this.rootPath, relativePath);
    if (!fullPath) {
      throw new Error(`Invalid workspace path: ${relativePath}`);
    }
    const stat = await fs.promises.stat(fullPath);
    if (stat.size > MAX_QUICK_PEEK_BYTES) {
      throw new Error(
        `File is too large for Quick Peek (${Math.round(stat.size / 1024)} KB > 2048 KB). Open it in a VS Code tab instead.`
      );
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
    const content = doc.getText();
    this.setSnapshot(relativePath, normalizeLf(content));
    return {
      relativePath,
      content,
      version: doc.version,
      languageId: doc.languageId,
    };
  }

  public applyCanvasEdit(relativePath: string, content: string): Promise<boolean> {
    return this.enqueueFileOp(relativePath, async () => {
      const fullPath = resolveWithinRoot(this.rootPath, relativePath);
      if (!fullPath) {
        return false;
      }
      const uri = vscode.Uri.file(fullPath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const currentText = doc.getText();
      const targetText =
        doc.eol === vscode.EndOfLine.CRLF
          ? normalizeLf(content).replace(/\n/g, '\r\n')
          : normalizeLf(content);
      if (currentText === targetText) {
        return true;
      }

      const prevCount = this.applyingInFlight.get(relativePath) ?? 0;
      this.applyingInFlight.set(relativePath, prevCount + 1);
      try {
        const { start, oldEnd, insertText } = computeTextPatch(currentText, targetText);
        if (start === oldEnd && insertText.length === 0) {
          return true;
        }
        const range = new vscode.Range(doc.positionAt(start), doc.positionAt(oldEnd));
        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, range, insertText);
        const applied = await vscode.workspace.applyEdit(edit);
        if (applied) {
          this.lastSnapshots.set(relativePath, normalizeLf(targetText));
        }
        return applied;
      } finally {
        const remaining = (this.applyingInFlight.get(relativePath) ?? 1) - 1;
        if (remaining <= 0) {
          this.applyingInFlight.delete(relativePath);
        } else {
          this.applyingInFlight.set(relativePath, remaining);
        }
      }
    });
  }

  public saveFile(relativePath: string): Promise<boolean> {
    return this.enqueueFileOp(relativePath, async () => {
      const fullPath = resolveWithinRoot(this.rootPath, relativePath);
      if (!fullPath) {
        return false;
      }
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
      if (!doc.isDirty) {
        return true;
      }
      // Suppress format-on-save disk echo briefly so user saves aren't labeled as "AI" edits
      this.postSaveSuppressUntil.set(relativePath, Date.now() + 800);
      const saved = await doc.save();
      if (saved) {
        this.lastSnapshots.set(relativePath, normalizeLf(doc.getText()));
      }
      return saved;
    });
  }

  private runWithGitLimit(fn: () => Promise<string | undefined>): Promise<string | undefined> {
    return new Promise((resolve) => {
      const start = () => {
        this.activeGitShows++;
        fn().then(resolve, () => resolve(undefined)).finally(() => {
          this.activeGitShows--;
          const next = this.gitQueue.shift();
          if (next) {
            next();
          }
        });
      };
      if (this.activeGitShows < MAX_CONCURRENT_GIT_SHOW) {
        start();
      } else {
        this.gitQueue.push(start);
      }
    });
  }

  private readGitHead(relativePath: string): Promise<string | undefined> {
    if (!this.rootPath) {
      return Promise.resolve(undefined);
    }
    return this.runWithGitLimit(
      () =>
        new Promise((resolve) => {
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
        })
    );
  }

  public dispose(): void {
    this.watcher?.dispose();
    if (this.stormStaleTimer) {
      clearTimeout(this.stormStaleTimer);
      this.stormStaleTimer = undefined;
    }
    for (const t of this.diskDebounceTimers.values()) {
      clearTimeout(t);
    }
    this.diskDebounceTimers.clear();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

function normalizeLf(text: string): string {
  return text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text;
}

export function computeLineDiff(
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

export function hasImportChange(prev: string, next: string): boolean {
  if (prev === next) {
    return false;
  }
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
  const importRe = /^\s*(import\b|export\b.*\bfrom\b|from\s+\S+\s+import\b|use\s+|pub(?:\([^)]*\))?\s+use\s+|mod\s+|.*require\s*\()/;
  const endOld = a.length - suffix;
  for (let i = prefix; i < endOld && i - prefix < 80; i++) {
    if (importRe.test(a[i] ?? '')) {
      return true;
    }
  }
  const endNew = b.length - suffix;
  for (let i = prefix; i < endNew && i - prefix < 80; i++) {
    if (importRe.test(b[i] ?? '')) {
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
