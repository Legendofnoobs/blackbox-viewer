import type { DbRelation, DbSchemaResult, DbTable } from './types';

export interface JoinStep {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  relationId: string;
}

export interface JoinPathResult {
  tables: string[];
  steps: JoinStep[];
  sql: string;
  prisma: string;
  drizzle: string;
}

interface AdjEdge {
  nextTable: string;
  fromColumn: string;
  toColumn: string;
  relation: DbRelation;
}

export function findShortestJoinPath(
  schema: DbSchemaResult,
  startTable: string,
  endTable: string
): JoinPathResult | null {
  const startKey = startTable.toLowerCase();
  const endKey = endTable.toLowerCase();
  if (startKey === endKey) {
    return null;
  }

  const nameByKey = new Map(schema.tables.map((t) => [t.name.toLowerCase(), t.name]));
  const adj = new Map<string, AdjEdge[]>();

  const pushEdge = (from: string, to: string, fromCol: string, toCol: string, relation: DbRelation) => {
    const fk = from.toLowerCase();
    const list = adj.get(fk) ?? [];
    list.push({ nextTable: to, fromColumn: fromCol, toColumn: toCol, relation });
    adj.set(fk, list);
  };

  for (const r of schema.relations) {
    if (r.fromTable.toLowerCase() === r.toTable.toLowerCase()) {
      continue;
    }
    pushEdge(r.fromTable, r.toTable, r.fromColumns[0] ?? 'id', r.toColumns[0] ?? 'id', r);
    pushEdge(r.toTable, r.fromTable, r.toColumns[0] ?? 'id', r.fromColumns[0] ?? 'id', r);
  }

  const visited = new Set<string>([startKey]);
  const parent = new Map<string, { prevKey: string; step: JoinStep }>();
  const queue: string[] = [startKey];

  while (queue.length > 0) {
    const currKey = queue.shift()!;
    if (currKey === endKey) {
      break;
    }
    for (const edge of adj.get(currKey) ?? []) {
      const nk = edge.nextTable.toLowerCase();
      if (visited.has(nk)) continue;
      visited.add(nk);
      parent.set(nk, {
        prevKey: currKey,
        step: {
          fromTable: nameByKey.get(currKey) ?? currKey,
          fromColumn: edge.fromColumn,
          toTable: nameByKey.get(nk) ?? edge.nextTable,
          toColumn: edge.toColumn,
          relationId: edge.relation.id,
        },
      });
      queue.push(nk);
    }
  }

  if (!parent.has(endKey)) {
    return null;
  }

  const steps: JoinStep[] = [];
  let cursor = endKey;
  while (cursor !== startKey) {
    const entry = parent.get(cursor)!;
    steps.unshift(entry.step);
    cursor = entry.prevKey;
  }

  const tables = [steps[0].fromTable, ...steps.map((s) => s.toTable)];

  const sqlLines = [`SELECT *`, `FROM ${tables[0]}`];
  for (const s of steps) {
    sqlLines.push(`JOIN ${s.toTable} ON ${s.fromTable}.${s.fromColumn} = ${s.toTable}.${s.toColumn}`);
  }
  sqlLines.push(';');

  // Nested Prisma include snippet
  let prismaInner = 'true';
  for (let i = steps.length - 1; i >= 1; i--) {
    const field = steps[i].toTable.charAt(0).toLowerCase() + steps[i].toTable.slice(1);
    prismaInner = `{ include: { ${field}: ${prismaInner} } }`;
  }
  const firstField = steps[0].toTable.charAt(0).toLowerCase() + steps[0].toTable.slice(1);
  const rootPrisma = tables[0].charAt(0).toLowerCase() + tables[0].slice(1);
  const prisma = `await prisma.${rootPrisma}.findMany({\n  include: { ${firstField}: ${prismaInner} },\n});`;

  const drizzleLines = [`await db`, `  .select()`, `  .from(${tables[0]})`];
  for (const s of steps) {
    drizzleLines.push(`  .leftJoin(${s.toTable}, eq(${s.fromTable}.${s.fromColumn}, ${s.toTable}.${s.toColumn}))`);
  }
  drizzleLines.push(';');

  return {
    tables,
    steps,
    sql: sqlLines.join('\n'),
    prisma,
    drizzle: drizzleLines.join('\n'),
  };
}

export interface IndexCoverageResult {
  covered: boolean;
  indexLabel?: string;
  suggestionSql?: string;
}

export function checkIndexCoverage(
  table: DbTable,
  whereCols: string[],
  orderCol?: string,
  dialect: string | null = 'postgresql'
): IndexCoverageResult {
  const queryCols = [...whereCols];
  if (orderCol && !queryCols.includes(orderCol)) {
    queryCols.push(orderCol);
  }
  if (queryCols.length === 0) {
    return { covered: true };
  }

  const lowerQuery = queryCols.map((c) => c.toLowerCase());
  const candidates: Array<{ label: string; cols: string[] }> = [];
  if (table.primaryKey.length > 0) {
    candidates.push({ label: `PRIMARY KEY (${table.primaryKey.join(', ')})`, cols: table.primaryKey });
  }
  for (const idx of table.indexes) {
    const label = `${idx.unique ? 'UNIQUE ' : ''}INDEX ${idx.name ?? ''} (${idx.columns.join(', ')})`.replace(/\s+/g, ' ').trim();
    candidates.push({ label, cols: idx.columns });
  }

  for (const cand of candidates) {
    const candLower = cand.cols.map((c) => c.toLowerCase());
    // Leftmost prefix match for equality WHERE columns + optional ORDER BY column
    if (lowerQuery.every((c, i) => candLower[i] === c)) {
      return { covered: true, indexLabel: cand.label };
    }
  }

  const idxName = `idx_${table.name.toLowerCase()}_${queryCols.map((c) => c.toLowerCase()).join('_')}`;
  const concurrent = dialect === 'postgresql' || dialect === 'postgres' ? 'CONCURRENTLY ' : '';
  return {
    covered: false,
    suggestionSql: `CREATE INDEX ${concurrent}${idxName} ON ${table.name} (${queryCols.join(', ')});`,
  };
}
