import { execFile } from 'node:child_process';
import type { DbColumn, DbSchemaResult, DbTable } from './dbSchema';
import {
  parseActiveRecordContent,
  parseDieselContent,
  parseDjangoContent,
  parseDrizzleContent,
  parseGormContent,
  parseMongooseContent,
  parsePrismaContent,
  parseSequelizeContent,
  parseSqlAlchemyContent,
  parseSqlContent,
  parseTypeOrmContent,
  type DbEnum,
  type DbRelation,
} from './dbSchema';

export interface DbTableDiff {
  table: string;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  addedColumns: string[];
  removedColumns: string[];
  modifiedColumns: string[];
  destructive: boolean;
}

export interface DbSchemaDiffResult {
  baseRef: string;
  tables: DbTableDiff[];
  summary: {
    added: number;
    removed: number;
    modified: number;
    destructive: number;
  };
}

function columnsEqual(a: DbColumn, b: DbColumn): boolean {
  return (
    a.type === b.type &&
    a.nullable === b.nullable &&
    a.primaryKey === b.primaryKey &&
    a.unique === b.unique &&
    (a.defaultValue ?? '') === (b.defaultValue ?? '') &&
    (a.foreignKey?.table ?? '') === (b.foreignKey?.table ?? '') &&
    (a.foreignKey?.column ?? '') === (b.foreignKey?.column ?? '')
  );
}

export function diffDbSchemas(
  baseTables: DbTable[],
  currentTables: DbTable[],
  baseRef = 'HEAD'
): DbSchemaDiffResult {
  const baseMap = new Map(baseTables.map((t) => [t.name.toLowerCase(), t]));
  const currMap = new Map(currentTables.map((t) => [t.name.toLowerCase(), t]));
  const allKeys = new Set([...baseMap.keys(), ...currMap.keys()]);

  const tables: DbTableDiff[] = [];
  let added = 0;
  let removed = 0;
  let modified = 0;
  let destructive = 0;

  for (const key of allKeys) {
    const b = baseMap.get(key);
    const c = currMap.get(key);
    if (!b && c) {
      added++;
      tables.push({
        table: c.name,
        status: 'added',
        addedColumns: c.columns.map((col) => col.name),
        removedColumns: [],
        modifiedColumns: [],
        destructive: false,
      });
      continue;
    }
    if (b && !c) {
      removed++;
      destructive++;
      tables.push({
        table: b.name,
        status: 'removed',
        addedColumns: [],
        removedColumns: b.columns.map((col) => col.name),
        modifiedColumns: [],
        destructive: true,
      });
      continue;
    }
    if (!b || !c) continue;

    const bCols = new Map(b.columns.map((col) => [col.name.toLowerCase(), col]));
    const cCols = new Map(c.columns.map((col) => [col.name.toLowerCase(), col]));
    const addedColumns: string[] = [];
    const removedColumns: string[] = [];
    const modifiedColumns: string[] = [];
    let isDestructive = false;

    for (const [ck, col] of cCols.entries()) {
      const prev = bCols.get(ck);
      if (!prev) {
        addedColumns.push(col.name);
        if (!col.nullable && !col.defaultValue) {
          isDestructive = true;
        }
      } else if (!columnsEqual(prev, col)) {
        modifiedColumns.push(col.name);
        if (prev.type !== col.type || (prev.nullable && !col.nullable)) {
          isDestructive = true;
        }
      }
    }
    for (const [bk, col] of bCols.entries()) {
      if (!cCols.has(bk)) {
        removedColumns.push(col.name);
        isDestructive = true;
      }
    }

    if (addedColumns.length > 0 || removedColumns.length > 0 || modifiedColumns.length > 0) {
      modified++;
      if (isDestructive) destructive++;
      tables.push({
        table: c.name,
        status: 'modified',
        addedColumns,
        removedColumns,
        modifiedColumns,
        destructive: isDestructive,
      });
    }
  }

  return {
    baseRef,
    tables: tables.sort((a, b) => a.table.localeCompare(b.table)),
    summary: { added, removed, modified, destructive },
  };
}

function readGitFile(rootPath: string, ref: string, relativePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['show', `${ref}:./${relativePath}`],
      { cwd: rootPath, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve(null);
        } else {
          resolve(stdout);
        }
      }
    );
  });
}

export async function computeGitSchemaDiff(
  rootPath: string,
  currentSchema: DbSchemaResult,
  baseRef = 'HEAD'
): Promise<DbSchemaDiffResult> {
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const enums: DbEnum[] = [];

  for (const src of currentSchema.sources) {
    const raw = await readGitFile(rootPath, baseRef, src.relativePath);
    if (!raw) continue;
    switch (src.kind) {
      case 'prisma':
        parsePrismaContent(raw, src.relativePath, tables, relations, enums);
        break;
      case 'sql':
        parseSqlContent(raw, src.relativePath, tables, relations, enums);
        break;
      case 'drizzle':
        parseDrizzleContent(raw, src.relativePath, tables, relations);
        break;
      case 'mongoose':
        parseMongooseContent(raw, src.relativePath, tables, relations);
        break;
      case 'typeorm':
        parseTypeOrmContent(raw, src.relativePath, tables, relations);
        break;
      case 'sequelize':
        parseSequelizeContent(raw, src.relativePath, tables, relations);
        break;
      case 'sqlalchemy':
        parseSqlAlchemyContent(raw, src.relativePath, tables, relations);
        break;
      case 'django':
        parseDjangoContent(raw, src.relativePath, tables, relations);
        break;
      case 'activerecord':
        parseActiveRecordContent(raw, src.relativePath, tables, relations);
        break;
      case 'diesel':
        parseDieselContent(raw, src.relativePath, tables, relations);
        break;
      case 'gorm':
        parseGormContent(raw, src.relativePath, tables, relations);
        break;
    }
  }

  return diffDbSchemas(Array.from(tables.values()), currentSchema.tables, baseRef);
}
