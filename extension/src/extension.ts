import * as os from 'node:os';
import * as vscode from 'vscode';
import { EngineClient } from './engineClient';
import { BlackboxWebviewPanel } from './webviewPanel';

let engineClient: EngineClient | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Blackbox Viewer');
  const timeoutMs = vscode.workspace
    .getConfiguration('blackbox')
    .get<number>('engineTimeoutMs', 30_000);
  const engine = new EngineClient(
    context.extensionPath,
    (msg) => output.appendLine(msg),
    timeoutMs
  );
  engineClient = engine;

  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  statusItem.command = 'blackbox.backToCanvas';
  statusItem.text = '$(graph) Blackbox Canvas';
  statusItem.tooltip = 'Return to Blackbox Canvas (Cmd/Ctrl+Alt+B)';
  statusItem.show();

  const serializer = vscode.window.registerWebviewPanelSerializer('blackboxCanvas', {
    async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
      BlackboxWebviewPanel.revive(panel, context, engine, output);
    },
  });

  const openCanvas = vscode.commands.registerCommand('blackbox.openCanvas', () => {
    BlackboxWebviewPanel.createOrShow(context, engine, output);
  });

  const backToCanvas = vscode.commands.registerCommand('blackbox.backToCanvas', () => {
    if (BlackboxWebviewPanel.current) {
      BlackboxWebviewPanel.current.revealAndRestoreCamera();
    } else {
      BlackboxWebviewPanel.createOrShow(context, engine, output);
    }
  });

  const traceActiveFile = vscode.commands.registerCommand(
    'blackbox.traceActiveFile',
    (uri?: vscode.Uri) => {
      const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri || targetUri.scheme !== 'file') {
        vscode.window.showInformationMessage('Open a source file first to trace its request flow.');
        return;
      }
      BlackboxWebviewPanel.createOrShow(context, engine, output);
      void BlackboxWebviewPanel.current?.traceFileByUri(targetUri);
    }
  );

  const showLogs = vscode.commands.registerCommand('blackbox.showLogs', () => {
    output.show(true);
  });

  const restartEngine = vscode.commands.registerCommand('blackbox.restartEngine', () => {
    engine.restart();
    vscode.window.showInformationMessage('Blackbox engine restarted.');
  });

  const copyDiagnostics = vscode.commands.registerCommand('blackbox.copyDiagnostics', async () => {
    let engineVersion = 'unknown';
    try {
      const ping = await engine.ping();
      engineVersion = ping.version;
    } catch (err) {
      engineVersion = `error (${err instanceof Error ? err.message : String(err)})`;
    }
    const info = [
      `Blackbox Viewer Diagnostics`,
      `Extension Version: 0.1.1`,
      `Engine Version: ${engineVersion}`,
      `VS Code Version: ${vscode.version}`,
      `OS: ${os.platform()} ${os.release()} (${os.arch()})`,
      `Node: ${process.version}`,
      `Workspace Trusted: ${vscode.workspace.isTrusted}`,
      `Workspace Folders: ${vscode.workspace.workspaceFolders?.length ?? 0}`,
    ].join('\n');
    await vscode.env.clipboard.writeText(info);
    vscode.window.showInformationMessage('Copied Blackbox diagnostics to clipboard.');
  });

  const launcherView = vscode.window.createTreeView('blackbox.launcher', {
    treeDataProvider: {
      getTreeItem: (item: never) => item,
      getChildren: () => [],
    },
  });

  const launcherVisibility = launcherView.onDidChangeVisibility((e) => {
    if (e.visible) {
      BlackboxWebviewPanel.createOrShow(context, engine, output);
    }
  });

  context.subscriptions.push(
    output,
    statusItem,
    serializer,
    launcherView,
    launcherVisibility,
    openCanvas,
    backToCanvas,
    traceActiveFile,
    showLogs,
    restartEngine,
    copyDiagnostics
  );
}

export function deactivate(): void {
  BlackboxWebviewPanel.current?.dispose();
  engineClient?.dispose();
  engineClient = undefined;
}
