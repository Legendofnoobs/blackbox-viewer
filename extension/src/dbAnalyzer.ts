import type { DbColumn, DbRelation, DbSchemaResult, DbSourceFile, DbTable } from './dbSchema';

export type DbDiagnosticKind =
  | 'missing-fk-index'
  | 'missing-pk'
  | 'orphan-table'
  | 'cascade-chain'
  | 'naming-mismatch'
  | 'wide-table'
  | 'pii-column'
  | 'missing-rls'
  | 'missing-tenant'
  | 'add-not-null-no-default'
  | 'index-not-concurrent'
  | 'alter-column-type'
  | 'destructive-drop';

export type DbDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface DbHealthPenalty {
  kind: string;
  label: string;
  count: number;
  penalty: number;
  cap: number;
}

export interface DbDiagnostic {
  id: string;
  kind: DbDiagnosticKind;
  severity: DbDiagnosticSeverity;
  table?: string;
  column?: string;
  sourcePath: string;
  line: number;
  message: string;
  fixSql?: string;
}

const PII_PATTERNS: Array<{ re: RegExp; category: string }> = [
  { re: /^(?:email|e_mail|user_email|contact_email)$/i, category: 'email' },
  { re: /(?:password|passwd|pwd|secret|api_?key|access_?token|refresh_?token|private_?key)/i, category: 'credential' },
  { re: /(?:ssn|social_security|national_id|tax_id|passport)/i, category: 'gov-id' },
  { re: /(?:credit_?card|card_?number|cvv|iban|routing_?number|bank_?account)/i, category: 'financial' },
  { re: /(?:phone|mobile|cell_?phone)/i, category: 'phone' },
  { re: /(?:ip_?address|last_?ip|client_?ip)/i, category: 'ip' },
  { re: /(?:date_?of_?birth|birth_?date|\bdob\b)/i, category: 'dob' },
  { re: /(?:street_?address|home_?address|postal_?code|zip_?code)/i, category: 'address' },
];

const TENANT_COLUMN_RE = /^(?:tenant_?id|org_?id|organization_?id|workspace_?id|account_?id)$/i;

export function detectPiiCategory(columnName: string): string | undefined {
  for (const { re, category } of PII_PATTERNS) {
    if (re.test(columnName)) {
      return category;
    }
  }
  return undefined;
}

function isSnakeCase(name: string): boolean {
  return name.includes('_') && name === name.toLowerCase();
}

function isCamelCase(name: string): boolean {
  return /^[a-z][a-zA-Z0-9]*$/.test(name) && /[A-Z]/.test(name);
}

function isIndexCoveringPrefix(table: DbTable, cols: string[]): boolean {
  if (cols.length === 0) {
    return true;
  }
  const lowerCols = cols.map((c) => c.toLowerCase());
  const pkLower = table.primaryKey.map((c) => c.toLowerCase());
  if (lowerCols.every((c, i) => pkLower[i] === c)) {
    return true;
  }
  return table.indexes.some((idx) => {
    const idxLower = idx.columns.map((c) => c.toLowerCase());
    return lowerCols.every((c, i) => idxLower[i] === c);
  });
}

function detectCascadeChains(relations: DbRelation[]): Set<string> {
  const cascadeOut = new Map<string, string[]>();
  for (const r of relations) {
    if (r.onDelete && /CASCADE/i.test(r.onDelete) && r.fromTable !== r.toTable) {
      const list = cascadeOut.get(r.toTable) ?? [];
      list.push(r.fromTable);
      cascadeOut.set(r.toTable, list);
    }
  }

  const risky = new Set<string>();
  const dfs = (table: string, depth: number, seen: Set<string>): number => {
    if (seen.has(table) || depth > 6) {
      return depth;
    }
    seen.add(table);
    let maxD = depth;
    for (const child of cascadeOut.get(table) ?? []) {
      const d = dfs(child, depth + 1, new Set(seen));
      if (d > maxD) {
        maxD = d;
      }
    }
    return maxD;
  };

  for (const table of cascadeOut.keys()) {
    if (dfs(table, 0, new Set()) >= 2) {
      risky.add(table);
    }
  }
  return risky;
}

