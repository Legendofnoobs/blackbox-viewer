import { execFile } from 'node:child_process';
import type { DbSchemaResult } from '../../engine/crates/bb-protocol/bindings/DbSchemaResult';

export interface LiveTableInfo {
  name: string;
  rowCount: number;
  sizeBytes?: number;
  columns: Array<{ name: string; type: string; nullable: boolean }>;
}

export interface LiveDriftEntry {
  table: string;
  status: 'missing-in-db' | 'extra-in-db' | 'drifted';
  missingColumns: string[];
  extraColumns: string[];
  typeMismatches: Array<{ column: string; schemaType: string; liveType: string }>;
}

export interface LiveDbIntrospectionResult {
  dialect: 'postgresql' | 'sqlite' | 'mysql';
  tables: LiveTableInfo[];
  drift: LiveDriftEntry[];
  error?: string;
}

export interface LivePreviewResult {
  table: string;
  columns: string[];
  rows: Record<string, unknown>[];
  error?: string;
}

const QUERY_TIMEOUT_MS = 5000;

function runCli(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: QUERY_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, env: env ?? process.env },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr || (err ? err.message : '') });
      }
    );
  });
}

export function detectConnectionDialect(connectionUrl: string): 'postgresql' | 'sqlite' | 'mysql' | null {
  const lower = connectionUrl.trim().toLowerCase();
  if (lower.startsWith('postgres://') || lower.startsWith('postgresql://')) return 'postgresql';
  if (lower.startsWith('mysql://')) return 'mysql';
  if (lower.startsWith('sqlite:') || lower.endsWith('.db') || lower.endsWith('.sqlite') || lower.endsWith('.sqlite3')) {
    return 'sqlite';
  }
  return null;
}

export function computeLiveDrift(schema: DbSchemaResult, liveTables: LiveTableInfo[]): LiveDriftEntry[] {
  const schemaMap = new Map(schema.tables.map((t) => [t.name.toLowerCase(), t]));
  const liveMap = new Map(liveTables.map((t) => [t.name.toLowerCase(), t]));
  const drift: LiveDriftEntry[] = [];

  for (const [key, st] of schemaMap.entries()) {
    const lt = liveMap.get(key);
    if (!lt) {
      drift.push({
        table: st.name,
        status: 'missing-in-db',
        missingColumns: st.columns.map((c) => c.name),
        extraColumns: [],
        typeMismatches: [],
      });
      continue;
    }
    const sCols = new Map(st.columns.map((c) => [c.name.toLowerCase(), c]));
    const lCols = new Map(lt.columns.map((c) => [c.name.toLowerCase(), c]));
    const missingColumns: string[] = [];
    const extraColumns: string[] = [];
    const typeMismatches: LiveDriftEntry['typeMismatches'] = [];

    for (const [ck, sc] of sCols.entries()) {
      const lc = lCols.get(ck);
      if (!lc) {
        missingColumns.push(sc.name);
      } else {
        const sNorm = sc.type.toLowerCase().replace(/\s+/g, '');
        const lNorm = lc.type.toLowerCase().replace(/\s+/g, '');
        if (sNorm !== lNorm && !lNorm.includes(sNorm) && !sNorm.includes(lNorm)) {
          typeMismatches.push({ column: sc.name, schemaType: sc.type, liveType: lc.type });
        }
      }
    }
    for (const [ck, lc] of lCols.entries()) {
      if (!sCols.has(ck)) {
        extraColumns.push(lc.name);
      }
    }
    if (missingColumns.length > 0 || extraColumns.length > 0 || typeMismatches.length > 0) {
      drift.push({ table: st.name, status: 'drifted', missingColumns, extraColumns, typeMismatches });
    }
  }

  for (const [key, lt] of liveMap.entries()) {
    if (!schemaMap.has(key)) {
      drift.push({
        table: lt.name,
        status: 'extra-in-db',
        missingColumns: [],
        extraColumns: lt.columns.map((c) => c.name),
        typeMismatches: [],
      });
    }
  }

  return drift.sort((a, b) => a.table.localeCompare(b.table));
}

