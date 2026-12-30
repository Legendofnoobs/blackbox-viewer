import * as fs from 'node:fs';
import * as path from 'node:path';
import { isNoisePath, toRelativePosix } from './pathUtils';
import { analyzeDbSchema, lintSqlMigration, type DbDiagnostic, type DbHealthPenalty } from './dbAnalyzer';

export type { DbDiagnostic, DbDiagnosticKind, DbDiagnosticSeverity, DbHealthPenalty } from './dbAnalyzer';

export interface DbPolicy {
  name: string;
  command?: string;
  using?: string;
}

export interface DbColumn {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  defaultValue?: string;
  piiCategory?: string;
  foreignKey?: {
    table: string;
    column: string;
    onDelete?: string;
  };
}

export interface DbIndex {
  name?: string;
  columns: string[];
  unique: boolean;
}

export interface DbTable {
  name: string;
  sourcePath: string;
  line: number;
  columns: DbColumn[];
  primaryKey: string[];
  indexes: DbIndex[];
  comment?: string;
  schemaNamespace?: string;
  isJoinTable?: boolean;
  rlsEnabled?: boolean;
  policies?: DbPolicy[];
}

export interface DbRelation {
  id: string;
  name?: string;
  fromTable: string;
  fromColumns: string[];
  toTable: string;
  toColumns: string[];
  cardinality: '1:1' | '1:N' | 'N:1';
  onDelete?: string;
  sourcePath: string;
  line: number;
}

export interface DbEnum {
  name: string;
  values: string[];
  sourcePath: string;
  line: number;
}

export type DbSourceKind =
  | 'prisma'
  | 'sql'
  | 'drizzle'
  | 'typeorm'
  | 'mongoose'
  | 'sequelize'
  | 'sqlalchemy'
  | 'django'
  | 'activerecord'
  | 'diesel'
  | 'gorm';

export interface DbSourceFile {
  relativePath: string;
  kind: DbSourceKind;
  isMigration: boolean;
}

export interface DbMigrationStep {
  index: number;
  relativePath: string;
  label: string;
  addedTables: string[];
  droppedTables: string[];
  modifiedTables: string[];
  rollbackSql: string;
  snapshot: DbSchemaResult;
}

export interface DbSchemaResult {
  rootPath: string;
  dialect: string | null;
  sources: DbSourceFile[];
  tables: DbTable[];
  relations: DbRelation[];
  enums: DbEnum[];
  warnings: string[];
  scanDurationMs: number;
  healthScore?: number;
  healthBreakdown?: DbHealthPenalty[];
  diagnostics?: DbDiagnostic[];
  migrationCount?: number;
}

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SOURCES = 250;
const EXTRA_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
]);

function isMigrationPath(rel: string): boolean {
  const lower = rel.toLowerCase();
  return lower.includes('/migrations/') || lower.startsWith('migrations/') || lower.includes('migration');
}

function isLikelySeedSql(rel: string): boolean {
  const base = path.posix.basename(rel).toLowerCase();
  return base === 'seed.sql' || base.startsWith('seed_') || base.startsWith('seed-') || base.includes('/seeds/');
}

function discoverDbFiles(rootPath: string): DbSourceFile[] {
  const results: DbSourceFile[] = [];

  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || results.length >= MAX_SOURCES) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= MAX_SOURCES) {
        break;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXTRA_IGNORED_DIRS.has(entry.name)) {
          continue;
        }
        const rel = toRelativePosix(rootPath, fullPath);
        if (rel && isNoisePath(rel)) {
          continue;
        }
        walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const rel = toRelativePosix(rootPath, fullPath);
      if (!rel || isNoisePath(rel)) {
        continue;
      }
      const lower = entry.name.toLowerCase();
      const lowerRel = rel.toLowerCase();
      if (lower.endsWith('.prisma')) {
        results.push({ relativePath: rel, kind: 'prisma', isMigration: false });
      } else if (lower.endsWith('.sql') && !isLikelySeedSql(rel)) {
        results.push({ relativePath: rel, kind: 'sql', isMigration: isMigrationPath(rel) });
      } else if (
        lower === 'schema.rb' ||
        (lower.endsWith('.rb') && (lowerRel.includes('/db/') || lowerRel.includes('migrate')))
      ) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            const snippet = fs.readFileSync(fullPath, 'utf8');
            if (/\bcreate_table\s+['":]/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'activerecord', isMigration: isMigrationPath(rel) });
            }
          }
        } catch {
          // Ignore unreadable files
        }
      } else if (
        lower.endsWith('.py') &&
        !lower.startsWith('test_') &&
        !lower.endsWith('_test.py') &&
        (lower.includes('model') || lower.includes('schema') || lowerRel.includes('/db/') || lowerRel.includes('/models/'))
      ) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            const snippet = fs.readFileSync(fullPath, 'utf8');
            if (/\(\s*models\.Model\s*\)/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'django', isMigration: isMigrationPath(rel) });
            } else if (/\b__tablename__\s*=/.test(snippet) || /\b(?:mapped_column|Column)\s*\(/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'sqlalchemy', isMigration: isMigrationPath(rel) });
            }
          }
        } catch {
          // Ignore unreadable files
        }
      } else if (
        lower.endsWith('.rs') &&
        (lower.includes('schema') || lower.includes('model') || lowerRel.includes('/db/'))
      ) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            const snippet = fs.readFileSync(fullPath, 'utf8');
            if (/\btable!\s*\{/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'diesel', isMigration: false });
            }
          }
        } catch {
          // Ignore unreadable files
        }
      } else if (
        lower.endsWith('.go') &&
        !lower.endsWith('_test.go') &&
        (lower.includes('model') || lower.includes('schema') || lower.includes('entit') || lowerRel.includes('/models/') || lowerRel.includes('/db/'))
      ) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            const snippet = fs.readFileSync(fullPath, 'utf8');
            if (/`[^`]*\bgorm:"/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'gorm', isMigration: false });
            }
          }
        } catch {
          // Ignore unreadable files
        }
      } else if (
        (lower.endsWith('.ts') || lower.endsWith('.js') || lower.endsWith('.mts') || lower.endsWith('.mjs')) &&
        !lower.endsWith('.d.ts') &&
        !lower.endsWith('.test.ts') &&
        !lower.endsWith('.spec.ts') &&
        (lower.includes('schema') ||
          lower.includes('table') ||
          lower.includes('model') ||
          lower.includes('entit') ||
          lowerRel.includes('/db/') ||
          lowerRel.includes('/models/') ||
          lowerRel.includes('/entities/'))
      ) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            const snippet = fs.readFileSync(fullPath, 'utf8');
            if (/\b(?:pgTable|mysqlTable|sqliteTable)\s*\(/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'drizzle', isMigration: isMigrationPath(rel) });
            } else if (/@Entity\s*\(/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'typeorm', isMigration: isMigrationPath(rel) });
            } else if (/\bnew\s+(?:mongoose\.)?Schema\s*\(|\bmongoose\.Schema\s*\(/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'mongoose', isMigration: false });
            } else if (/\bsequelize\.define\s*\(|\bextends\s+Model\b[\s\S]*?\.init\s*\(/.test(snippet)) {
              results.push({ relativePath: rel, kind: 'sequelize', isMigration: isMigrationPath(rel) });
            }
          }
        } catch {
          // Ignore unreadable files
        }
      }
    }
  };

  walk(rootPath, 0);
  // Apply non-migration schemas first, then migrations in chronological/lexical order
  results.sort((a, b) => {
    if (a.isMigration !== b.isMigration) {
      return a.isMigration ? 1 : -1;
    }
    return a.relativePath.localeCompare(b.relativePath);
  });
  return results;
}