export function lintSqlMigration(
  rawSql: string,
  sourcePath: string,
  dialect: string | null
): { diagnostics: DbDiagnostic[]; rollbackSql: string } {
  const diagnostics: DbDiagnostic[] = [];
  const rollbackLines: string[] = [];
  const cleaned = rawSql.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const lines = cleaned.split(/\r?\n/);
  const isPostgres = !dialect || dialect === 'postgresql' || dialect === 'postgres' || dialect === 'sql';

  const lineOf = (idx: number): number => {
    let n = 1;
    for (let i = 0; i < idx && i < cleaned.length; i++) {
      if (cleaned.charCodeAt(i) === 10) n++;
    }
    return n;
  };

  let m: RegExpExecArray | null;

  // ADD COLUMN ... NOT NULL without DEFAULT
  const addNotNullRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w]+)\s+([^;,\n]+)/gi;
  while ((m = addNotNullRe.exec(cleaned)) !== null) {
    const tbl = m[1].replace(/["'`]/g, '');
    const col = m[2].replace(/["'`]/g, '');
    const rest = m[3];
    if (/\bNOT\s+NULL\b/i.test(rest) && !/\bDEFAULT\b/i.test(rest)) {
      const line = lineOf(m.index);
      diagnostics.push({
        id: `add-not-null:${sourcePath}:${line}:${tbl}.${col}`,
        kind: 'add-not-null-no-default',
        severity: 'error',
        table: tbl.split('.').pop(),
        column: col,
        sourcePath,
        line,
        message: `Adding NOT NULL column "${col}" to "${tbl}" without a DEFAULT will fail on non-empty tables or rewrite the table.`,
        fixSql: `-- Step 1: add nullable or provide a DEFAULT\nALTER TABLE ${tbl} ADD COLUMN ${col} ${rest.replace(/\bNOT\s+NULL\b/i, '').trim()};`,
      });
    }
    rollbackLines.unshift(`ALTER TABLE ${tbl} DROP COLUMN IF EXISTS ${col};`);
  }

  // CREATE TABLE rollback stub
  const createTblRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)/gi;
  while ((m = createTblRe.exec(cleaned)) !== null) {
    const tbl = m[1].replace(/["'`]/g, '');
    rollbackLines.unshift(`DROP TABLE IF EXISTS ${tbl};`);
  }

  // CREATE INDEX without CONCURRENTLY (Postgres)
  const createIdxRe = /CREATE\s+(UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)\s+ON\s+(["'`\w.]+)/gi;
  while ((m = createIdxRe.exec(cleaned)) !== null) {
    const isUnique = Boolean(m[1]);
    const isConcurrent = Boolean(m[2]);
    const idxName = m[3].replace(/["'`]/g, '');
    const tbl = m[4].replace(/["'`]/g, '');
    if (isPostgres && !isConcurrent) {
      const line = lineOf(m.index);
      diagnostics.push({
        id: `idx-non-concurrent:${sourcePath}:${line}:${idxName}`,
        kind: 'index-not-concurrent',
        severity: 'warning',
        table: tbl.split('.').pop(),
        sourcePath,
        line,
        message: `CREATE ${isUnique ? 'UNIQUE ' : ''}INDEX "${idxName}" without CONCURRENTLY locks writes on "${tbl}" in PostgreSQL.`,
        fixSql: `CREATE ${isUnique ? 'UNIQUE ' : ''}INDEX CONCURRENTLY IF NOT EXISTS ${idxName} ON ${tbl} (...);`,
      });
    }
    rollbackLines.unshift(`DROP INDEX IF EXISTS ${idxName};`);
  }

  // ALTER COLUMN ... TYPE
  const alterTypeRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)\s+ALTER\s+(?:COLUMN\s+)?(["'`\w]+)\s+(?:SET\s+DATA\s+)?TYPE\s+([^;,\n]+)/gi;
  while ((m = alterTypeRe.exec(cleaned)) !== null) {
    const tbl = m[1].replace(/["'`]/g, '');
    const col = m[2].replace(/["'`]/g, '');
    const line = lineOf(m.index);
    diagnostics.push({
      id: `alter-type:${sourcePath}:${line}:${tbl}.${col}`,
      kind: 'alter-column-type',
      severity: 'warning',
      table: tbl.split('.').pop(),
      column: col,
      sourcePath,
      line,
      message: `Changing type of "${tbl}.${col}" acquires an exclusive lock and may rewrite the table.`,
    });
  }

  // Destructive DROP TABLE / DROP COLUMN
  const dropRe = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)|ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)\s+DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(["'`\w]+)/gi;
  while ((m = dropRe.exec(cleaned)) !== null) {
    const line = lineOf(m.index);
    if (m[1]) {
      const tbl = m[1].replace(/["'`]/g, '');
      diagnostics.push({
        id: `drop-table:${sourcePath}:${line}:${tbl}`,
        kind: 'destructive-drop',
        severity: 'error',
        table: tbl.split('.').pop(),
        sourcePath,
        line,
        message: `Destructive migration: DROP TABLE "${tbl}" permanently removes data.`,
      });
      rollbackLines.unshift(`-- Restore table ${tbl} from backup / previous migration`);
    } else if (m[2] && m[3] && !/^CONSTRAINT$/i.test(m[3])) {
      const tbl = m[2].replace(/["'`]/g, '');
      const col = m[3].replace(/["'`]/g, '');
      diagnostics.push({
        id: `drop-col:${sourcePath}:${line}:${tbl}.${col}`,
        kind: 'destructive-drop',
        severity: 'warning',
        table: tbl.split('.').pop(),
        column: col,
        sourcePath,
        line,
        message: `Destructive migration: dropping column "${tbl}.${col}" may break running code during deploy.`,
      });
      rollbackLines.unshift(`-- Restore column ${tbl}.${col} manually`);
    }
  }

  void lines;
  return {
    diagnostics,
    rollbackSql: rollbackLines.length > 0 ? rollbackLines.join('\n') : '-- No automatic rollback statements inferred.',
  };
}

export function analyzeDbSchema(
  tables: DbTable[],
  relations: DbRelation[],
  sources: DbSourceFile[],
  dialect: string | null,
  migrationSqlContents: Array<{ sourcePath: string; content: string }> = []
): { diagnostics: DbDiagnostic[]; healthScore: number; healthBreakdown: DbHealthPenalty[] } {
  const diagnostics: DbDiagnostic[] = [];
  const connected = new Set<string>();
  for (const r of relations) {
    connected.add(r.fromTable.toLowerCase());
    connected.add(r.toTable.toLowerCase());
  }

  const anyRls = tables.some((t) => t.rlsEnabled);
  const tenantTables = tables.filter((t) =>
    t.columns.some((c) => TENANT_COLUMN_RE.test(c.name))
  ).length;
  const checkTenant = tables.length >= 3 && tenantTables / tables.length >= 0.4;
  const cascadeRiskTables = detectCascadeChains(relations);

  let snakeCount = 0;
  let camelCount = 0;
  for (const t of tables) {
    for (const c of t.columns) {
      if (isSnakeCase(c.name)) snakeCount++;
      else if (isCamelCase(c.name)) camelCount++;
    }
  }
  const hasMixedNaming = snakeCount >= 3 && camelCount >= 3;
  const dominantStyle = snakeCount >= camelCount ? 'snake_case' : 'camelCase';

  for (const table of tables) {
    // Annotate PII columns
    for (const col of table.columns) {
      const pii = detectPiiCategory(col.name);
      if (pii) {
        (col as DbColumn & { piiCategory?: string }).piiCategory = pii;
        diagnostics.push({
          id: `pii:${table.name}.${col.name}`,
          kind: 'pii-column',
          severity: 'info',
          table: table.name,
          column: col.name,
          sourcePath: table.sourcePath,
          line: table.line,
          message: `Column "${table.name}.${col.name}" looks like sensitive PII (${pii}).`,
        });
      }
    }

    // Missing PK
    if (table.primaryKey.length === 0) {
      diagnostics.push({
        id: `missing-pk:${table.name}`,
        kind: 'missing-pk',
        severity: 'error',
        table: table.name,
        sourcePath: table.sourcePath,
        line: table.line,
        message: `Table "${table.name}" has no primary key.`,
      });
    }

    // Orphan table
    if (tables.length > 1 && !connected.has(table.name.toLowerCase())) {
      diagnostics.push({
        id: `orphan:${table.name}`,
        kind: 'orphan-table',
        severity: 'info',
        table: table.name,
        sourcePath: table.sourcePath,
        line: table.line,
        message: `Table "${table.name}" has no foreign key relationships.`,
      });
    }

    // Missing FK indexes
    const tableRels = relations.filter((r) => r.fromTable === table.name);
    for (const rel of tableRels) {
      if (!isIndexCoveringPrefix(table, rel.fromColumns)) {
        const idxName = `idx_${table.name.toLowerCase()}_${rel.fromColumns.join('_').toLowerCase()}`;
        const concurrent = dialect === 'postgresql' || dialect === 'postgres' ? 'CONCURRENTLY ' : '';
        diagnostics.push({
          id: `missing-fk-idx:${table.name}:${rel.fromColumns.join(',')}`,
          kind: 'missing-fk-index',
          severity: 'warning',
          table: table.name,
          column: rel.fromColumns[0],
          sourcePath: table.sourcePath,
          line: table.line,
          message: `Foreign key (${rel.fromColumns.join(', ')}) on "${table.name}" has no covering index.`,
          fixSql: `CREATE INDEX ${concurrent}${idxName} ON ${table.name} (${rel.fromColumns.join(', ')});`,
        });
      }
    }

    // Deep cascade chain
    if (cascadeRiskTables.has(table.name)) {
      diagnostics.push({
        id: `cascade-chain:${table.name}`,
        kind: 'cascade-chain',
        severity: 'warning',
        table: table.name,
        sourcePath: table.sourcePath,
        line: table.line,
        message: `Deleting from "${table.name}" triggers a multi-level ON DELETE CASCADE chain.`,
      });
    }

    // Wide table
    if (table.columns.length > 25) {
      diagnostics.push({
        id: `wide:${table.name}`,
        kind: 'wide-table',
        severity: 'info',
        table: table.name,
        sourcePath: table.sourcePath,
        line: table.line,
        message: `Table "${table.name}" is wide (${table.columns.length} columns).`,
      });
    }

    // Naming consistency
    if (hasMixedNaming) {
      const offStyle = table.columns.filter((c) =>
        dominantStyle === 'snake_case' ? isCamelCase(c.name) : isSnakeCase(c.name)
      );
      if (offStyle.length > 0 && offStyle.length < table.columns.length) {
        diagnostics.push({
          id: `naming:${table.name}`,
          kind: 'naming-mismatch',
          severity: 'info',
          table: table.name,
          column: offStyle[0].name,
          sourcePath: table.sourcePath,
          line: table.line,
          message: `Table "${table.name}" mixes camelCase and snake_case (dominant: ${dominantStyle}).`,
        });
      }
    }

    // Missing RLS when other tables enable it
    if (anyRls && !table.rlsEnabled) {
      diagnostics.push({
        id: `missing-rls:${table.name}`,
        kind: 'missing-rls',
        severity: 'warning',
        table: table.name,
        sourcePath: table.sourcePath,
        line: table.line,
        message: `Row-Level Security (RLS) is not enabled on "${table.name}" while other tables use RLS.`,
        fixSql: `ALTER TABLE ${table.name} ENABLE ROW LEVEL SECURITY;`,
      });
    }

    // Multi-tenant isolation
    if (
      checkTenant &&
      !table.columns.some((c) => TENANT_COLUMN_RE.test(c.name)) &&
      !/^(?:tenant|tenants|org|orgs|organization|organizations|workspace|workspaces)$/i.test(table.name)
    ) {
      diagnostics.push({
        id: `missing-tenant:${table.name}`,
        kind: 'missing-tenant',
        severity: 'warning',
        table: table.name,
        sourcePath: table.sourcePath,
        line: table.line,
        message: `Table "${table.name}" is missing a tenant/org isolation column (present on ${tenantTables}/${tables.length} tables).`,
      });
    }
  }

  // Migration safety linting
  for (const mig of migrationSqlContents) {
    const res = lintSqlMigration(mig.content, mig.sourcePath, dialect);
    diagnostics.push(...res.diagnostics);
  }

  void sources;

  // Score with per-category caps so large schemas or many historical migrations
  // cannot linearly crush the score to 0.
  const buckets = new Map<string, DbHealthPenalty>();
  const addCapped = (kind: string, label: string, amount: number, cap: number) => {
    const existing = buckets.get(kind);
    if (existing) {
      existing.count++;
      existing.penalty = Math.min(cap, existing.penalty + amount);
    } else {
      buckets.set(kind, { kind, label, count: 1, penalty: Math.min(cap, amount), cap });
    }
  };

  for (const d of diagnostics) {
    switch (d.kind) {
      case 'missing-pk':
        addCapped('missing-pk', 'Tables missing a primary key', 10, 25);
        break;
      case 'missing-fk-index':
        addCapped('missing-fk-index', 'Foreign keys without a covering index', 3, 20);
        break;
      case 'cascade-chain':
        addCapped('cascade-chain', 'Deep ON DELETE CASCADE chains', 4, 12);
        break;
      case 'missing-rls':
        addCapped('missing-rls', 'Tables without Row-Level Security (RLS)', 4, 16);
        break;
      case 'missing-tenant':
        addCapped('missing-tenant', 'Tables missing tenant/org isolation column', 3, 12);
        break;
      case 'add-not-null-no-default':
      case 'index-not-concurrent':
      case 'alter-column-type':
      case 'destructive-drop':
        // Historical migrations are advisory; cap combined penalty gently
        addCapped('migrations', 'Historical migration safety advisories', 1, 10);
        break;
      default:
        break;
    }
  }

  const healthBreakdown = Array.from(buckets.values()).sort((a, b) => b.penalty - a.penalty);
  const totalPenalty = healthBreakdown.reduce((sum, item) => sum + item.penalty, 0);
  const healthScore = Math.max(0, Math.min(100, 100 - totalPenalty));
  return { diagnostics, healthScore, healthBreakdown };
}
