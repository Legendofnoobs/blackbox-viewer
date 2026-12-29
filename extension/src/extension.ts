import * as vscode from 'vscode';
import { EngineClient } from './engineClient';
import { BlackboxWebviewPanel } from './webviewPanel';

let engineClient: EngineClient | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Blackbox Viewer');
  const engine = new EngineClient(context.extensionPath, (msg) => output.appendLine(msg));
  engineClient = engine;

  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  statusItem.command = 'blackbox.backToCanvas';
  statusItem.text = '$(graph) Blackbox Canvas';
  statusItem.tooltip = 'Return to Blackbox Canvas (Cmd/Ctrl+Alt+B)';
  statusItem.show();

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

  context.subscriptions.push(output, statusItem, openCanvas, backToCanvas, traceActiveFile);
}

export function deactivate(): void {
  BlackboxWebviewPanel.current?.dispose();
  engineClient?.dispose();
  engineClient = undefined;
}
