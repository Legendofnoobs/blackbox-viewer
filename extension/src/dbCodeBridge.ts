import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DbSchemaResult } from './dbSchema';
import { resolveWithinRoot } from './pathUtils';

export interface TableCodeUsage {
  relativePath: string;
  lines: number[];
  accessKind: 'read' | 'write' | 'both' | 'schema';
}

export interface DbBlastRadiusResult {
  table: string;
  column?: string;
  dependentTables: Array<{ table: string; viaColumn: string; onDelete?: string; depth: number }>;
  affectedFiles: TableCodeUsage[];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectAccessKind(line: string, schemaFile: boolean): 'read' | 'write' | 'both' | 'schema' {
  if (schemaFile) {
    return 'schema';
  }
  const isRead = /\b(?:SELECT|FROM|JOIN|findMany|findUnique|findFirst|count|aggregate|groupBy|getRepository|findOne|find)\b/i.test(line);
  const isWrite = /\b(?:INSERT|INTO|UPDATE|DELETE|create|createMany|update|updateMany|upsert|delete|deleteMany|save|remove|insert)\b/i.test(line);
  if (isRead && isWrite) return 'both';
  if (isWrite) return 'write';
  if (isRead) return 'read';
  return 'read';
}

function mergeAccess(a: TableCodeUsage['accessKind'], b: TableCodeUsage['accessKind']): TableCodeUsage['accessKind'] {
  if (a === b) return a;
  if (a === 'schema') return b;
  if (b === 'schema') return a;
  return 'both';
}

export function findTableCodeUsages(
  rootPath: string,
  schema: DbSchemaResult,
  tableName: string,
  candidatePaths: string[]
): TableCodeUsage[] {
  const table = schema.tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase());
  const sourcePaths = new Set(schema.sources.map((s) => s.relativePath));
  const targetName = table?.name ?? tableName;
  const escaped = escapeRegExp(targetName);
  const lower = escapeRegExp(targetName.charAt(0).toLowerCase() + targetName.slice(1));

  // Match SQL clauses, Prisma client calls, ORM class references, and Drizzle table symbols
  const patterns = [
    new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+["'\`\\[]?(?:\\w+\\.)?${escaped}["'\`\\]]?\\b`, 'i'),
    new RegExp(`\\b(?:prisma|tx|db)\\.${lower}\\b`),
    new RegExp(`\\b${escaped}\\.(?:findMany|findUnique|findFirst|findOne|find|create|update|upsert|delete|destroy|count|query|init)\\b`),
    new RegExp(`\\bgetRepository\\(\\s*${escaped}\\s*\\)`),
    new RegExp(`\\b(?:from|into|update)\\(\\s*${lower}s?\\s*\\)`),
  ];

  const usages: TableCodeUsage[] = [];
  for (const rel of candidatePaths.slice(0, 500)) {
    const full = resolveWithinRoot(rootPath, rel);
    if (!full) continue;
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const content = fs.readFileSync(full, 'utf8');
      const lines = content.split(/\r?\n/);
      const matchedLines: number[] = [];
      let accessKind: TableCodeUsage['accessKind'] = sourcePaths.has(rel) ? 'schema' : 'read';
      let hit = false;

      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        if (patterns.some((re) => re.test(ln))) {
          hit = true;
          if (matchedLines.length < 12) {
            matchedLines.push(i + 1);
          }
          accessKind = mergeAccess(accessKind, detectAccessKind(ln, sourcePaths.has(rel)));
        }
      }

      if (hit) {
        usages.push({ relativePath: rel, lines: matchedLines, accessKind });
      }
    } catch {
      // Ignore unreadable files
    }
  }

  // Always include the defining schema file at the top if present
  if (table && !usages.some((u) => u.relativePath === table.sourcePath)) {
    usages.unshift({
      relativePath: table.sourcePath,
      lines: [table.line],
      accessKind: 'schema',
    });
  }

  return usages.sort((a, b) => {
    if (a.accessKind === 'schema' && b.accessKind !== 'schema') return 1;
    if (b.accessKind === 'schema' && a.accessKind !== 'schema') return -1;
    return a.relativePath.localeCompare(b.relativePath);
  });
}

export function computeDbBlastRadius(
  rootPath: string,
  schema: DbSchemaResult,
  tableName: string,
  candidatePaths: string[],
  columnName?: string
): DbBlastRadiusResult {
  const dependentTables: DbBlastRadiusResult['dependentTables'] = [];
  const visited = new Set<string>([tableName.toLowerCase()]);
  const queue: Array<{ name: string; depth: number }> = [{ name: tableName, depth: 0 }];

  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const rel of schema.relations) {
      if (rel.toTable.toLowerCase() !== curr.name.toLowerCase()) {
        continue;
      }
      if (curr.depth === 0 && columnName) {
        const touchesCol = rel.toColumns.some((c) => c.toLowerCase() === columnName.toLowerCase());
        if (!touchesCol) continue;
      }
      const nextKey = rel.fromTable.toLowerCase();
      if (visited.has(nextKey)) continue;
      visited.add(nextKey);
      dependentTables.push({
        table: rel.fromTable,
        viaColumn: rel.fromColumns.join(', '),
        onDelete: rel.onDelete,
        depth: curr.depth + 1,
      });
      if (curr.depth + 1 < 4) {
        queue.push({ name: rel.fromTable, depth: curr.depth + 1 });
      }
    }
  }

  const allTables = [tableName, ...dependentTables.map((d) => d.table)];
  const merged = new Map<string, TableCodeUsage>();
  for (const tbl of allTables) {
    for (const u of findTableCodeUsages(rootPath, schema, tbl, candidatePaths)) {
      const existing = merged.get(u.relativePath);
      if (!existing) {
        merged.set(u.relativePath, { ...u });
      } else {
        existing.accessKind = mergeAccess(existing.accessKind, u.accessKind);
        for (const ln of u.lines) {
          if (!existing.lines.includes(ln) && existing.lines.length < 12) {
            existing.lines.push(ln);
          }
        }
      }
    }
  }

  void path;
  return {
    table: tableName,
    column: columnName,
    dependentTables,
    affectedFiles: Array.from(merged.values()),
  };
}