export async function introspectLiveDb(
  connectionUrl: string,
  schema: DbSchemaResult
): Promise<LiveDbIntrospectionResult> {
  const dialect = detectConnectionDialect(connectionUrl);
  if (!dialect) {
    return {
      dialect: 'postgresql',
      tables: [],
      drift: [],
      error: 'Unsupported connection string. Use postgres://, mysql://, or a SQLite file path.',
    };
  }

  if (dialect === 'sqlite') {
    const filePath = connectionUrl.replace(/^sqlite:(\/\/)?/i, '').trim();
    const listRes = await runCli('sqlite3', ['-readonly', '-json', filePath, `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`]);
    if (!listRes.ok) {
      return { dialect, tables: [], drift: [], error: listRes.stderr || 'sqlite3 CLI failed or is not installed.' };
    }
    let names: Array<{ name: string }> = [];
    try {
      names = JSON.parse(listRes.stdout || '[]') as Array<{ name: string }>;
    } catch {
      return { dialect, tables: [], drift: [], error: 'Failed to parse sqlite3 JSON output.' };
    }
    const tables: LiveTableInfo[] = [];
    for (const { name } of names.slice(0, 120)) {
      const safe = name.replace(/"/g, '""');
      const [infoRes, countRes] = await Promise.all([
        runCli('sqlite3', ['-readonly', '-json', filePath, `PRAGMA table_info("${safe}");`]),
        runCli('sqlite3', ['-readonly', '-json', filePath, `SELECT COUNT(*) AS cnt FROM "${safe}";`]),
      ]);
      let cols: LiveTableInfo['columns'] = [];
      if (infoRes.ok) {
        try {
          cols = (JSON.parse(infoRes.stdout || '[]') as Array<{ name: string; type: string; notnull: number }>).map(
            (c) => ({
              name: c.name,
              type: c.type || 'unknown',
              nullable: c.notnull === 0,
            })
          );
        } catch {
          cols = [];
        }
      }
      let rowCount = 0;
      if (countRes.ok) {
        try {
          rowCount = Number((JSON.parse(countRes.stdout || '[]') as Array<{ cnt: number }>)[0]?.cnt ?? 0);
        } catch {
          rowCount = 0;
        }
      }
      tables.push({ name, rowCount, columns: cols });
    }
    return { dialect, tables, drift: computeLiveDrift(schema, tables) };
  }

  if (dialect === 'postgresql') {
    const sql = `
      WITH tbls AS (
        SELECT c.relname AS name,
               COALESCE(s.n_live_tup, 0)::bigint AS row_count,
               pg_total_relation_size(c.oid)::bigint AS size_bytes
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
        WHERE n.nspname = 'public' AND c.relkind = 'r'
      ),
      cols AS (
        SELECT table_name,
               json_agg(json_build_object('name', column_name, 'type', data_type, 'nullable', is_nullable = 'YES') ORDER BY ordinal_position) AS columns
        FROM information_schema.columns
        WHERE table_schema = 'public'
        GROUP BY table_name
      )
      SELECT COALESCE(json_agg(json_build_object('name', t.name, 'rowCount', t.row_count, 'sizeBytes', t.size_bytes, 'columns', COALESCE(c.columns, '[]'::json)) ORDER BY t.name), '[]'::json)
      FROM tbls t LEFT JOIN cols c ON c.table_name = t.name;
    `;
    const res = await runCli('psql', [connectionUrl, '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', `BEGIN READ ONLY; ${sql} COMMIT;`]);
    if (!res.ok) {
      return { dialect, tables: [], drift: [], error: res.stderr || 'psql CLI failed or is not installed.' };
    }
    try {
      const jsonLine = res.stdout.trim().split('\n').find((l) => l.trim().startsWith('[') || l.trim().startsWith('{')) ?? '[]';
      const tables = JSON.parse(jsonLine) as LiveTableInfo[];
      return { dialect, tables, drift: computeLiveDrift(schema, tables) };
    } catch {
      return { dialect, tables: [], drift: [], error: 'Failed to parse psql JSON output.' };
    }
  }

  return {
    dialect,
    tables: [],
    drift: [],
    error: 'MySQL live CLI introspection requires mysql client; configure a PostgreSQL or SQLite connection.',
  };
}

export async function previewLiveTableRows(
  connectionUrl: string,
  tableName: string
): Promise<LivePreviewResult> {
  const dialect = detectConnectionDialect(connectionUrl);
  const safeIdent = tableName.replace(/[^a-zA-Z0-9_]/g, '');
  if (!safeIdent || !dialect) {
    return { table: tableName, columns: [], rows: [], error: 'Invalid table name or connection.' };
  }

  if (dialect === 'sqlite') {
    const filePath = connectionUrl.replace(/^sqlite:(\/\/)?/i, '').trim();
    const res = await runCli('sqlite3', ['-readonly', '-json', filePath, `SELECT * FROM "${safeIdent}" LIMIT 20;`]);
    if (!res.ok) {
      return { table: tableName, columns: [], rows: [], error: res.stderr || 'sqlite3 query failed.' };
    }
    try {
      const rows = JSON.parse(res.stdout || '[]') as Record<string, unknown>[];
      const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
      return { table: tableName, columns, rows };
    } catch {
      return { table: tableName, columns: [], rows: [], error: 'Failed to parse row preview.' };
    }
  }

  if (dialect === 'postgresql') {
    const sql = `SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT * FROM "${safeIdent}" LIMIT 20) t;`;
    const res = await runCli('psql', [connectionUrl, '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', `BEGIN READ ONLY; ${sql} COMMIT;`]);
    if (!res.ok) {
      return { table: tableName, columns: [], rows: [], error: res.stderr || 'psql query failed.' };
    }
    try {
      const jsonLine = res.stdout.trim().split('\n').find((l) => l.trim().startsWith('[')) ?? '[]';
      const rows = JSON.parse(jsonLine) as Record<string, unknown>[];
      const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
      return { table: tableName, columns, rows };
    } catch {
      return { table: tableName, columns: [], rows: [], error: 'Failed to parse row preview.' };
    }
  }

  return { table: tableName, columns: [], rows: [], error: 'Row preview supports PostgreSQL and SQLite.' };
}
