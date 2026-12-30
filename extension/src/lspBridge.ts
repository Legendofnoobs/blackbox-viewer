import * as vscode from 'vscode';
import { isNoisePath, resolveWithinRoot, toRelativePosix } from './pathUtils';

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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

  const fullPath = resolveWithinRoot(rootPath, relativePath);
  if (!fullPath) {
    return empty;
  }
  const uri = vscode.Uri.file(fullPath);

  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(uri);
  } catch {
    return empty;
  }

  const lineIdx = Math.max(0, Math.min(line - 1, Math.max(0, doc.lineCount - 1)));
  const lineText = doc.lineAt(lineIdx).text;
  let colIdx = 0;
  if (symbolName) {
    const wordRe = new RegExp(`\\b${escapeRegExp(symbolName)}\\b`);
    const match = wordRe.exec(lineText);
    colIdx = match ? match.index : Math.max(0, lineText.indexOf(symbolName));
  }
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
      const range =
        'targetSelectionRange' in item && item.targetSelectionRange
          ? item.targetSelectionRange
          : 'targetRange' in item
            ? item.targetRange
            : item.range;
      if (targetUri.scheme !== 'file') {
        continue;
      }
      const rel = toRelativePosix(rootPath, targetUri.fsPath);
      if (!rel || isNoisePath(rel)) {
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

  const [defsRes, refsRes] = await Promise.allSettled([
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
  if (defsRes.status === 'fulfilled') {
    pushLocs(defsRes.value, 'definition');
  }
  if (refsRes.status === 'fulfilled') {
    pushLocs(refsRes.value, 'reference');
  }

  return { sourcePath: relativePath, sourceLine: line, symbolName, links };
}

export interface LspFallbackSymbol {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
}

/**
 * Fallback symbol extraction via VS Code's active LSP server for languages
 * without a bundled AST grammar.
 */
export async function executeDocumentSymbolFallback(
  uri: vscode.Uri
): Promise<LspFallbackSymbol[]> {
  try {
    const raw = await vscode.commands.executeCommand<
      (vscode.DocumentSymbol | vscode.SymbolInformation)[]
    >('vscode.executeDocumentSymbolProvider', uri);
    if (!raw || raw.length === 0) {
      return [];
    }
    const out: LspFallbackSymbol[] = [];
    const visit = (item: vscode.DocumentSymbol | vscode.SymbolInformation) => {
      if (out.length >= 120) {
        return;
      }
      if ('children' in item) {
        out.push({
          name: item.name,
          kind: vscode.SymbolKind[item.kind] ?? 'Symbol',
          startLine: item.range.start.line + 1,
          endLine: item.range.end.line + 1,
        });
        for (const ch of item.children) {
          visit(ch);
        }
      } else {
        out.push({
          name: item.name,
          kind: vscode.SymbolKind[item.kind] ?? 'Symbol',
          startLine: item.location.range.start.line + 1,
          endLine: item.location.range.end.line + 1,
        });
      }
    };
    for (const s of raw) {
      visit(s);
    }
    return out;
  } catch {
    return [];
  }
}
