import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { EngineClient } from './engineClient';
import { DocumentSyncManager } from './documentSync';
import { DiagnosticsBridge } from './diagnosticsBridge';
import { WorkspaceMetadataStore } from './workspaceState';
import { RuntimeTelemetryServer } from './runtimeServer';
import { resolveSymbolLinks } from './lspBridge';
import { BlackboxMcpServer } from './mcpServer';
import { getChangedFilesAgainstBase, getDiffForRef, listRecentCommits } from './gitDiff';
import { writeProjectIndex } from './projectIndex';
import { normalizePathCase, resolveWithinRoot, toRelativePosix } from './pathUtils';

type WebviewMessage =
  | { type: 'webview:ready' }
  | { type: 'repo:rescan'; includeHidden: boolean }
  | { type: 'file:open'; relativePath: string; line?: number }
  | { type: 'file:openInPlace'; relativePath: string; line?: number }
  | { type: 'file:read'; relativePath: string }
  | { type: 'file:edit'; relativePath: string; content: string }
  | { type: 'file:save'; relativePath: string }
  | { type: 'trace:request'; fromPath: string; includeHidden: boolean }
  | { type: 'blast:request'; fromPath: string; includeHidden: boolean }
  | { type: 'symbol:explode'; filePath: string }
  | { type: 'flow:save'; name: string; fromPath: string; mode: 'forward' | 'blast' }
  | { type: 'flow:delete'; name: string }
  | { type: 'note:set'; relativePath: string; note: string }
  | { type: 'lsp:symbolLinks'; relativePath: string; line: number; symbolName: string }
  | { type: 'runtime:toggle'; enabled: boolean }
  | { type: 'mcp:toggle'; enabled: boolean }
  | { type: 'git:commits'; relativePath?: string }
  | { type: 'git:diff'; ref?: string; relativePath?: string }
  | { type: 'pr:overlay'; baseRef: string }
  | { type: 'workspace:selectRoot'; rootPath: string }
  | { type: 'canvas:exportPng'; dataUrl: string };

function resolveWebviewDist(extensionUri: vscode.Uri): vscode.Uri {
  const bundled = vscode.Uri.joinPath(extensionUri, 'webview-dist');
  if (fs.existsSync(path.join(bundled.fsPath, 'index.html'))) {
    return bundled;
  }
  return vscode.Uri.joinPath(extensionUri, '..', 'webview', 'dist');
}

export class BlackboxWebviewPanel {
  public static current: BlackboxWebviewPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly documentSync: DocumentSyncManager;
  private readonly diagnosticsBridge: DiagnosticsBridge;
  private readonly metadataStore: WorkspaceMetadataStore;
  private readonly runtimeServer: RuntimeTelemetryServer;
  private readonly mcpServer: BlackboxMcpServer;
  private currentRoot: string;
  private includeHidden: boolean;
  private initialGraphReady = false;
  private pendingTraceUri: vscode.Uri | undefined;
  private disposed = false;
  private scanGeneration = 0;
  private traceGeneration = 0;
  private blastGeneration = 0;
  private explodeGeneration = 0;
  private lspGeneration = 0;
  private gitGeneration = 0;