function unquoteIdent(raw: string): string {
  const trimmed = raw.trim().replace(/^["'`\[]|["'`\]]$/g, '');
  const parts = trimmed.split('.');
  const last = parts[parts.length - 1] ?? trimmed;
  return last.replace(/^["'`\[]|["'`\]]$/g, '');
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') {
      depth++;
      current += ch;
    } else if (ch === ')' || ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ',' && depth === 0) {
      if (current.trim()) {
        parts.push(current.trim());
      }
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
    }
  }
  return line;
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, '');
}

function ensureTable(tables: Map<string, DbTable>, name: string, sourcePath: string, line: number): DbTable {
  const key = name.toLowerCase();
  const existing = tables.get(key);
  if (existing) {
    return existing;
  }
  const table: DbTable = {
    name,
    sourcePath,
    line,
    columns: [],
    primaryKey: [],
    indexes: [],
  };
  tables.set(key, table);
  return table;
}

function addRelationUnique(relations: DbRelation[], rel: DbRelation): void {
  const signature = `${rel.fromTable.toLowerCase()}(${rel.fromColumns.join(',').toLowerCase()})->${rel.toTable.toLowerCase()}(${rel.toColumns.join(',').toLowerCase()})`;
  if (relations.some((r) => r.id === signature)) {
    return;
  }
  relations.push({ ...rel, id: signature });
}

function parseSqlColumnDef(
  rawDef: string,
  table: DbTable,
  sourcePath: string,
  line: number,
  relations: DbRelation[]
): void {
  const def = rawDef.trim();
  if (!def) {
    return;
  }

  // Table-level constraints
  const constraintPrefix = /^(?:CONSTRAINT\s+["'`\w.]+\s+)?/i;
  const pkMatch = def.match(new RegExp(`${constraintPrefix.source}PRIMARY\\s+KEY\\s*\\(([^)]+)\\)`, 'i'));
  if (pkMatch) {
    const cols = splitTopLevelCommas(pkMatch[1]).map(unquoteIdent);
    for (const c of cols) {
      if (!table.primaryKey.includes(c)) {
        table.primaryKey.push(c);
      }
      const colObj = table.columns.find((col) => col.name.toLowerCase() === c.toLowerCase());
      if (colObj) {
        colObj.primaryKey = true;
        colObj.nullable = false;
      }
    }
    return;
  }

  const uniqMatch = def.match(new RegExp(`${constraintPrefix.source}UNIQUE\\s*(?:INDEX|KEY)?\\s*(?:["'\`\\w]+\\s*)?\\(([^)]+)\\)`, 'i'));
  if (uniqMatch) {
    const cols = splitTopLevelCommas(uniqMatch[1]).map(unquoteIdent);
    table.indexes.push({ columns: cols, unique: true });
    if (cols.length === 1) {
      const colObj = table.columns.find((col) => col.name.toLowerCase() === cols[0].toLowerCase());
      if (colObj) {
        colObj.unique = true;
      }
    }
    return;
  }

  const fkMatch = def.match(
    new RegExp(
      `${constraintPrefix.source}FOREIGN\\s+KEY\\s*\\(([^)]+)\\)\\s*REFERENCES\\s+(["'\`\\w.]+)\\s*(?:\\(([^)]+)\\))?(?:\\s+ON\\s+DELETE\\s+(CASCADE|SET\\s+NULL|SET\\s+DEFAULT|RESTRICT|NO\\s+ACTION))?`,
      'i'
    )
  );
  if (fkMatch) {
    const fromCols = splitTopLevelCommas(fkMatch[1]).map(unquoteIdent);
    const toTable = unquoteIdent(fkMatch[2]);
    const toCols = fkMatch[3] ? splitTopLevelCommas(fkMatch[3]).map(unquoteIdent) : ['id'];
    const onDelete = fkMatch[4]?.replace(/\s+/g, ' ').toUpperCase();
    for (let i = 0; i < fromCols.length; i++) {
      const colObj = table.columns.find((c) => c.name.toLowerCase() === fromCols[i].toLowerCase());
      if (colObj) {
        colObj.foreignKey = {
          table: toTable,
          column: toCols[i] ?? toCols[0] ?? 'id',
          onDelete,
        };
      }
    }
    addRelationUnique(relations, {
      id: '',
      fromTable: table.name,
      fromColumns: fromCols,
      toTable,
      toColumns: toCols,
      cardinality: 'N:1',
      onDelete,
      sourcePath,
      line,
    });
    return;
  }

  if (/^(?:CHECK|CONSTRAINT|INDEX|KEY|FULLTEXT|SPATIAL|EXCLUDE)\b/i.test(def)) {
    return;
  }

  // Regular column definition: <name> <type...> [constraints...]
  const colNameMatch = def.match(/^("[^"]+"|`[^`]+`|\[[^\]]+\]|[^\s(]+)\s+([\s\S]+)$/);
  if (!colNameMatch) {
    return;
  }
  const colName = unquoteIdent(colNameMatch[1]);
  const rest = colNameMatch[2].trim();

  // Extract type up to first SQL column constraint keyword
  const typeEndMatch = rest.match(
    /\s+(?:NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|DEFAULT|REFERENCES|CHECK|CONSTRAINT|AUTO_INCREMENT|AUTOINCREMENT|GENERATED|COLLATE|COMMENT)\b/i
  );
  const rawType = (typeEndMatch ? rest.slice(0, typeEndMatch.index) : rest).trim();
  const colType = rawType.replace(/\s+/g, ' ');

  const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
  const isUnique = /\bUNIQUE\b/i.test(rest);
  const isNotNull = /\bNOT\s+NULL\b/i.test(rest) || isPk;
  const defaultMatch = rest.match(/\bDEFAULT\s+('(?:''|[^'])*'|\([^)]*\)|[^\s,]+)/i);
  const inlineRefMatch = rest.match(
    /\bREFERENCES\s+(["'`\w.]+)\s*(?:\(([^)]+)\))?(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION))?/i
  );

  let foreignKey: DbColumn['foreignKey'];
  if (inlineRefMatch) {
    const toTable = unquoteIdent(inlineRefMatch[1]);
    const toCols = inlineRefMatch[2] ? splitTopLevelCommas(inlineRefMatch[2]).map(unquoteIdent) : ['id'];
    const onDelete = inlineRefMatch[3]?.replace(/\s+/g, ' ').toUpperCase();
    foreignKey = {
      table: toTable,
      column: toCols[0] ?? 'id',
      onDelete,
    };
    addRelationUnique(relations, {
      id: '',
      fromTable: table.name,
      fromColumns: [colName],
      toTable,
      toColumns: toCols,
      cardinality: isUnique ? '1:1' : 'N:1',
      onDelete,
      sourcePath,
      line,
    });
  }

  const existingIdx = table.columns.findIndex((c) => c.name.toLowerCase() === colName.toLowerCase());
  const nextCol: DbColumn = {
    name: colName,
    type: colType || 'unknown',
    nullable: !isNotNull,
    primaryKey: isPk,
    unique: isUnique,
    defaultValue: defaultMatch?.[1],
    foreignKey,
  };
  if (existingIdx >= 0) {
    table.columns[existingIdx] = nextCol;
  } else {
    table.columns.push(nextCol);
  }
  if (isPk && !table.primaryKey.includes(colName)) {
    table.primaryKey.push(colName);
  }
}

export function detectSqlDialect(rawSql: string): string {
  const s = stripSqlComments(rawSql);
  if (/\bENGINE\s*=\s*MergeTree\b|\bLowCardinality\s*\(/i.test(s)) {
    return 'clickhouse';
  }
  if (/\bNVARCHAR\s*\(|\bDATETIME2\b|\bIDENTITY\s*\(\s*\d|\b\[dbo\]\./i.test(s)) {
    return 'sqlserver';
  }
  if (/\bVARCHAR2\s*\(|\bNUMBER\s*\(\d/i.test(s)) {
    return 'oracle';
  }
  if (/\bAUTO_INCREMENT\b|\bENGINE\s*=\s*(?:InnoDB|MyISAM)\b|\bUNSIGNED\b/i.test(s)) {
    return 'mysql';
  }
  if (/\bAUTOINCREMENT\b|\bPRAGMA\s+/i.test(s)) {
    return 'sqlite';
  }
  if (/\b(?:BIG)?SERIAL\b|\bJSONB\b|\bTIMESTAMPTZ\b|\bCREATE\s+TYPE\s+["'`\w.]+\s+AS\s+ENUM\b|\bUUID\b/i.test(s)) {
    return 'postgresql';
  }
  return 'sql';
}

export function parseSqlContent(
  rawSql: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[],
  enums: DbEnum[]
): void {
  const sql = stripSqlComments(rawSql);

  // CREATE TYPE ... AS ENUM (...)
  const enumRe = /CREATE\s+TYPE\s+(["'`\w.]+)\s+AS\s+ENUM\s*\(([^)]*)\)/gi;
  let match: RegExpExecArray | null;
  while ((match = enumRe.exec(sql)) !== null) {
    const name = unquoteIdent(match[1]);
    const values = splitTopLevelCommas(match[2]).map((v) => v.trim().replace(/^'|'$/g, ''));
    const existing = enums.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.values = values;
    } else {
      enums.push({ name, values, sourcePath, line: lineNumberAt(sql, match.index) });
    }
  }

  // CREATE TABLE ... (...)
  const createTableRe =
    /CREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)\s*\(/gi;
  while ((match = createTableRe.exec(sql)) !== null) {
    const rawIdent = match[1].replace(/["'`\[\]]/g, '');
    const dotParts = rawIdent.split('.');
    const namespace = dotParts.length > 1 ? dotParts[dotParts.length - 2] : undefined;
    const tableName = unquoteIdent(match[1]);
    const openIdx = sql.indexOf('(', match.index);
    const closeIdx = openIdx >= 0 ? findMatchingParen(sql, openIdx) : -1;
    if (openIdx < 0 || closeIdx < 0) {
      continue;
    }
    const line = lineNumberAt(sql, match.index);
    const body = sql.slice(openIdx + 1, closeIdx);
    const table = ensureTable(tables, tableName, sourcePath, line);
    if (namespace) {
      table.schemaNamespace = namespace;
    }
    table.sourcePath = sourcePath;
    table.line = line;
    const defs = splitTopLevelCommas(body);
    for (const def of defs) {
      parseSqlColumnDef(def, table, sourcePath, line, relations);
    }
    createTableRe.lastIndex = closeIdx + 1;
  }

  // Postgres Row-Level Security
  const rlsRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(["'`\w.]+)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;
  while ((match = rlsRe.exec(sql)) !== null) {
    const t = tables.get(unquoteIdent(match[1]).toLowerCase());
    if (t) {
      t.rlsEnabled = true;
    }
  }
  const policyRe = /CREATE\s+POLICY\s+["'`]?([^"'`\s]+)["'`]?\s+ON\s+(["'`\w.]+)(?:\s+FOR\s+(\w+))?(?:[\s\S]*?USING\s*\(([^)]+)\))?/gi;
  while ((match = policyRe.exec(sql)) !== null) {
    const t = tables.get(unquoteIdent(match[2]).toLowerCase());
    if (t) {
      t.rlsEnabled = true;
      t.policies = t.policies ?? [];
      t.policies.push({
        name: match[1],
        command: match[3]?.toUpperCase(),
        using: match[4]?.trim(),
      });
    }
  }

  // DROP TABLE ...
  const dropTableRe = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)/gi;
  while ((match = dropTableRe.exec(sql)) !== null) {
    const tableName = unquoteIdent(match[1]).toLowerCase();
    tables.delete(tableName);
    for (let i = relations.length - 1; i >= 0; i--) {
      if (
        relations[i].fromTable.toLowerCase() === tableName ||
        relations[i].toTable.toLowerCase() === tableName
      ) {
        relations.splice(i, 1);
      }
    }
  }

  // ALTER TABLE ...
  const alterTableRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(["'`\w.]+)\s+([\s\S]*?);/gi;
  while ((match = alterTableRe.exec(sql)) !== null) {
    const tableName = unquoteIdent(match[1]);
    const table = tables.get(tableName.toLowerCase());
    if (!table) {
      continue;
    }
    const line = lineNumberAt(sql, match.index);
    const clauses = splitTopLevelCommas(match[2]);
    for (const clause of clauses) {
      const addColMatch = clause.match(/^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)$/i);
      if (addColMatch) {
        parseSqlColumnDef(addColMatch[1], table, sourcePath, line, relations);
        continue;
      }
      const dropColMatch = clause.match(/^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(["'`\w]+)/i);
      if (dropColMatch && !/^CONSTRAINT$/i.test(dropColMatch[1])) {
        const dropName = unquoteIdent(dropColMatch[1]).toLowerCase();
        table.columns = table.columns.filter((c) => c.name.toLowerCase() !== dropName);
        table.primaryKey = table.primaryKey.filter((p) => p.toLowerCase() !== dropName);
      }
    }
  }

  // CREATE [UNIQUE] INDEX ... ON table (cols)
  const indexRe =
    /CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)?\s*ON\s+(?:ONLY\s+)?(["'`\w.]+)\s*(?:USING\s+\w+\s*)?\(([^)]+)\)/gi;
  while ((match = indexRe.exec(sql)) !== null) {
    const unique = Boolean(match[1]);
    const indexName = match[2] ? unquoteIdent(match[2]) : undefined;
    const tableName = unquoteIdent(match[3]).toLowerCase();
    const table = tables.get(tableName);
    if (!table) {
      continue;
    }
    const cols = splitTopLevelCommas(match[4]).map((c) => unquoteIdent(c.split(/\s+/)[0] ?? c));
    table.indexes.push({ name: indexName, columns: cols, unique });
    if (unique && cols.length === 1) {
      const colObj = table.columns.find((c) => c.name.toLowerCase() === cols[0].toLowerCase());
      if (colObj) {
        colObj.unique = true;
      }
    }
  }
}

export function parsePrismaContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[],
  enums: DbEnum[]
): { dialect: string | null } {
  let dialect: string | null = null;
  const dsMatch = raw.match(/datasource\s+\w+\s*\{([\s\S]*?)\}/);
  if (dsMatch) {
    const providerMatch = dsMatch[1].match(/provider\s*=\s*"([^"]+)"/);
    if (providerMatch) {
      dialect = providerMatch[1];
    }
  }

  const lines = raw.split(/\r?\n/);
  const enumNames = new Set<string>();

  // First pass: enums
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const enumMatch = line.match(/^enum\s+(\w+)\s*\{/);
    if (!enumMatch) {
      continue;
    }
    const name = enumMatch[1];
    const values: string[] = [];
    const startLine = i + 1;
    i++;
    while (i < lines.length && !lines[i].trim().startsWith('}')) {
      const valLine = lines[i].replace(/\/\/.*$/, '').trim();
      if (valLine && !valLine.startsWith('@@')) {
        values.push(valLine.split(/\s+/)[0]);
      }
      i++;
    }
    enumNames.add(name);
    enums.push({ name, values, sourcePath, line: startLine });
  }

  // Second pass: collect model names so relation object fields can be distinguished from scalar columns
  const modelNames = new Set<string>();
  const modelHeaderRe = /^\s*model\s+(\w+)\s*\{/gm;
  let hm: RegExpExecArray | null;
  while ((hm = modelHeaderRe.exec(raw)) !== null) {
    modelNames.add(hm[1]);
  }

  // Third pass: models
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const modelMatch = trimmed.match(/^model\s+(\w+)\s*\{/);
    if (!modelMatch) {
      continue;
    }
    const modelName = modelMatch[1];
    const startLine = i + 1;
    const table = ensureTable(tables, modelName, sourcePath, startLine);
    table.sourcePath = sourcePath;
    table.line = startLine;

    const fkColsByTarget: { fromCols: string[]; toTable: string; toCols: string[]; onDelete?: string; name?: string; line: number }[] = [];

    i++;
    while (i < lines.length && !lines[i].trim().startsWith('}')) {
      const lineNo = i + 1;
      const bodyLine = lines[i].replace(/\/\/.*$/, '').trim();
      i++;
      if (!bodyLine) {
        continue;
      }

      if (bodyLine.startsWith('@@id(')) {
        const m = bodyLine.match(/\[([^\]]+)\]/);
        if (m) {
          const cols = m[1].split(',').map((s) => s.trim()).filter(Boolean);
          for (const c of cols) {
            if (!table.primaryKey.includes(c)) {
              table.primaryKey.push(c);
            }
            const colObj = table.columns.find((col) => col.name === c);
            if (colObj) {
              colObj.primaryKey = true;
              colObj.nullable = false;
            }
          }
        }
        continue;
      }

      if (bodyLine.startsWith('@@unique(') || bodyLine.startsWith('@@index(')) {
        const isUnique = bodyLine.startsWith('@@unique(');
        const m = bodyLine.match(/\[([^\]]+)\]/);
        if (m) {
          const cols = m[1].split(',').map((s) => s.trim()).filter(Boolean);
          table.indexes.push({ columns: cols, unique: isUnique });
          if (isUnique && cols.length === 1) {
            const colObj = table.columns.find((col) => col.name === cols[0]);
            if (colObj) {
              colObj.unique = true;
            }
          }
        }
        continue;
      }

      if (bodyLine.startsWith('@@')) {
        continue;
      }

      const fieldMatch = bodyLine.match(/^(\w+)\s+(\w+)(\[\]|\?)?(.*)$/);
      if (!fieldMatch) {
        continue;
      }
      const fieldName = fieldMatch[1];
      const baseType = fieldMatch[2];
      const mod = fieldMatch[3] ?? '';
      const attrs = fieldMatch[4] ?? '';

      if (modelNames.has(baseType)) {
        // Relation field: only record the owning side with fields/references
        const relMatch = attrs.match(/@relation\(([^)]*)\)/);
        if (relMatch) {
          const relArgs = relMatch[1];
          const fieldsMatch = relArgs.match(/fields\s*:\s*\[([^\]]+)\]/);
          const refsMatch = relArgs.match(/references\s*:\s*\[([^\]]+)\]/);
          if (fieldsMatch && refsMatch) {
            const nameMatch = relArgs.match(/^"([^"]+)"|name\s*:\s*"([^"]+)"/);
            const onDeleteMatch = relArgs.match(/onDelete\s*:\s*(\w+)/);
            fkColsByTarget.push({
              fromCols: fieldsMatch[1].split(',').map((s) => s.trim()).filter(Boolean),
              toTable: baseType,
              toCols: refsMatch[1].split(',').map((s) => s.trim()).filter(Boolean),
              onDelete: onDeleteMatch?.[1],
              name: nameMatch?.[1] ?? nameMatch?.[2],
              line: lineNo,
            });
          }
        }
        continue;
      }

      const isPk = /@id\b/.test(attrs);
      const isUnique = /@unique\b/.test(attrs);
      const defMatch = attrs.match(/@default\(([^)]+(?:\([^)]*\))?)\)/);
      table.columns.push({
        name: fieldName,
        type: mod === '[]' ? `${baseType}[]` : baseType,
        nullable: mod === '?',
        primaryKey: isPk,
        unique: isUnique,
        defaultValue: defMatch?.[1],
      });
      if (isPk && !table.primaryKey.includes(fieldName)) {
        table.primaryKey.push(fieldName);
      }
    }

    // Apply collected foreign key relations onto scalar columns
    for (const fk of fkColsByTarget) {
      let isOneToOne = false;
      for (let k = 0; k < fk.fromCols.length; k++) {
        const colObj = table.columns.find((c) => c.name === fk.fromCols[k]);
        if (colObj) {
          colObj.foreignKey = {
            table: fk.toTable,
            column: fk.toCols[k] ?? fk.toCols[0] ?? 'id',
            onDelete: fk.onDelete,
          };
          if (fk.fromCols.length === 1 && (colObj.unique || colObj.primaryKey)) {
            isOneToOne = true;
          }
        }
      }
      addRelationUnique(relations, {
        id: '',
        name: fk.name,
        fromTable: table.name,
        fromColumns: fk.fromCols,
        toTable: fk.toTable,
        toColumns: fk.toCols,
        cardinality: isOneToOne ? '1:1' : 'N:1',
        onDelete: fk.onDelete,
        sourcePath,
        line: fk.line,
      });
    }
  }

  return { dialect };
}

export function parseDrizzleContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): { dialect: string | null } {
  let dialect: string | null = null;
  const varToTable = new Map<string, string>();
  const pendingRefs: {
    fromTable: string;
    fromCol: string;
    toVar: string;
    toCol: string;
    onDelete?: string;
    unique: boolean;
    line: number;
  }[] = [];

  const tableRe = /(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(pgTable|mysqlTable|sqliteTable)\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = tableRe.exec(raw)) !== null) {
    const varName = match[1];
    const fnName = match[2];
    const tableName = match[3];
    if (!dialect) {
      dialect = fnName === 'pgTable' ? 'postgresql' : fnName === 'mysqlTable' ? 'mysql' : 'sqlite';
    }
    varToTable.set(varName, tableName);

    const openBrace = raw.indexOf('{', match.index + match[0].length - 1);
    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < raw.length; i++) {
      if (raw[i] === '{') {
        depth++;
      } else if (raw[i] === '}') {
        depth--;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace < 0) {
      continue;
    }

    const line = lineNumberAt(raw, match.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    const body = raw.slice(openBrace + 1, closeBrace);
    const entries = splitTopLevelCommas(body);
    for (const entry of entries) {
      const colMatch = entry.match(/^(\w+)\s*:\s*(\w+)\s*\(([^)]*)\)([\s\S]*)$/);
      if (!colMatch) {
        continue;
      }
      const propName = colMatch[1];
      const builderFn = colMatch[2];
      const args = colMatch[3];
      const chain = colMatch[4] ?? '';
      const dbColNameMatch = args.match(/^['"`]([^'"`]+)['"`]/);
      const colName = dbColNameMatch?.[1] ?? propName;
      const isPk = /\.primaryKey\s*\(/.test(chain);
      const isUnique = /\.unique\s*\(/.test(chain);
      const isNotNull = /\.notNull\s*\(/.test(chain) || isPk;

      table.columns.push({
        name: colName,
        type: builderFn,
        nullable: !isNotNull,
        primaryKey: isPk,
        unique: isUnique,
      });
      if (isPk && !table.primaryKey.includes(colName)) {
        table.primaryKey.push(colName);
      }

      const refMatch = chain.match(/\.references\s*\(\s*\(\)\s*=>\s*(\w+)\.(\w+)(?:\s*,\s*\{([^}]*)\})?/);
      if (refMatch) {
        const onDeleteMatch = refMatch[3]?.match(/onDelete\s*:\s*['"`]([^'"`]+)['"`]/);
        pendingRefs.push({
          fromTable: tableName,
          fromCol: colName,
          toVar: refMatch[1],
          toCol: refMatch[2],
          onDelete: onDeleteMatch?.[1],
          unique: isUnique,
          line,
        });
      }
    }
  }

  for (const ref of pendingRefs) {
    const toTable = varToTable.get(ref.toVar) ?? ref.toVar;
    const table = tables.get(ref.fromTable.toLowerCase());
    const col = table?.columns.find((c) => c.name === ref.fromCol);
    if (col) {
      col.foreignKey = { table: toTable, column: ref.toCol, onDelete: ref.onDelete };
    }
    addRelationUnique(relations, {
      id: '',
      fromTable: ref.fromTable,
      fromColumns: [ref.fromCol],
      toTable,
      toColumns: [ref.toCol],
      cardinality: ref.unique ? '1:1' : 'N:1',
      onDelete: ref.onDelete,
      sourcePath,
      line: ref.line,
    });
  }

  return { dialect };
}

export function parseMongooseContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): { dialect: string } {
  const varToModel = new Map<string, string>();
  const modelRe = /(?:mongoose\.)?model\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*(\w+)/g;
  let mm: RegExpExecArray | null;
  while ((mm = modelRe.exec(raw)) !== null) {
    varToModel.set(mm[2], mm[1]);
  }

  const schemaRe = /(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(?:new\s+)?(?:mongoose\.)?Schema\s*(?:<[^>]*>)?\s*\(\s*\{/g;
  let sm: RegExpExecArray | null;
  while ((sm = schemaRe.exec(raw)) !== null) {
    const varName = sm[1];
    const tableName =
      varToModel.get(varName) ??
      varName.replace(/Schema$/i, '');
    const openBrace = raw.indexOf('{', sm.index + sm[0].length - 1);
    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < raw.length; i++) {
      if (raw[i] === '{') depth++;
      else if (raw[i] === '}') {
        depth--;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace < 0) continue;

    const line = lineNumberAt(raw, sm.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    if (!table.columns.some((c) => c.name === '_id')) {
      table.columns.push({ name: '_id', type: 'ObjectId', nullable: false, primaryKey: true, unique: true });
      table.primaryKey.push('_id');
    }

    const body = raw.slice(openBrace + 1, closeBrace);
    for (const entry of splitTopLevelCommas(body)) {
      const m = entry.match(/^(\w+)\s*:\s*([\s\S]+)$/);
      if (!m) continue;
      const field = m[1];
      const rhs = m[2].trim();
      const refMatch = rhs.match(/\bref\s*:\s*['"`]([^'"`]+)['"`]/);
      const typeMatch = rhs.match(/\btype\s*:\s*([^,\s}]+)/) ?? rhs.match(/^(\[?\s*(?:Schema\.Types\.)?\w+\s*\]?)/);
      const colType = (typeMatch?.[1] ?? 'Mixed').replace(/Schema\.Types\./g, '').trim();
      const required = /\brequired\s*:\s*true\b/.test(rhs);
      const unique = /\bunique\s*:\s*true\b/.test(rhs);
      const fk = refMatch ? { table: refMatch[1], column: '_id' } : undefined;
      table.columns.push({
        name: field,
        type: colType,
        nullable: !required,
        primaryKey: false,
        unique,
        foreignKey: fk,
      });
      if (refMatch) {
        addRelationUnique(relations, {
          id: '',
          fromTable: table.name,
          fromColumns: [field],
          toTable: refMatch[1],
          toColumns: ['_id'],
          cardinality: unique ? '1:1' : 'N:1',
          sourcePath,
          line,
        });
      }
    }
  }
  return { dialect: 'mongodb' };
}

export function parseTypeOrmContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const entityRe = /@Entity\s*\(([^)]*)\)\s*(?:export\s+)?class\s+(\w+)/g;
  let em: RegExpExecArray | null;
  while ((em = entityRe.exec(raw)) !== null) {
    const nameArg = em[1].match(/['"`]([^'"`]+)['"`]/);
    const tableName = nameArg?.[1] ?? em[2];
    const openBrace = raw.indexOf('{', em.index + em[0].length);
    if (openBrace < 0) continue;
    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < raw.length; i++) {
      if (raw[i] === '{') depth++;
      else if (raw[i] === '}') {
        depth--;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace < 0) continue;

    const line = lineNumberAt(raw, em.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    const body = raw.slice(openBrace + 1, closeBrace);
    const propRe = /((?:@[A-Za-z]\w*(?:\((?:[^()]|\([^)]*\))*\))?\s*)+)(\w+)\s*[!?]?\s*:\s*([^;=\n]+)/g;
    let pm: RegExpExecArray | null;
    while ((pm = propRe.exec(body)) !== null) {
      const decorators = pm[1];
      const fieldName = pm[2];
      const fieldType = pm[3].trim();
      const isPk = /@Primary(?:Generated)?Column\b/.test(decorators);
      const isUnique = /\bunique\s*:\s*true\b/.test(decorators) || /@OneToOne\b/.test(decorators);
      const isNullable = /\bnullable\s*:\s*true\b/.test(decorators);
      const relMatch = decorators.match(/@(ManyToOne|OneToOne)\s*\(\s*\(\)\s*=>\s*(\w+)/);
      if (relMatch) {
        const target = relMatch[2];
        const isOneToOne = relMatch[1] === 'OneToOne';
        table.columns.push({
          name: fieldName,
          type: fieldType,
          nullable: isNullable,
          primaryKey: isPk,
          unique: isUnique,
          foreignKey: { table: target, column: 'id' },
        });
        addRelationUnique(relations, {
          id: '',
          fromTable: table.name,
          fromColumns: [fieldName],
          toTable: target,
          toColumns: ['id'],
          cardinality: isOneToOne ? '1:1' : 'N:1',
          sourcePath,
          line,
        });
        continue;
      }
      if (/@(?:OneToMany|ManyToMany)\b/.test(decorators)) {
        continue;
      }
      if (!/@(?:Primary)?(?:Generated)?Column\b/.test(decorators)) {
        continue;
      }
      table.columns.push({
        name: fieldName,
        type: fieldType,
        nullable: isNullable && !isPk,
        primaryKey: isPk,
        unique: isUnique,
      });
      if (isPk && !table.primaryKey.includes(fieldName)) {
        table.primaryKey.push(fieldName);
      }
    }
  }
}

export function parseSequelizeContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const defRe = /(?:sequelize\.define|(\w+)\.init)\s*\(\s*(?:['"`]([^'"`]+)['"`]\s*,\s*)?\{/g;
  let dm: RegExpExecArray | null;
  while ((dm = defRe.exec(raw)) !== null) {
    const tableName = dm[2] ?? dm[1];
    if (!tableName) continue;
    const openBrace = raw.indexOf('{', dm.index + dm[0].length - 1);
    let depth = 0;
    let closeBrace = -1;
    for (let i = openBrace; i < raw.length; i++) {
      if (raw[i] === '{') depth++;
      else if (raw[i] === '}') {
        depth--;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    if (closeBrace < 0) continue;
    const line = lineNumberAt(raw, dm.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    const body = raw.slice(openBrace + 1, closeBrace);
    for (const entry of splitTopLevelCommas(body)) {
      const m = entry.match(/^(\w+)\s*:\s*([\s\S]+)$/);
      if (!m) continue;
      const colName = m[1];
      const rhs = m[2].trim();
      const typeMatch = rhs.match(/(?:DataTypes|Sequelize)\.([A-Z0-9_]+)/);
      const isPk = /\bprimaryKey\s*:\s*true\b/.test(rhs);
      const isUnique = /\bunique\s*:\s*true\b/.test(rhs);
      const allowNull = !/\ballowNull\s*:\s*false\b/.test(rhs) && !isPk;
      const refMatch = rhs.match(/references\s*:\s*\{[^}]*model\s*:\s*['"`]?(\w+)['"`]?[^}]*(?:key\s*:\s*['"`]?(\w+)['"`]?)?/);
      table.columns.push({
        name: colName,
        type: typeMatch?.[1] ?? 'unknown',
        nullable: allowNull,
        primaryKey: isPk,
        unique: isUnique,
        foreignKey: refMatch ? { table: refMatch[1], column: refMatch[2] ?? 'id' } : undefined,
      });
      if (isPk && !table.primaryKey.includes(colName)) table.primaryKey.push(colName);
      if (refMatch) {
        addRelationUnique(relations, {
          id: '',
          fromTable: table.name,
          fromColumns: [colName],
          toTable: refMatch[1],
          toColumns: [refMatch[2] ?? 'id'],
          cardinality: isUnique ? '1:1' : 'N:1',
          sourcePath,
          line,
        });
      }
    }
  }
}

export function parseSqlAlchemyContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const classMatch = lines[i].match(/^class\s+(\w+)\s*\(([^)]*)\)\s*:/);
    if (!classMatch) continue;
    const className = classMatch[1];
    let tableName = className;
    const startLine = i + 1;
    const blockLines: { text: string; line: number }[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() && !/^\s/.test(lines[j])) break;
      const tnMatch = lines[j].match(/__tablename__\s*=\s*['"]([^'"]+)['"]/);
      if (tnMatch) tableName = tnMatch[1];
      blockLines.push({ text: lines[j], line: j + 1 });
    }
    if (!blockLines.some((b) => /\b(?:Column|mapped_column|__tablename__)\b/.test(b.text))) {
      continue;
    }
    const table = ensureTable(tables, tableName, sourcePath, startLine);
    for (const b of blockLines) {
      const m = b.text.match(/^\s+(\w+)\s*(?::\s*([^=]+?))?\s*=\s*(?:mapped_column|Column)\s*\((.*)\)/);
      if (!m) continue;
      const colName = m[1];
      const annType = m[2]?.replace(/^Mapped\[|\]$/g, '').trim();
      const args = m[3];
      const typeMatch = args.match(/^([A-Z]\w*(?:\([^)]*\))?)/);
      const colType = typeMatch?.[1] ?? annType ?? 'unknown';
      const isPk = /\bprimary_key\s*=\s*True\b/.test(args);
      const isUnique = /\bunique\s*=\s*True\b/.test(args);
      const isNullable = !isPk && !/\bnullable\s*=\s*False\b/.test(args);
      const fkMatch = args.match(/ForeignKey\s*\(\s*['"]([^'".]+)\.([^'"]+)['"]/);
      table.columns.push({
        name: colName,
        type: colType,
        nullable: isNullable,
        primaryKey: isPk,
        unique: isUnique,
        foreignKey: fkMatch ? { table: fkMatch[1], column: fkMatch[2] } : undefined,
      });
      if (isPk && !table.primaryKey.includes(colName)) table.primaryKey.push(colName);
      if (fkMatch) {
        addRelationUnique(relations, {
          id: '',
          fromTable: table.name,
          fromColumns: [colName],
          toTable: fkMatch[1],
          toColumns: [fkMatch[2]],
          cardinality: isUnique ? '1:1' : 'N:1',
          sourcePath,
          line: b.line,
        });
      }
    }
  }
}

export function parseDjangoContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const classMatch = lines[i].match(/^class\s+(\w+)\s*\([^)]*models\.Model[^)]*\)\s*:/);
    if (!classMatch) continue;
    const tableName = classMatch[1];
    const startLine = i + 1;
    const table = ensureTable(tables, tableName, sourcePath, startLine);
    if (!table.columns.some((c) => c.name === 'id')) {
      table.columns.push({ name: 'id', type: 'AutoField', nullable: false, primaryKey: true, unique: true });
      table.primaryKey.push('id');
    }
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() && !/^\s/.test(lines[j])) break;
      const m = lines[j].match(/^\s+(\w+)\s*=\s*models\.(\w+)\s*\((.*)\)/);
      if (!m) continue;
      const colName = m[1];
      const fieldType = m[2];
      const args = m[3];
      const isPk = /\bprimary_key\s*=\s*True\b/.test(args) || fieldType === 'AutoField' || fieldType === 'BigAutoField';
      const isUnique = /\bunique\s*=\s*True\b/.test(args) || fieldType === 'OneToOneField';
      const isNullable = /\bnull\s*=\s*True\b/.test(args);
      if (fieldType === 'ForeignKey' || fieldType === 'OneToOneField') {
        const targetMatch = args.match(/^\s*['"]?(\w+)['"]?/);
        const onDeleteMatch = args.match(/on_delete\s*=\s*models\.(\w+)/);
        const target = targetMatch?.[1];
        if (target) {
          table.columns.push({
            name: colName,
            type: fieldType,
            nullable: isNullable,
            primaryKey: isPk,
            unique: isUnique,
            foreignKey: { table: target, column: 'id', onDelete: onDeleteMatch?.[1] },
          });
          addRelationUnique(relations, {
            id: '',
            fromTable: table.name,
            fromColumns: [colName],
            toTable: target,
            toColumns: ['id'],
            cardinality: fieldType === 'OneToOneField' ? '1:1' : 'N:1',
            onDelete: onDeleteMatch?.[1],
            sourcePath,
            line: j + 1,
          });
        }
        continue;
      }
      if (fieldType === 'ManyToManyField') continue;
      table.columns.push({
        name: colName,
        type: fieldType,
        nullable: isNullable,
        primaryKey: isPk,
        unique: isUnique,
      });
      if (isPk && !table.primaryKey.includes(colName)) table.primaryKey.push(colName);
    }
  }
}

export function parseActiveRecordContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const tableRe = /create_table\s+['":]([\w]+)['"]?[\s\S]*?\bdo\s*\|\s*(\w+)\s*\|([\s\S]*?)\n\s*end\b/g;
  let tm: RegExpExecArray | null;
  while ((tm = tableRe.exec(raw)) !== null) {
    const tableName = tm[1];
    const tVar = tm[2];
    const body = tm[3];
    const line = lineNumberAt(raw, tm.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    if (!table.columns.some((c) => c.name === 'id')) {
      table.columns.push({ name: 'id', type: 'bigint', nullable: false, primaryKey: true, unique: true });
      table.primaryKey.push('id');
    }
    const lineRe = new RegExp(`^\\s*${tVar}\\.(\\w+)\\s+['":]([\\w]+)['"]?(.*)$`, 'gm');
    let lm: RegExpExecArray | null;
    while ((lm = lineRe.exec(body)) !== null) {
      const colType = lm[1];
      const colName = lm[2];
      const opts = lm[3] ?? '';
      if (colType === 'index') continue;
      const isNullable = !/\bnull:\s*false\b/.test(opts);
      if (colType === 'references' || colType === 'belongs_to') {
        const fkName = `${colName}_id`;
        const target = colName.endsWith('s') ? colName : `${colName}s`;
        table.columns.push({
          name: fkName,
          type: 'bigint',
          nullable: isNullable,
          primaryKey: false,
          unique: false,
          foreignKey: { table: target, column: 'id' },
        });
        if (/\bforeign_key:\s*true\b/.test(opts)) {
          addRelationUnique(relations, {
            id: '',
            fromTable: table.name,
            fromColumns: [fkName],
            toTable: target,
            toColumns: ['id'],
            cardinality: 'N:1',
            sourcePath,
            line,
          });
        }
        continue;
      }
      table.columns.push({
        name: colName,
        type: colType,
        nullable: isNullable,
        primaryKey: false,
        unique: false,
      });
    }
  }

  const fkRe = /add_foreign_key\s+['"]([\w]+)['"]\s*,\s*['"]([\w]+)['"](.*)$/gm;
  let fm: RegExpExecArray | null;
  while ((fm = fkRe.exec(raw)) !== null) {
    const colMatch = fm[3].match(/column:\s*['"]([\w]+)['"]/);
    const col = colMatch?.[1] ?? `${fm[2].replace(/s$/, '')}_id`;
    addRelationUnique(relations, {
      id: '',
      fromTable: fm[1],
      fromColumns: [col],
      toTable: fm[2],
      toColumns: ['id'],
      cardinality: 'N:1',
      sourcePath,
      line: lineNumberAt(raw, fm.index),
    });
  }
}

export function parseDieselContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const tableRe = /diesel::table!\s*\{([\s\S]*?)\}\s*\}|\btable!\s*\{([\s\S]*?)\}\s*\}/g;
  let tm: RegExpExecArray | null;
  while ((tm = tableRe.exec(raw)) !== null) {
    const inner = (tm[1] ?? tm[2] ?? '').trim();
    const header = inner.match(/([\w.]+)\s*\(([^)]+)\)\s*\{([\s\S]*)/);
    if (!header) continue;
    const tableName = unquoteIdent(header[1]);
    const pks = header[2].split(',').map((s) => s.trim()).filter(Boolean);
    const body = header[3];
    const line = lineNumberAt(raw, tm.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    table.primaryKey = pks;
    const colRe = /^\s*(\w+)\s*->\s*([^,\n]+)/gm;
    let cm: RegExpExecArray | null;
    while ((cm = colRe.exec(body)) !== null) {
      const colName = cm[1];
      const rawType = cm[2].trim();
      const nullable = rawType.startsWith('Nullable<');
      const isPk = pks.includes(colName);
      table.columns.push({
        name: colName,
        type: rawType,
        nullable: nullable && !isPk,
        primaryKey: isPk,
        unique: false,
      });
    }
  }

  const joinRe = /joinable!\s*\(\s*(\w+)\s*->\s*(\w+)\s*\(\s*(\w+)\s*\)\s*\)/g;
  let jm: RegExpExecArray | null;
  while ((jm = joinRe.exec(raw)) !== null) {
    addRelationUnique(relations, {
      id: '',
      fromTable: jm[1],
      fromColumns: [jm[3]],
      toTable: jm[2],
      toColumns: ['id'],
      cardinality: 'N:1',
      sourcePath,
      line: lineNumberAt(raw, jm.index),
    });
  }
}

export function parseGormContent(
  raw: string,
  sourcePath: string,
  tables: Map<string, DbTable>,
  relations: DbRelation[]
): void {
  const structRe = /type\s+(\w+)\s+struct\s*\{([\s\S]*?)\n\}/g;
  let sm: RegExpExecArray | null;
  while ((sm = structRe.exec(raw)) !== null) {
    const tableName = sm[1];
    const body = sm[2];
    if (!/\bgorm:"/.test(body)) continue;
    const line = lineNumberAt(raw, sm.index);
    const table = ensureTable(tables, tableName, sourcePath, line);
    for (const ln of body.split('\n')) {
      const fm = ln.match(/^\s+(\w+)\s+([^\s`]+)\s+`[^`]*gorm:"([^"]*)"/);
      if (!fm) continue;
      const fieldName = fm[1];
      const goType = fm[2];
      const tag = fm[3];
      const colMatch = tag.match(/column:([\w]+)/);
      const colName = colMatch?.[1] ?? fieldName;
      const isPk = /\bprimaryKey\b/i.test(tag);
      const isUnique = /\bunique(?:Index)?\b/i.test(tag);
      const isNullable = goType.startsWith('*') && !/\bnot null\b/i.test(tag) && !isPk;
      const fkMatch = tag.match(/foreignKey:([\w]+)/i);
      table.columns.push({
        name: colName,
        type: goType.replace(/^\*/, ''),
        nullable: isNullable,
        primaryKey: isPk,
        unique: isUnique,
      });
      if (isPk && !table.primaryKey.includes(colName)) table.primaryKey.push(colName);
      if (fkMatch && /^[A-Z]/.test(goType.replace(/^\*/, ''))) {
        addRelationUnique(relations, {
          id: '',
          fromTable: table.name,
          fromColumns: [fkMatch[1]],
          toTable: goType.replace(/^\*/, ''),
          toColumns: ['id'],
          cardinality: 'N:1',
          sourcePath,
          line,
        });
      }
    }
  }
}

export function isDbSchemaFile(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.prisma')) {
    return true;
  }
  if (lower.endsWith('.sql') && !isLikelySeedSql(relativePath)) {
    return true;
  }
  if (lower.endsWith('schema.rb') || (lower.endsWith('.rb') && (lower.includes('/db/') || lower.includes('migrate')))) {
    return true;
  }
  if (lower.endsWith('.py') && (lower.includes('model') || lower.includes('schema') || lower.includes('/db/'))) {
    return true;
  }
  if (lower.endsWith('.rs') && (lower.includes('schema') || lower.includes('model') || lower.includes('/db/'))) {
    return true;
  }
  if (lower.endsWith('.go') && (lower.includes('model') || lower.includes('schema') || lower.includes('entit') || lower.includes('/db/'))) {
    return true;
  }
  if (
    (lower.endsWith('.ts') || lower.endsWith('.js') || lower.endsWith('.mts') || lower.endsWith('.mjs')) &&
    (lower.includes('schema') || lower.includes('table') || lower.includes('model') || lower.includes('entit') || lower.includes('/db/'))
  ) {
    return true;
  }
  return false;
}

export function scanDbSchema(rootPath: string): DbSchemaResult {
  const started = Date.now();
  const warnings: string[] = [];
  if (!rootPath) {
    return {
      rootPath: '',
      dialect: null,
      sources: [],
      tables: [],
      relations: [],
      enums: [],
      warnings,
      scanDurationMs: 0,
    };
  }

  const sources = discoverDbFiles(rootPath);
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const enums: DbEnum[] = [];
  let dialect: string | null = null;

  const migrationSqlContents: Array<{ sourcePath: string; content: string }> = [];

  for (const source of sources) {
    const fullPath = path.join(rootPath, source.relativePath);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.size > MAX_FILE_BYTES) {
        warnings.push(`Skipped ${source.relativePath} (>1MB)`);
        continue;
      }
      const raw = fs.readFileSync(fullPath, 'utf8');
      if (source.kind === 'prisma') {
        const res = parsePrismaContent(raw, source.relativePath, tables, relations, enums);
        if (!dialect && res.dialect) {
          dialect = res.dialect;
        }
      } else if (source.kind === 'sql') {
        parseSqlContent(raw, source.relativePath, tables, relations, enums);
        if (source.isMigration) {
          migrationSqlContents.push({ sourcePath: source.relativePath, content: raw });
        }
        const detected = detectSqlDialect(raw);
        if (!dialect || (dialect === 'sql' && detected !== 'sql')) {
          dialect = detected;
        }
      } else if (source.kind === 'drizzle') {
        const res = parseDrizzleContent(raw, source.relativePath, tables, relations);
        if (!dialect && res.dialect) {
          dialect = res.dialect;
        }
      } else if (source.kind === 'mongoose') {
        const res = parseMongooseContent(raw, source.relativePath, tables, relations);
        if (!dialect) {
          dialect = res.dialect;
        }
      } else if (source.kind === 'typeorm') {
        parseTypeOrmContent(raw, source.relativePath, tables, relations);
      } else if (source.kind === 'sequelize') {
        parseSequelizeContent(raw, source.relativePath, tables, relations);
      } else if (source.kind === 'sqlalchemy') {
        parseSqlAlchemyContent(raw, source.relativePath, tables, relations);
      } else if (source.kind === 'django') {
        parseDjangoContent(raw, source.relativePath, tables, relations);
      } else if (source.kind === 'activerecord') {
        parseActiveRecordContent(raw, source.relativePath, tables, relations);
      } else if (source.kind === 'diesel') {
        parseDieselContent(raw, source.relativePath, tables, relations);
      } else if (source.kind === 'gorm') {
        parseGormContent(raw, source.relativePath, tables, relations);
      }
    } catch (err) {
      warnings.push(`Failed to parse ${source.relativePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const tableList = Array.from(tables.values()).sort((a, b) => a.name.localeCompare(b.name));
  // Mark join tables (M:N association tables with >=2 FKs and PK covered by FKs)
  for (const t of tableList) {
    const fkCols = t.columns.filter((c) => Boolean(c.foreignKey));
    const fkSet = new Set(fkCols.map((c) => c.name.toLowerCase()));
    t.isJoinTable =
      fkCols.length >= 2 &&
      t.primaryKey.length >= 2 &&
      t.primaryKey.every((pk) => fkSet.has(pk.toLowerCase()));
  }
  // Upgrade cardinality to 1:1 when the FK columns exactly match a unique index on the source table
  for (const rel of relations) {
    const srcTable = tables.get(rel.fromTable.toLowerCase());
    if (!srcTable) {
      continue;
    }
    const colsKey = rel.fromColumns.map((c) => c.toLowerCase()).sort().join(',');
    const matchesUnique = srcTable.indexes.some(
      (idx) => idx.unique && idx.columns.map((c) => c.toLowerCase()).sort().join(',') === colsKey
    );
    if (matchesUnique) {
      rel.cardinality = '1:1';
    }
  }

  const { diagnostics, healthScore, healthBreakdown } = analyzeDbSchema(
    tableList,
    relations,
    sources,
    dialect,
    migrationSqlContents
  );

  return {
    rootPath,
    dialect,
    sources,
    tables: tableList,
    relations,
    enums,
    warnings,
    scanDurationMs: Date.now() - started,
    healthScore,
    healthBreakdown,
    diagnostics,
    migrationCount: migrationSqlContents.length,
  };
}

export function scanDbMigrationTimeline(rootPath: string): DbMigrationStep[] {
  if (!rootPath) {
    return [];
  }
  const allSources = discoverDbFiles(rootPath);
  const migrations = allSources.filter((s) => s.kind === 'sql' && s.isMigration);
  if (migrations.length === 0) {
    return [];
  }

  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const enums: DbEnum[] = [];
  let dialect: string | null = null;
  const steps: DbMigrationStep[] = [];

  for (let i = 0; i < migrations.length; i++) {
    const src = migrations[i];
    const fullPath = path.join(rootPath, src.relativePath);
    let raw = '';
    try {
      raw = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    const beforeNames = new Set(Array.from(tables.values()).map((t) => t.name));
    const beforeColCounts = new Map(Array.from(tables.values()).map((t) => [t.name, t.columns.length]));

    parseSqlContent(raw, src.relativePath, tables, relations, enums);
    const detected = detectSqlDialect(raw);
    if (!dialect || (dialect === 'sql' && detected !== 'sql')) {
      dialect = detected;
    }

    const afterList = Array.from(tables.values()).sort((a, b) => a.name.localeCompare(b.name));
    const afterNames = new Set(afterList.map((t) => t.name));

    const addedTables = afterList.filter((t) => !beforeNames.has(t.name)).map((t) => t.name);
    const droppedTables = Array.from(beforeNames).filter((n) => !afterNames.has(n));
    const modifiedTables = afterList
      .filter((t) => beforeNames.has(t.name) && beforeColCounts.get(t.name) !== t.columns.length)
      .map((t) => t.name);

    const { rollbackSql } = lintSqlMigration(raw, src.relativePath, dialect);
    const clonedTables: DbTable[] = JSON.parse(JSON.stringify(afterList)) as DbTable[];
    const clonedRels: DbRelation[] = JSON.parse(JSON.stringify(relations)) as DbRelation[];
    const clonedEnums: DbEnum[] = JSON.parse(JSON.stringify(enums)) as DbEnum[];

    steps.push({
      index: i + 1,
      relativePath: src.relativePath,
      label: path.posix.basename(src.relativePath),
      addedTables,
      droppedTables,
      modifiedTables,
      rollbackSql,
      snapshot: {
        rootPath,
        dialect,
        sources: migrations.slice(0, i + 1),
        tables: clonedTables,
        relations: clonedRels,
        enums: clonedEnums,
        warnings: [],
        scanDurationMs: 0,
        migrationCount: i + 1,
      },
    });
  }

  return steps;
}
