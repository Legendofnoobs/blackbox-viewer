import * as fs from 'node:fs';
import * as path from 'node:path';
import type { GraphResult } from './protocol';

export interface ProjectIndexFileEntry {
  role: string;
  language: string;
  lines: number;
  symbols: string[];
  imports: string[];
  importedBy: string[];
  inCycle?: boolean;
  ruleViolations?: number;
  hotspotScore?: number;
}

export interface ProjectIndexRouteEntry {
  method: string;
  path: string;
  file: string;
  line: number;
  handler: string;
}

export interface ProjectIndex {
  schemaVersion: number;
  generatedAt: string;
  stats: {
    totalNodes: number;
    totalEdges: number;
    totalSymbols: number;
    healthScore?: number;
    ruleViolations?: number;
    cochangePairs?: number;
  };
  routes: ProjectIndexRouteEntry[];
  files: Record<string, ProjectIndexFileEntry>;
}

/**
 * Builds a compact, token-frugal JSON index suitable for coding agents to read
 * instead of scanning raw repository files.
 */
export function buildProjectIndex(graph: GraphResult): ProjectIndex {
  const importedByMap = new Map<string, Set<string>>();
  const resolvedImportsMap = new Map<string, Set<string>>();

  for (const e of graph.edges) {
    if (e.kind === 'cochange') {
      continue;
    }
    let impSet = resolvedImportsMap.get(e.source);
    if (!impSet) {
      impSet = new Set();
      resolvedImportsMap.set(e.source, impSet);
    }
    impSet.add(e.target);

    let revSet = importedByMap.get(e.target);
    if (!revSet) {
      revSet = new Set();
      importedByMap.set(e.target, revSet);
    }
    revSet.add(e.source);
  }

  const files: Record<string, ProjectIndexFileEntry> = {};
  for (const n of graph.nodes) {
    const rel = n.file.relativePath;
    const entry: ProjectIndexFileEntry = {
      role: n.file.category,
      language: n.file.language,
      lines: n.file.lineCount,
      symbols: n.symbols.slice(0, 40).map((s) => s.name),
      imports: Array.from(resolvedImportsMap.get(rel) ?? []).sort(),
      importedBy: Array.from(importedByMap.get(rel) ?? []).sort(),
    };
    if (n.inCycle) {
      entry.inCycle = true;
    }
    const rv = (n as unknown as { ruleViolationCount?: number }).ruleViolationCount ?? 0;
    if (rv > 0) {
      entry.ruleViolations = rv;
    }
    const hs = (n as unknown as { hotspotScore?: number }).hotspotScore ?? 0;
    if (hs > 0) {
      entry.hotspotScore = hs;
    }
    files[rel] = entry;
  }

  const routes: ProjectIndexRouteEntry[] = graph.routes.map((r) => ({
    method: r.method,
    path: r.rawPath,
    file: r.filePath,
    line: r.line,
    handler: r.handlerName,
  }));

  const statsObj = graph.stats as unknown as ProjectIndex['stats'];

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    stats: {
      totalNodes: graph.stats.totalNodes,
      totalEdges: graph.stats.totalEdges,
      totalSymbols: graph.stats.totalSymbols,
      ...(typeof statsObj.healthScore === 'number' ? { healthScore: statsObj.healthScore } : {}),
      ...(typeof statsObj.ruleViolations === 'number' ? { ruleViolations: statsObj.ruleViolations } : {}),
      ...(typeof statsObj.cochangePairs === 'number' ? { cochangePairs: statsObj.cochangePairs } : {}),
    },
    routes,
    files,
  };
}

/**
 * Atomically writes `.blackbox/project-index.json` inside `rootPath`.
 */
export async function writeProjectIndex(rootPath: string, graph: GraphResult): Promise<string | null> {
  if (!rootPath) {
    return null;
  }
  const index = buildProjectIndex(graph);
  const dir = path.join(rootPath, '.blackbox');
  const target = path.join(dir, 'project-index.json');
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(tmp, JSON.stringify(index, null, 2) + '\n', 'utf8');
  await fs.promises.rename(tmp, target);
  return target;
}
