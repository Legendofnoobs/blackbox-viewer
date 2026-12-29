import * as path from 'node:path';
import * as vscode from 'vscode';

export interface LspSymbolLink {
  targetPath: string;
  targetLine: number;
  kind: 'definition' | 'reference';
}

export interface LspLinksResult {
  sourcePath: string;
  sourceLine: number;
  symbolName: string;
  links: LspSymbolLink[];
}

function toRelativePosix(rootPath: string, fsPath: string): string | null {
  const rel = path.relative(rootPath, fsPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  const lower = rel.toLowerCase();
  if (
    lower.includes('node_modules') ||
    lower.startsWith('target/') ||
    lower.includes('/target/') ||
    lower.startsWith('dist/') ||
    lower.includes('/dist/')
  ) {
    return null;
  }
  return rel.split(path.sep).join('/');
}

/**
 * Reuses VS Code's built-in language servers to resolve exact cross-file
 * definitions and references for a symbol — zero extra LSP binaries needed.
 */
export async function resolveSymbolLinks(
  rootPath: string,
  relativePath: string,
  line: number,
  symbolName: string
): Promise<LspLinksResult> {
  const empty: LspLinksResult = {
    sourcePath: relativePath,
    sourceLine: line,
    symbolName,
    links: [],
  };
  if (!rootPath || !relativePath) {
    return empty;
  }

  const fullPath = path.join(rootPath, relativePath);
  const uri = vscode.Uri.file(fullPath);

  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(uri);
  } catch {
    return empty;
  }

  const lineIdx = Math.max(0, Math.min(line - 1, Math.max(0, doc.lineCount - 1)));
  const lineText = doc.lineAt(lineIdx).text;
  const colIdx = symbolName ? Math.max(0, lineText.indexOf(symbolName)) : 0;
  const pos = new vscode.Position(lineIdx, colIdx);

  const seen = new Set<string>();
  const links: LspSymbolLink[] = [];

  const pushLocs = (
    items: (vscode.Location | vscode.LocationLink)[] | undefined,
    kind: 'definition' | 'reference'
  ) => {
    if (!items) {
      return;
    }
    for (const item of items) {
      if (links.length >= 40) {
        return;
      }
      const targetUri = 'targetUri' in item ? item.targetUri : item.uri;
      const range = 'targetRange' in item ? item.targetRange : item.range;
      if (targetUri.scheme !== 'file') {
        continue;
      }
      const rel = toRelativePosix(rootPath, targetUri.fsPath);
      if (!rel) {
        continue;
      }
      const targetLine = range.start.line + 1;
      if (rel === relativePath && targetLine === line) {
        continue;
      }
      const key = `${kind}:${rel}:${targetLine}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      links.push({ targetPath: rel, targetLine, kind });
    }
  };

  try {
    const [defs, refs] = await Promise.all([
      vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
        'vscode.executeDefinitionProvider',
        uri,
        pos
      ),
      vscode.commands.executeCommand<vscode.Location[]>(
        'vscode.executeReferenceProvider',
        uri,
        pos
      ),
    ]);
    pushLocs(defs, 'definition');
    pushLocs(refs, 'reference');
  } catch {
    // Gracefully return empty when no language server is active for this file
  }

  return { sourcePath: relativePath, sourceLine: line, symbolName, links };
}