  public static revive(
    panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    engine: EngineClient,
    output: vscode.OutputChannel
  ): void {
    const webviewDist = resolveWebviewDist(context.extensionUri);
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [webviewDist],
    };
    BlackboxWebviewPanel.current = new BlackboxWebviewPanel(panel, webviewDist, engine, output);
  }

  public static createOrShow(
    context: vscode.ExtensionContext,
    engine: EngineClient,
    output: vscode.OutputChannel
  ): void {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (BlackboxWebviewPanel.current) {
      const existing = BlackboxWebviewPanel.current.panel;
      existing.reveal(existing.viewColumn ?? column);
      return;
    }

    const webviewDist = resolveWebviewDist(context.extensionUri);
    const panel = vscode.window.createWebviewPanel(
      'blackboxCanvas',
      'Blackbox Canvas',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [webviewDist],
      }
    );

    BlackboxWebviewPanel.current = new BlackboxWebviewPanel(panel, webviewDist, engine, output);
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly webviewDist: vscode.Uri,
    private readonly engine: EngineClient,
    private readonly output: vscode.OutputChannel
  ) {
    this.panel = panel;
    this.currentRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    this.includeHidden = vscode.workspace
      .getConfiguration('blackbox')
      .get<boolean>('includeHiddenByDefault', false);

    this.documentSync = new DocumentSyncManager(
      this.currentRoot,
      (msg) => {
        this.postMessage(msg);
        const t = (msg as { type?: string } | null)?.type;
        if (t === 'file:saved') {
          this.diagnosticsBridge.scheduleProjectCheck();
        }
      },
      () => {
        if (this.currentRoot) {
          this.engine.invalidateRepo(this.currentRoot);
        }
        this.diagnosticsBridge.scheduleProjectCheck();
      }
    );
    this.diagnosticsBridge = new DiagnosticsBridge(this.currentRoot, (msg) =>
      this.postMessage(msg)
    );
    this.metadataStore = new WorkspaceMetadataStore(this.currentRoot);
    this.runtimeServer = new RuntimeTelemetryServer(
      (event) => {
        this.postMessage({ type: 'runtime:request', payload: event });
      },
      (agentEvent) => {
        this.postMessage({ type: 'agent:activity', payload: agentEvent });
      }
    );
    this.mcpServer = new BlackboxMcpServer(this.engine, this.metadataStore, {
      getRootPath: () => this.currentRoot,
      onFocusFile: (relativePath) => {
        this.postMessage({ type: 'canvas:focusFile', payload: { relativePath } });
      },
      onMetadataChanged: () => {
        this.postMessage({
          type: 'workspace:metadata',
          payload: this.metadataStore.load(),
        });
      },
      onTraceResult: (result) => {
        this.postMessage({ type: 'trace:result', payload: result });
      },
      onBlastResult: (result) => {
        this.postMessage({ type: 'blast:result', payload: result });
      },
      onActivity: (tool, detail) => {
        this.postMessage({
          type: 'mcp:activity',
          payload: { tool, detail, timestamp: Date.now() },
        });
      },
    });
    this.disposables.push(
      this.documentSync,
      this.diagnosticsBridge,
      this.runtimeServer,
      this.mcpServer
    );

    this.panel.webview.html = this.getHtml();

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    vscode.workspace.onDidChangeWorkspaceFolders(
      () => this.pushWorkspaceRoots(),
      null,
      this.disposables
    );
    vscode.window.onDidChangeActiveTextEditor(
      (editor) => {
        if (!editor || editor.document.uri.scheme !== 'file' || !this.currentRoot) {
          return;
        }
        const rel = toRelativePosix(this.currentRoot, editor.document.uri.fsPath);
        if (!rel) {
          return;
        }
        this.postMessage({
          type: 'editor:active',
          payload: { relativePath: rel },
        });
      },
      null,
      this.disposables
    );
    this.panel.onDidChangeViewState(
      (e) => {
        this.postMessage({
          type: 'canvas:visibility',
          payload: { visible: e.webviewPanel.visible },
        });
        if (e.webviewPanel.visible) {
          this.postMessage({ type: 'canvas:restoreCamera' });
        }
      },
      null,
      this.disposables
    );
    this.panel.webview.onDidReceiveMessage(
      (msg: WebviewMessage) => {
        void this.handleMessage(msg).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          this.output.appendLine(`[Blackbox] Message error (${msg.type}): ${message}`);
          this.postMessage({ type: 'engine:error', payload: { message } });
        });
      },
      null,
      this.disposables
    );
  }

  private postMessage(msg: unknown): void {
    if (this.disposed) {
      return;
    }
    void this.panel.webview.postMessage(msg);
  }

  private pushWorkspaceRoots(): void {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => ({
      name: f.name,
      path: f.uri.fsPath,
    }));
    if (folders.length > 0 && !folders.some((f) => f.path === this.currentRoot)) {
      this.currentRoot = folders[0].path;
    }
    this.postMessage({
      type: 'workspace:roots',
      payload: { roots: folders, activeRoot: this.currentRoot },
    });
  }

  public revealAndRestoreCamera(): void {
    this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One);
    this.postMessage({ type: 'canvas:restoreCamera' });
  }

  public async traceFileByUri(uri: vscode.Uri): Promise<void> {
    if (!this.initialGraphReady) {
      this.pendingTraceUri = uri;
      return;
    }
    const matchingFolder = vscode.workspace.getWorkspaceFolder(uri);
    if (matchingFolder && matchingFolder.uri.fsPath !== this.currentRoot) {
      await this.scan(this.includeHidden, matchingFolder.uri.fsPath);
      this.pushWorkspaceRoots();
      this.diagnosticsBridge.pushSnapshot();
      this.postMessage({ type: 'workspace:metadata', payload: this.metadataStore.load() });
    }
    if (!this.currentRoot) {
      this.currentRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    }
    if (!this.currentRoot) {
      return;
    }
    const rel = toRelativePosix(this.currentRoot, uri.fsPath);
    if (!rel) {
      return;
    }
    this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One);
    try {
      const result = await this.engine.traceFromFile({
        rootPath: this.currentRoot,
        fromPath: rel,
        includeHidden: this.includeHidden,
      });
      this.postMessage({ type: 'trace:result', payload: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.postMessage({ type: 'engine:error', payload: { message } });
    }
  }

  private async handleMessage(msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case 'webview:ready': {
        this.includeHidden = vscode.workspace
          .getConfiguration('blackbox')
          .get<boolean>('includeHiddenByDefault', false);
        this.pushWorkspaceRoots();
        this.postMessage({
          type: 'config:sync',
          payload: { includeHidden: this.includeHidden },
        });
        await this.pingAndScan(this.includeHidden);
        this.diagnosticsBridge.pushSnapshot();
        this.postMessage({
          type: 'workspace:metadata',
          payload: this.metadataStore.load(),
        });
        this.initialGraphReady = true;
        if (this.pendingTraceUri) {
          const queued = this.pendingTraceUri;
          this.pendingTraceUri = undefined;
          await this.traceFileByUri(queued);
        }
        break;
      }
      case 'repo:rescan': {
        this.includeHidden = Boolean(msg.includeHidden);
        await this.scan(this.includeHidden);
        break;
      }
      case 'file:open': {
        const target = resolveWithinRoot(this.currentRoot, msg.relativePath);
        if (!target) {
          return;
        }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
        const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
        if (msg.line && msg.line > 0) {
          const pos = new vscode.Position(Math.min(msg.line - 1, Math.max(0, doc.lineCount - 1)), 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }
        break;
      }
      case 'file:openInPlace': {
        const target = resolveWithinRoot(this.currentRoot, msg.relativePath);
        if (!target) {
          return;
        }
        const uri = vscode.Uri.file(target);
        const existing = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
        const doc = existing ?? (await vscode.workspace.openTextDocument(uri));
        const editor = await vscode.window.showTextDocument(doc, {
          viewColumn: this.panel.viewColumn ?? vscode.ViewColumn.Active,
          preview: false,
          preserveFocus: false,
        });
        if (msg.line && msg.line > 0) {
          const pos = new vscode.Position(Math.min(msg.line - 1, Math.max(0, doc.lineCount - 1)), 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }
        break;
      }
      case 'file:read': {
        if (!this.currentRoot) {
          return;
        }
        const payload = await this.documentSync.readFile(msg.relativePath);
        this.postMessage({ type: 'file:content', payload });
        break;
      }
      case 'file:edit': {
        if (!this.currentRoot) {
          return;
        }
        await this.documentSync.applyCanvasEdit(msg.relativePath, msg.content);
        break;
      }
      case 'file:save': {
        if (!this.currentRoot) {
          return;
        }
        const saved = await this.documentSync.saveFile(msg.relativePath);
        if (saved) {
          this.postMessage({
            type: 'file:saved',
            payload: { relativePath: msg.relativePath },
          });
        } else {
          this.postMessage({
            type: 'engine:error',
            payload: { message: `Could not save ${msg.relativePath}` },
          });
        }
        break;
      }
      case 'trace:request': {
        if (!this.currentRoot) {
          return;
        }
        const gen = ++this.traceGeneration;
        const result = await this.engine.traceFromFile({
          rootPath: this.currentRoot,
          fromPath: msg.fromPath,
          includeHidden: Boolean(msg.includeHidden),
        });
        if (gen !== this.traceGeneration || this.disposed) {
          return;
        }
        this.postMessage({ type: 'trace:result', payload: result });
        break;
      }
      case 'blast:request': {
        if (!this.currentRoot) {
          return;
        }
        const gen = ++this.blastGeneration;
        const result = await this.engine.traceBlastRadius({
          rootPath: this.currentRoot,
          fromPath: msg.fromPath,
          includeHidden: Boolean(msg.includeHidden),
        });
        if (gen !== this.blastGeneration || this.disposed) {
          return;
        }
        this.postMessage({ type: 'blast:result', payload: result });
        break;
      }
      case 'symbol:explode': {
        if (!this.currentRoot) {
          return;
        }
        const gen = ++this.explodeGeneration;
        const result = await this.engine.explodeFile({
          rootPath: this.currentRoot,
          filePath: msg.filePath,
        });
        if (gen !== this.explodeGeneration || this.disposed) {
          return;
        }
        this.postMessage({ type: 'symbol:exploded', payload: result });
        break;
      }
      case 'flow:save': {
        const updated = this.metadataStore.upsertFlow({
          name: msg.name,
          fromPath: msg.fromPath,
          mode: msg.mode,
        });
        this.postMessage({ type: 'workspace:metadata', payload: updated });
        break;
      }
      case 'flow:delete': {
        const updated = this.metadataStore.deleteFlow(msg.name);
        this.postMessage({ type: 'workspace:metadata', payload: updated });
        break;
      }
      case 'note:set': {
        const updated = this.metadataStore.setNote(msg.relativePath, msg.note);
        this.postMessage({ type: 'workspace:metadata', payload: updated });
        break;
      }
      case 'lsp:symbolLinks': {
        if (!this.currentRoot) {
          return;
        }
        const gen = ++this.lspGeneration;
        const payload = await resolveSymbolLinks(
          this.currentRoot,
          msg.relativePath,
          msg.line,
          msg.symbolName
        );
        if (gen !== this.lspGeneration || this.disposed) {
          return;
        }
        this.postMessage({ type: 'lsp:linksResult', payload });
        break;
      }
      case 'runtime:toggle': {
        if (msg.enabled) {
          if (!vscode.workspace.isTrusted) {
            this.postMessage({
              type: 'engine:error',
              payload: { message: 'Trust this workspace to enable the localhost Runtime Listener.' },
            });
            return;
          }
          const preferred = vscode.workspace
            .getConfiguration('blackbox')
            .get<number>('runtimePort', 4319);
          const port = await this.runtimeServer.start(preferred);
          this.postMessage({
            type: 'runtime:status',
            payload: { running: true, port },
          });
        } else {
          const port = this.runtimeServer.getPort();
          this.runtimeServer.stop();
          this.postMessage({
            type: 'runtime:status',
            payload: { running: false, port },
          });
        }
        break;
      }
      case 'mcp:toggle': {
        if (msg.enabled) {
          if (!vscode.workspace.isTrusted) {
            this.postMessage({
              type: 'engine:error',
              payload: { message: 'Trust this workspace to enable the localhost MCP server.' },
            });
            return;
          }
          const preferred = vscode.workspace
            .getConfiguration('blackbox')
            .get<number>('mcpPort', 4320);
          const port = await this.mcpServer.start(preferred);
          this.postMessage({
            type: 'mcp:status',
            payload: { running: true, port, token: this.mcpServer.getToken() },
          });
        } else {
          const port = this.mcpServer.getPort();
          this.mcpServer.stop();
          this.postMessage({
            type: 'mcp:status',
            payload: { running: false, port, token: this.mcpServer.getToken() },
          });
        }
        break;
      }
      case 'git:commits': {
        if (!vscode.workspace.isTrusted) {
          this.postMessage({
            type: 'engine:error',
            payload: { message: 'Trust this workspace to run git history commands.' },
          });
          return;
        }
        const gen = ++this.gitGeneration;
        const safeRel = msg.relativePath
          ? resolveWithinRoot(this.currentRoot, msg.relativePath)
            ? msg.relativePath
            : undefined
          : undefined;
        const commits = await listRecentCommits(this.currentRoot, 20, safeRel);
        if (gen !== this.gitGeneration || this.disposed) {
          return;
        }
        this.postMessage({
          type: 'git:commitsResult',
          payload: { relativePath: safeRel ?? null, commits },
        });
        break;
      }
      case 'git:diff': {
        if (!vscode.workspace.isTrusted) {
          this.postMessage({
            type: 'engine:error',
            payload: { message: 'Trust this workspace to run git diff commands.' },
          });
          return;
        }
        const gen = ++this.gitGeneration;
        const safeRel = msg.relativePath
          ? resolveWithinRoot(this.currentRoot, msg.relativePath)
            ? msg.relativePath
            : undefined
          : undefined;
        const diff = await getDiffForRef(this.currentRoot, msg.ref, safeRel);
        if (gen !== this.gitGeneration || this.disposed) {
          return;
        }
        this.postMessage({ type: 'git:diffResult', payload: diff });
        break;
      }
      case 'pr:overlay': {
        if (!vscode.workspace.isTrusted) {
          this.postMessage({
            type: 'engine:error',
            payload: { message: 'Trust this workspace to run PR/diff overlay git commands.' },
          });
          return;
        }
        const res = await getChangedFilesAgainstBase(this.currentRoot, msg.baseRef);
        if (this.disposed) {
          return;
        }
        this.postMessage({ type: 'pr:overlayResult', payload: res });
        break;
      }
      case 'workspace:selectRoot': {
        const targetNorm = normalizePathCase(msg.rootPath);
        const allowed = (vscode.workspace.workspaceFolders ?? []).find(
          (f) => normalizePathCase(f.uri.fsPath) === targetNorm
        );
        if (!allowed) {
          return;
        }
        await this.scan(this.includeHidden, allowed.uri.fsPath);
        this.postMessage({
          type: 'config:sync',
          payload: { includeHidden: this.includeHidden },
        });
        this.diagnosticsBridge.pushSnapshot();
        this.postMessage({
          type: 'workspace:metadata',
          payload: this.metadataStore.load(),
        });
        break;
      }
      case 'canvas:exportPng': {
        if (!msg.dataUrl.startsWith('data:image/png;base64,')) {
          return;
        }
        const defaultUri = this.currentRoot
          ? vscode.Uri.file(path.join(this.currentRoot, 'blackbox-canvas.png'))
          : undefined;
        const dest = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { 'PNG Image': ['png'] },
        });
        if (!dest) {
          return;
        }
        const b64 = msg.dataUrl.slice('data:image/png;base64,'.length);
        await fs.promises.writeFile(dest.fsPath, Buffer.from(b64, 'base64'));
        vscode.window.showInformationMessage(`Saved canvas snapshot to ${path.basename(dest.fsPath)}`);
        break;
      }
    }
  }

  private async pingAndScan(includeHidden: boolean): Promise<void> {
    const ping = await this.engine.ping();
    const expectedVersion = '0.1.0';
    if (ping.version !== expectedVersion) {
      this.output.appendLine(
        `[Blackbox] Warning: engine version ${ping.version} differs from extension version ${expectedVersion}`
      );
    }
    this.postMessage({ type: 'engine:status', payload: ping });
    await this.scan(includeHidden);
  }

  private async scan(includeHidden: boolean, explicitRoot?: string): Promise<void> {
    this.currentRoot =
      explicitRoot || this.currentRoot || (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
    this.documentSync.setRootPath(this.currentRoot);
    this.diagnosticsBridge.setRootPath(this.currentRoot);
    this.metadataStore.setRootPath(this.currentRoot);
    if (!this.currentRoot) {
      this.postMessage({
        type: 'engine:error',
        payload: { message: 'Open a folder/workspace in VS Code to scan it on the canvas.' },
      });
      return;
    }

    const gen = ++this.scanGeneration;
    const result = await this.engine.getGraph({
      rootPath: this.currentRoot,
      includeHidden,
    });
    if (gen !== this.scanGeneration || this.disposed) {
      return;
    }
    if (result.warnings && result.warnings.length > 0) {
      for (const w of result.warnings) {
        this.output.appendLine(`[Blackbox] Warning: ${w}`);
      }
    }
    this.postMessage({ type: 'repo:graphResult', payload: result });
    const modifiedFiles = result.nodes
      .filter((n) => Boolean(n.gitStatus))
      .map((n) => n.file.relativePath);
    if (modifiedFiles.length > 0) {
      void this.documentSync.pushInitialDiffs(modifiedFiles);
    }
    this.diagnosticsBridge.warmUpWorkspace(result.nodes.map((n) => n.file.relativePath));
    void writeProjectIndex(this.currentRoot, result).catch((err) => {
      this.output.appendLine(`[Blackbox] Failed to write project-index.json: ${String(err)}`);
    });
  }

  private getHtml(): string {
    const indexPath = path.join(this.webviewDist.fsPath, 'index.html');
    if (!fs.existsSync(indexPath)) {
      return `<!DOCTYPE html><html><body style="background:#0d1117;color:#e6edf3;font-family:sans-serif;padding:24px;">
        <h2>Blackbox Webview not built</h2>
        <p>Run <code>pnpm build:webview</code> to compile the PixiJS canvas bundle.</p>
      </body></html>`;
    }

    let html = fs.readFileSync(indexPath, 'utf8');
    const webview = this.panel.webview;

    html = html.replace(/(src|href)="\.\/([^"]+)"/g, (_match, attr: string, assetPath: string) => {
      const uri = webview.asWebviewUri(vscode.Uri.joinPath(this.webviewDist, assetPath));
      return `${attr}="${uri.toString()}"`;
    });

    const csp = [
      `default-src 'none'`,
      `connect-src 'none'`,
      `worker-src 'none'`,
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource} 'unsafe-eval'`,
      `font-src ${webview.cspSource} data:`,
    ].join('; ');

    html = html.replace(
      '<head>',
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}">`
    );

    return html;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    BlackboxWebviewPanel.current = undefined;
    if (this.currentRoot) {
      this.engine.invalidateRepo(this.currentRoot);
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
    this.panel.dispose();
  }
}
