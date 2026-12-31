import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { isNoisePath, resolveWithinRoot, toRelativePosix } from './pathUtils';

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

export interface FileContentPayload {
  relativePath: string;
  content: string;
  version: number;
  languageId: string;
}

const MAX_QUICK_PEEK_BYTES = 2 * 1024 * 1024;
const MAX_CONCURRENT_GIT_SHOW = 4;
const MAX_SNAPSHOTS = 200;
const MAX_SNAPSHOT_CACHE_BYTES = 8 * 1024 * 1024;
const EDITOR_DIFF_DEBOUNCE_MS = 160;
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
  private lastSnapshotsBytes = 0;
  private readonly headBaselines = new Map<string, string | null>();
  private headBaselinesBytes = 0;
  private readonly headBaselineInFlight = new Map<string, Promise<string | undefined>>();
  private readonly newFilePaths = new Set<string>();
  private readonly editorDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly diskDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private watcher: vscode.FileSystemWatcher | undefined;
  private activeGitShows = 0;
  private readonly gitQueue: (() => void)[] = [];
  private diskEventWindowStart = 0;
  private diskEventCount = 0;
  private stormStaleTimer: ReturnType<typeof setTimeout> | undefined;

  private setSnapshot(rel: string, content: string): void {
    const prev = this.lastSnapshots.get(rel);
    if (prev !== undefined) {
      this.lastSnapshotsBytes -= prev.length * 2;
      this.lastSnapshots.delete(rel);
    }
    this.lastSnapshots.set(rel, content);
    this.lastSnapshotsBytes += content.length * 2;
    while (
      this.lastSnapshots.size > MAX_SNAPSHOTS ||
      this.lastSnapshotsBytes > MAX_SNAPSHOT_CACHE_BYTES
    ) {
      const oldest = this.lastSnapshots.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      const oldVal = this.lastSnapshots.get(oldest);
      if (oldVal !== undefined) {
        this.lastSnapshotsBytes -= oldVal.length * 2;
      }
      this.lastSnapshots.delete(oldest);
    }
  }

  private setHeadBaseline(rel: string, content: string | null): void {
    const prev = this.headBaselines.get(rel);
    if (prev !== undefined) {
      if (prev !== null) {
        this.headBaselinesBytes -= prev.length * 2;
      }
      this.headBaselines.delete(rel);
    }
    this.headBaselines.set(rel, content);
    if (content !== null) {
      this.headBaselinesBytes += content.length * 2;
    }
    while (
      this.headBaselines.size > MAX_SNAPSHOTS ||
      this.headBaselinesBytes > MAX_SNAPSHOT_CACHE_BYTES
    ) {
      const oldest = this.headBaselines.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      const oldVal = this.headBaselines.get(oldest);
      if (oldVal !== undefined && oldVal !== null) {
        this.headBaselinesBytes -= oldVal.length * 2;
      }
      this.headBaselines.delete(oldest);
    }
  }

  private async getOrLoadHeadBaseline(rel: string, fallback?: string): Promise<string | undefined> {
    if (this.headBaselines.has(rel)) {
      return this.headBaselines.get(rel) ?? fallback;
    }
    const existing = this.headBaselineInFlight.get(rel);
    if (existing) {
      const res = await existing;
      return res ?? fallback;
    }
    const promise = this.readGitHead(rel)
      .then((raw) => {
        const norm = raw !== undefined ? normalizeLf(raw) : null;
        this.setHeadBaseline(rel, norm);
        return norm ?? undefined;
      })
      .finally(() => {
        this.headBaselineInFlight.delete(rel);
      });
    this.headBaselineInFlight.set(rel, promise);
    const res = await promise;
    return res ?? fallback;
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
    this.lastSnapshotsBytes = 0;
    this.headBaselines.clear();
    this.headBaselinesBytes = 0;
    this.headBaselineInFlight.clear();
    this.newFilePaths.clear();
    this.applyingInFlight.clear();
    this.postSaveSuppressUntil.clear();
    for (const t of this.editorDebounceTimers.values()) {
      clearTimeout(t);
    }
    this.editorDebounceTimers.clear();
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
        const old = this.lastSnapshots.get(rel);
        if (old !== undefined) {
          this.lastSnapshotsBytes = Math.max(0, this.lastSnapshotsBytes - old.length * 2);
          this.lastSnapshots.delete(rel);
        }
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

      const prevTimer = this.editorDebounceTimers.get(rel);
      if (prevTimer) {
        clearTimeout(prevTimer);
      }
      const docRef = event.document;
      this.editorDebounceTimers.set(
        rel,
        setTimeout(() => {
          this.editorDebounceTimers.delete(rel);
          if ((this.applyingInFlight.get(rel) ?? 0) > 0) {
            return;
          }
          const nextContent = normalizeLf(docRef.getText());
          const prevContent = this.lastSnapshots.get(rel);
          this.setSnapshot(rel, nextContent);

          if (prevContent !== undefined && hasImportChange(prevContent, nextContent)) {
            this.emitStale(rel, 'edit');
          }

          if (this.headBaselines.has(rel)) {
            const baseline = this.headBaselines.get(rel) ?? prevContent;
            if (baseline === undefined) {
              if (this.newFilePaths.has(rel)) {
                const diff = computeNewFileDiff(nextContent);
                this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'editor', nextContent, diff.diffRows);
              } else {
                this.emitLiveEdit(rel, 0, 0, [], 'editor', nextContent);
              }
              return;
            }
            const diff = computeLineDiff(baseline, nextContent);
            this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'editor', nextContent, diff.diffRows);
            return;
          }

          void this.getOrLoadHeadBaseline(rel, prevContent).then((baseline) => {
            // Skip stale async result if a newer edit has already arrived
            if (this.lastSnapshots.get(rel) !== nextContent) {
              return;
            }
            if (baseline === undefined) {
              if (this.newFilePaths.has(rel)) {
                const diff = computeNewFileDiff(nextContent);
                this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'editor', nextContent, diff.diffRows);
              } else {
                this.emitLiveEdit(rel, 0, 0, [], 'editor', nextContent);
              }
              return;
            }
            const diff = computeLineDiff(baseline, nextContent);
            this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'editor', nextContent, diff.diffRows);
          });
        }, EDITOR_DIFF_DEBOUNCE_MS)
      );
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
          this.headBaselines.clear();
          this.headBaselinesBytes = 0;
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
      const rel = toRelativePosix(this.rootPath, uri.fsPath);
      if (rel && !isNoisePath(rel)) {
        this.newFilePaths.add(rel);
        scheduleDiskChange(uri);
        this.emitStale(rel, 'create');
      } else {
        scheduleDiskChange(uri);
      }
    });
    this.watcher.onDidDelete((uri) => {
      const rel = toRelativePosix(this.rootPath, uri.fsPath);
      if (!rel || isNoisePath(rel)) {
        return;
      }
      this.newFilePaths.delete(rel);
      const oldSnap = this.lastSnapshots.get(rel);
      if (oldSnap !== undefined) {
        this.lastSnapshotsBytes = Math.max(0, this.lastSnapshotsBytes - oldSnap.length * 2);
        this.lastSnapshots.delete(rel);
      }
      const oldHead = this.headBaselines.get(rel);
      if (oldHead !== undefined) {
        if (oldHead !== null) {
          this.headBaselinesBytes = Math.max(0, this.headBaselinesBytes - oldHead.length * 2);
        }
        this.headBaselines.delete(rel);
      }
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
      const prevContent = this.lastSnapshots.get(rel);
      if (prevContent === nextContent) {
        return;
      }
      this.setSnapshot(rel, nextContent);
      const baseline = await this.getOrLoadHeadBaseline(rel, prevContent);
      if (baseline === undefined) {
        if (this.newFilePaths.has(rel)) {
          const diff = computeNewFileDiff(nextContent);
          this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'disk', nextContent, diff.diffRows);
        } else {
          this.emitLiveEdit(rel, 0, 0, [], 'disk', nextContent);
        }
        return;
      }
      const diff = computeLineDiff(baseline, nextContent);
      this.emitLiveEdit(rel, diff.addedLines, diff.removedLines, diff.changedLines, 'disk', nextContent, diff.diffRows);
      if (prevContent !== undefined && hasImportChange(prevContent, nextContent)) {
        this.emitStale(rel, 'edit');
      }
    } catch {
      // Ignore transient or deleted files
    }
  }

  public async pushInitialDiffs(relativePaths: string[], newFilePaths: string[] = []): Promise<void> {
    if (!this.rootPath || relativePaths.length === 0) {
      return;
    }
    this.newFilePaths.clear();
    for (const np of newFilePaths) {
      this.newFilePaths.add(np);
    }
    const entries: { relativePath: string; changedLines: ChangedLine[]; diffRows?: DiffRow[] }[] = [];
    for (const rel of relativePaths.slice(0, 60)) {
      if (isNoisePath(rel) || isLikelyBinary(rel)) {
        continue;
      }
      const fullPath = resolveWithinRoot(this.rootPath, rel);
      if (!fullPath) {
        continue;
      }
      try {
        const stat = await fs.promises.stat(fullPath);
        if (!stat.isFile() || stat.size > 512 * 1024) {
          continue;
        }
        const rawBuf = await fs.promises.readFile(fullPath);
        if (isLikelyBinary(fullPath, rawBuf)) {
          continue;
        }
        const nextContent = normalizeLf(rawBuf.toString('utf8'));
        const baseline = this.newFilePaths.has(rel)
          ? undefined
          : await this.getOrLoadHeadBaseline(rel);
        const diff =
          baseline === undefined
            ? this.newFilePaths.has(rel)
              ? computeNewFileDiff(nextContent)
              : undefined
            : computeLineDiff(baseline, nextContent);
        if (diff && (diff.changedLines.length > 0 || (diff.diffRows && diff.diffRows.length > 0))) {
          entries.push({
            relativePath: rel,
            changedLines: diff.changedLines,
            diffRows: diff.diffRows,
          });
        }
      } catch {
        // Ignore unreadable or deleted files
      }
    }
    if (entries.length > 0) {
      this.postToWebview({ type: 'live:diffs', payload: entries });
    }
  }

  private emitLiveEdit(
    relativePath: string,
    addedLines: number,
    removedLines: number,
    changedLines: ChangedLine[],
    source: 'editor' | 'disk',
    content: string,
    diffRows?: DiffRow[]
  ): void {
    const payload: LiveEditPayload = {
      relativePath,
      addedLines,
      removedLines,
      changedLines,
      diffRows,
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
            ['show', `HEAD:./${relativePath}`],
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
    for (const t of this.editorDebounceTimers.values()) {
      clearTimeout(t);
    }
    this.editorDebounceTimers.clear();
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

function computeInlineSpan(oldText: string, newText: string): { oldSpan?: [number, number]; newSpan?: [number, number] } {
  const minLen = Math.min(oldText.length, newText.length);
  let pre = 0;
  while (pre < minLen && oldText.charCodeAt(pre) === newText.charCodeAt(pre)) {
    pre++;
  }
  let suf = 0;
  while (
    suf < minLen - pre &&
    oldText.charCodeAt(oldText.length - 1 - suf) === newText.charCodeAt(newText.length - 1 - suf)
  ) {
    suf++;
  }
  const oldEnd = oldText.length - suf;
  const newEnd = newText.length - suf;
  return {
    oldSpan: oldEnd > pre ? [pre, oldEnd] : undefined,
    newSpan: newEnd > pre ? [pre, newEnd] : undefined,
  };
}

export function computeNewFileDiff(
  next: string
): { addedLines: number; removedLines: number; changedLines: ChangedLine[]; diffRows?: DiffRow[] } {
  if (next.length === 0) {
    return { addedLines: 0, removedLines: 0, changedLines: [] };
  }
  const lines = next.split('\n');
  const changedLines: ChangedLine[] = [];
  for (let i = 0; i < lines.length && changedLines.length < 120; i++) {
    changedLines.push({ line: i + 1, kind: 'added' });
  }
  const diffRows: DiffRow[] | undefined =
    lines.length <= 1200
      ? lines.map((text, idx) => ({ kind: 'add' as const, text, newLine: idx + 1 }))
      : undefined;
  return {
    addedLines: lines.length,
    removedLines: 0,
    changedLines,
    diffRows,
  };
}

export function computeLineDiff(
  prev: string,
  next: string
): { addedLines: number; removedLines: number; changedLines: ChangedLine[]; diffRows?: DiffRow[] } {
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

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  if (midA.length === 0 && midB.length === 0) {
    return { addedLines: 0, removedLines: 0, changedLines: [] };
  }

  // Exact LCS diff for normal-sized middle sections
  if (midA.length * midB.length <= 250_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] =
          midA[i] === midB[j]
            ? dp[(i + 1) * stride + (j + 1)] + 1
            : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }

    const ops: Array<{ kind: 'match' | 'del' | 'add'; oldIdx: number; newIdx: number }> = [];
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midA[i] === midB[j]) {
        ops.push({ kind: 'match', oldIdx: i, newIdx: j });
        i++;
        j++;
      } else if (i < m && (j >= n || dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])) {
        ops.push({ kind: 'del', oldIdx: i, newIdx: j });
        i++;
      } else {
        ops.push({ kind: 'add', oldIdx: i, newIdx: j });
        j++;
      }
    }

    const changedLines: ChangedLine[] = [];
    const buildRows = a.length + b.length <= 1200;
    const diffRows: DiffRow[] = [];
    if (buildRows) {
      for (let k = 0; k < prefix; k++) {
        diffRows.push({ kind: 'context', text: b[k], oldLine: k + 1, newLine: k + 1 });
      }
    }

    let addedLines = 0;
    let removedLines = 0;
    let p = 0;
    while (p < ops.length) {
      if (ops[p].kind === 'match') {
        if (buildRows) {
          const oi = prefix + ops[p].oldIdx;
          const ni = prefix + ops[p].newIdx;
          diffRows.push({ kind: 'context', text: b[ni], oldLine: oi + 1, newLine: ni + 1 });
        }
        p++;
        continue;
      }
      const dels: Array<{ oldIdx: number; newIdx: number }> = [];
      const adds: number[] = [];
      while (p < ops.length && ops[p].kind === 'del') {
        dels.push({ oldIdx: ops[p].oldIdx, newIdx: ops[p].newIdx });
        p++;
      }
      while (p < ops.length && ops[p].kind === 'add') {
        adds.push(ops[p].newIdx);
        p++;
      }

      removedLines += dels.length;
      addedLines += adds.length;

      if (buildRows) {
        const pairCount = Math.min(dels.length, adds.length);
        const delSpans: Array<[number, number] | undefined> = [];
        const addSpans: Array<[number, number] | undefined> = [];
        for (let k = 0; k < pairCount; k++) {
          const sp = computeInlineSpan(midA[dels[k].oldIdx], midB[adds[k]]);
          delSpans.push(sp.oldSpan);
          addSpans.push(sp.newSpan);
        }
        for (let k = 0; k < dels.length; k++) {
          const oi = dels[k].oldIdx;
          diffRows.push({
            kind: 'del',
            text: midA[oi],
            oldLine: prefix + oi + 1,
            span: delSpans[k],
          });
        }
        for (let k = 0; k < adds.length; k++) {
          const ni = adds[k];
          diffRows.push({
            kind: 'add',
            text: midB[ni],
            newLine: prefix + ni + 1,
            span: addSpans[k],
          });
        }
      }

      if (adds.length === 0 && dels.length > 0) {
        if (changedLines.length < 120) {
          const anchorLine = Math.min(
            Math.max(1, b.length),
            Math.max(1, prefix + dels[0].newIdx + 1)
          );
          if (!changedLines.some((c) => c.line === anchorLine)) {
            changedLines.push({ line: anchorLine, kind: 'deleted' });
          }
        }
      } else {
        for (let k = 0; k < adds.length && changedLines.length < 120; k++) {
          changedLines.push({
            line: prefix + adds[k] + 1,
            kind: k < dels.length ? 'modified' : 'added',
          });
        }
        if (dels.length > adds.length && changedLines.length < 120) {
          const anchorLine = Math.min(
            Math.max(1, b.length),
            Math.max(1, prefix + adds[adds.length - 1] + 2)
          );
          if (!changedLines.some((c) => c.line === anchorLine)) {
            changedLines.push({ line: anchorLine, kind: 'deleted' });
          }
        }
      }
    }

    if (buildRows) {
      for (let k = 0; k < suffix; k++) {
        const oi = a.length - suffix + k;
        const ni = b.length - suffix + k;
        diffRows.push({ kind: 'context', text: b[ni], oldLine: oi + 1, newLine: ni + 1 });
      }
    }

    return {
      addedLines,
      removedLines,
      changedLines,
      diffRows: buildRows && (addedLines > 0 || removedLines > 0) ? diffRows : undefined,
    };
  }

  // Fallback for very large diffs
  const addedLines = midB.length;
  const removedLines = midA.length;
  const changedLines: ChangedLine[] = [];
  const endNew = b.length - suffix;
  const oldChangedEnd = a.length - suffix;
  if (removedLines > 0 && endNew === prefix) {
    const anchorLine = Math.min(Math.max(1, b.length), Math.max(1, prefix + 1));
    changedLines.push({ line: anchorLine, kind: 'deleted' });
  } else {
    for (let i = prefix; i < endNew && changedLines.length < 120; i++) {
      changedLines.push({
        line: i + 1,
        kind: i < oldChangedEnd ? 'modified' : 'added',
      });
    }
    if (removedLines > addedLines && endNew < oldChangedEnd && changedLines.length < 120) {
      const anchorLine = Math.min(Math.max(1, b.length), Math.max(1, endNew + 1));
      if (!changedLines.some((c) => c.line === anchorLine)) {
        changedLines.push({ line: anchorLine, kind: 'deleted' });
      }
    }
  }
  return { addedLines, removedLines, changedLines };
}

const IMPORT_LINE_RE =
  /^\s*(import\b|export\b.*\bfrom\b|from\s+\S+\s+import\b|use\s+|pub(?:\([^)]*\))?\s+use\s+|mod\s+|.*require\s*\()/;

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
  const endOld = a.length - suffix;
  for (let i = prefix; i < endOld && i - prefix < 80; i++) {
    if (IMPORT_LINE_RE.test(a[i] ?? '')) {
      return true;
    }
  }
  const endNew = b.length - suffix;
  for (let i = prefix; i < endNew && i - prefix < 80; i++) {
    if (IMPORT_LINE_RE.test(b[i] ?? '')) {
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
