import * as vscode from 'vscode';
import { EngineClient } from './engineClient';
import { BlackboxWebviewPanel } from './webviewPanel';

let engineClient: EngineClient | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Blackbox Viewer');
  const engine = new EngineClient(context.extensionPath, (msg) => output.appendLine(msg));
  engineClient = engine;

  const openCanvas = vscode.commands.registerCommand('blackbox.openCanvas', () => {
    BlackboxWebviewPanel.createOrShow(context, engine, output);
  });

  context.subscriptions.push(output, openCanvas);
}

export function deactivate(): void {
  engineClient?.dispose();
  engineClient = undefined;
}
