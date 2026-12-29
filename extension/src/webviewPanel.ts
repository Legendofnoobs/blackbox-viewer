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
import { getDiffForRef, listRecentCommits } from './gitDiff';

type WebviewMessage =
  | { type: 'webview:ready' }
  | { type: 'repo:rescan'; includeHidden: boolean }
  | { type: 'file:open'; relativePath: string; line?: number }
  | { type: 'file:preload'; relativePath: string }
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
  | { type: 'workspace:selectRoot'; rootPath: string };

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
  private initialGraphReady = false;
  private pendingTraceUri: vscode.Uri | undefined;

  public static createOrShow(
    context: vscode.ExtensionContext,
    engine: EngineClient,
    output: vscode.OutputChannel
  ): void {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (BlackboxWebviewPanel.current) {
      BlackboxWebviewPanel.current.panel.reveal(column);
      return;
    }

    const webviewDist = vscode.Uri.joinPath(context.extensionUri, '..', 'webview', 'dist');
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
    this.documentSync = new DocumentSyncManager(this.currentRoot, (msg) => {
      this.panel.webview.postMessage(msg);
    });
    this.diagnosticsBridge = new DiagnosticsBridge(this.currentRoot, (msg) => {
      this.panel.webview.postMessage(msg);
    });
    this.metadataStore = new WorkspaceMetadataStore(this.currentRoot);
    this.runtimeServer = new RuntimeTelemetryServer((event) => {
      this.panel.webview.postMessage({ type: 'runtime:request', payload: event });
    });
    this.mcpServer = new BlackboxMcpServer(this.engine, this.metadataStore, {
      getRootPath: () => this.currentRoot,
      onFocusFile: (relativePath) => {
        this.panel.webview.postMessage({ type: 'canvas:focusFile', payload: { relativePath } });
      },
      onMetadataChanged: () => {
        this.panel.webview.postMessage({
          type: 'workspace:metadata',
          payload: this.metadataStore.load(),
        });
      },
      onTraceResult: (result) => {
        this.panel.webview.postMessage({ type: 'trace:result', payload: result });
      },
      onBlastResult: (result) => {
        this.panel.webview.postMessage({ type: 'blast:result', payload: result });
      },
      onActivity: (tool, detail) => {
        this.panel.webview.postMessage({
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
    vscode.window.onDidChangeActiveTextEditor(
      (editor) => {
        if (!editor || editor.document.uri.scheme !== 'file' || !this.currentRoot) {
          return;
        }
        const rel = path.relative(this.currentRoot, editor.document.uri.fsPath).split(path.sep).join('/');
        if (!rel || rel.startsWith('..')) {
          return;
        }
        this.panel.webview.postMessage({
          type: 'editor:active',
          payload: { relativePath: rel },
        });
      },
      null,
      this.disposables
    );
    this.panel.onDidChangeViewState(
      (e) => {
        if (e.webviewPanel.visible) {
          this.panel.webview.postMessage({ type: 'canvas:restoreCamera' });
        }
      },
      null,
      this.disposables
    );
    this.panel.webview.onDidReceiveMessage(
      (msg: WebviewMessage) => this.handleMessage(msg),
      null,
      this.disposables
    );
  }

  public revealAndRestoreCamera(): void {
    this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One);
    this.panel.webview.postMessage({ type: 'canvas:restoreCamera' });
  }

  public async traceFileByUri(uri: vscode.Uri): Promise<void> {
    if (!this.initialGraphReady) {
      this.pendingTraceUri = uri;
      return;
    }
    if (!this.currentRoot) {
      this.currentRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    }
    if (!this.currentRoot) {
      return;
    }
    const rel = path.relative(this.currentRoot, uri.fsPath).split(path.sep).join('/');
    if (!rel || rel.startsWith('..')) {
      return;
    }
    this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One);
    const includeHidden = vscode.workspace
      .getConfiguration('blackbox')
      .get<boolean>('includeHiddenByDefault', false);
    try {
      const result = await this.engine.traceFromFile({
        rootPath: this.currentRoot,
        fromPath: rel,
        includeHidden,
      });
      this.panel.webview.postMessage({ type: 'trace:result', payload: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
    }
  }

  private async handleMessage(msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case 'webview:ready': {
        const includeHidden = vscode.workspace
          .getConfiguration('blackbox')
          .get<boolean>('includeHiddenByDefault', false);
        const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => ({
          name: f.name,
          path: f.uri.fsPath,
        }));
        this.panel.webview.postMessage({
          type: 'workspace:roots',
          payload: { roots: folders, activeRoot: this.currentRoot },
        });
        this.panel.webview.postMessage({
          type: 'config:sync',
          payload: { includeHidden },
        });
        await this.pingAndScan(includeHidden);
        this.diagnosticsBridge.pushSnapshot();
        this.panel.webview.postMessage({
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
        await this.scan(msg.includeHidden);
        break;
      }
      case 'file:open': {
        if (!this.currentRoot) {
          return;
        }
        const target = path.join(this.currentRoot, msg.relativePath);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
        const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
        if (msg.line && msg.line > 0) {
          const pos = new vscode.Position(Math.min(msg.line - 1, Math.max(0, doc.lineCount - 1)), 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }
        break;
      }
      case 'file:preload': {
        // Intentionally no-op: aggressive hover preloading floods VS Code language servers
        break;
      }
      case 'file:openInPlace': {
        if (!this.currentRoot) {
          return;
        }
        const target = path.join(this.currentRoot, msg.relativePath);
        const uri = vscode.Uri.file(target);
        const existing = vscode.workspace.textDocuments.find(
          (d) => d.uri.fsPath === uri.fsPath
        );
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
        try {
          const payload = await this.documentSync.readFile(msg.relativePath);
          this.panel.webview.postMessage({ type: 'file:content', payload });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
        }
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
        await this.documentSync.saveFile(msg.relativePath);
        this.panel.webview.postMessage({
          type: 'file:saved',
          payload: { relativePath: msg.relativePath },
        });
        break;
      }
      case 'trace:request': {
        if (!this.currentRoot) {
          return;
        }
        try {
          const result = await this.engine.traceFromFile({
            rootPath: this.currentRoot,
            fromPath: msg.fromPath,
            includeHidden: msg.includeHidden,
          });
          this.panel.webview.postMessage({ type: 'trace:result', payload: result });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
        }
        break;
      }
      case 'blast:request': {
        if (!this.currentRoot) {
          return;
        }
        try {
          const result = await this.engine.traceBlastRadius({
            rootPath: this.currentRoot,
            fromPath: msg.fromPath,
            includeHidden: msg.includeHidden,
          });
          this.panel.webview.postMessage({ type: 'blast:result', payload: result });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
        }
        break;
      }
      case 'symbol:explode': {
        if (!this.currentRoot) {
          return;
        }
        try {
          const result = await this.engine.explodeFile({
            rootPath: this.currentRoot,
            filePath: msg.filePath,
          });
          this.panel.webview.postMessage({ type: 'symbol:exploded', payload: result });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
        }
        break;
      }
      case 'flow:save': {
        const updated = this.metadataStore.upsertFlow({
          name: msg.name,
          fromPath: msg.fromPath,
          mode: msg.mode,
        });
        this.panel.webview.postMessage({ type: 'workspace:metadata', payload: updated });
        break;
      }
      case 'flow:delete': {
        const updated = this.metadataStore.deleteFlow(msg.name);
        this.panel.webview.postMessage({ type: 'workspace:metadata', payload: updated });
        break;
      }
      case 'note:set': {
        const updated = this.metadataStore.setNote(msg.relativePath, msg.note);
        this.panel.webview.postMessage({ type: 'workspace:metadata', payload: updated });
        break;
      }
      case 'lsp:symbolLinks': {
        if (!this.currentRoot) {
          return;
        }
        const payload = await resolveSymbolLinks(
          this.currentRoot,
          msg.relativePath,
          msg.line,
          msg.symbolName
        );
        this.panel.webview.postMessage({ type: 'lsp:linksResult', payload });
        break;
      }
      case 'runtime:toggle': {
        try {
          if (msg.enabled) {
            const port = await this.runtimeServer.start(4319);
            this.panel.webview.postMessage({
              type: 'runtime:status',
              payload: { running: true, port },
            });
          } else {
            const port = this.runtimeServer.getPort();
            this.runtimeServer.stop();
            this.panel.webview.postMessage({
              type: 'runtime:status',
              payload: { running: false, port },
            });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
        }
        break;
      }
      case 'mcp:toggle': {
        try {
          if (msg.enabled) {
            const port = await this.mcpServer.start(4320);
            this.panel.webview.postMessage({
              type: 'mcp:status',
              payload: { running: true, port },
            });
          } else {
            const port = this.mcpServer.getPort();
            this.mcpServer.stop();
            this.panel.webview.postMessage({
              type: 'mcp:status',
              payload: { running: false, port },
            });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
        }
        break;
      }
      case 'git:commits': {
        const commits = await listRecentCommits(this.currentRoot, 20, msg.relativePath);
        this.panel.webview.postMessage({
          type: 'git:commitsResult',
          payload: { relativePath: msg.relativePath ?? null, commits },
        });
        break;
      }
      case 'git:diff': {
        const diff = await getDiffForRef(this.currentRoot, msg.ref, msg.relativePath);
        this.panel.webview.postMessage({ type: 'git:diffResult', payload: diff });
        break;
      }
      case 'workspace:selectRoot': {
        if (!msg.rootPath) {
          return;
        }
        const includeHidden = vscode.workspace
          .getConfiguration('blackbox')
          .get<boolean>('includeHiddenByDefault', false);
        await this.scan(includeHidden, msg.rootPath);
        this.diagnosticsBridge.pushSnapshot();
        this.panel.webview.postMessage({
          type: 'workspace:metadata',
          payload: this.metadataStore.load(),
        });
        break;
      }
    }
  }

  private async pingAndScan(includeHidden: boolean): Promise<void> {
    try {
      const ping = await this.engine.ping();
      this.panel.webview.postMessage({ type: 'engine:status', payload: ping });
      await this.scan(includeHidden);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`[Blackbox] Error: ${message}`);
      this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
    }
  }

  private async scan(includeHidden: boolean, explicitRoot?: string): Promise<void> {
    this.currentRoot =
      explicitRoot || this.currentRoot || (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
    this.documentSync.setRootPath(this.currentRoot);
    this.diagnosticsBridge.setRootPath(this.currentRoot);
    this.metadataStore.setRootPath(this.currentRoot);
    if (!this.currentRoot) {
      this.panel.webview.postMessage({
        type: 'engine:error',
        payload: { message: 'Open a folder/workspace in VS Code to scan it on the canvas.' },
      });
      return;
    }

    try {
      const result = await this.engine.getGraph({
        rootPath: this.currentRoot,
        includeHidden,
      });
      this.panel.webview.postMessage({ type: 'repo:graphResult', payload: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`[Blackbox] Graph build failed: ${message}`);
      this.panel.webview.postMessage({ type: 'engine:error', payload: { message } });
    }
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
    BlackboxWebviewPanel.current = undefined;
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
