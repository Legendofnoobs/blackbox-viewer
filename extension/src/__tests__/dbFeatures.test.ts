import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDbSchema, detectPiiCategory, lintSqlMigration } from '../dbAnalyzer';
import { diffDbSchemas } from '../dbDiff';
import { computeLiveDrift } from '../dbLiveClient';
import { parseSqlContent, type DbEnum, type DbRelation, type DbSchemaResult, type DbTable } from '../dbSchema';

test('detectPiiCategory identifies sensitive columns', () => {
  assert.equal(detectPiiCategory('email'), 'email');
  assert.equal(detectPiiCategory('password_hash'), 'credential');
  assert.equal(detectPiiCategory('ssn'), 'gov-id');
  assert.equal(detectPiiCategory('phone'), 'phone');
  assert.equal(detectPiiCategory('title'), undefined);
});

test('lintSqlMigration flags NOT NULL without default, non-concurrent index, and destructive drops', () => {
  const res = lintSqlMigration(
    `
    ALTER TABLE orders ADD COLUMN region TEXT NOT NULL;
    CREATE INDEX idx_orders_region ON orders (region);
    DROP TABLE old_logs;
    `,
    'migrations/003_risk.sql',
    'postgresql'
  );
  assert.ok(res.diagnostics.some((d) => d.kind === 'add-not-null-no-default'));
  assert.ok(res.diagnostics.some((d) => d.kind === 'index-not-concurrent'));
  assert.ok(res.diagnostics.some((d) => d.kind === 'destructive-drop'));
  assert.ok(res.rollbackSql.includes('DROP COLUMN IF EXISTS region'));
  assert.ok(res.rollbackSql.includes('DROP INDEX IF EXISTS idx_orders_region'));
});

test('analyzeDbSchema detects missing FK index, missing PK, PII, and RLS gaps', () => {
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const enums: DbEnum[] = [];
  parseSqlContent(
    `
    CREATE TABLE users (id UUID PRIMARY KEY, email TEXT NOT NULL);
    CREATE TABLE notes (user_id UUID REFERENCES users(id), body TEXT);
    ALTER TABLE users ENABLE ROW LEVEL SECURITY;
    `,
    'schema.sql',
    tables,
    relations,
    enums
  );
  const res = analyzeDbSchema(Array.from(tables.values()), relations, [], 'postgresql');
  assert.ok(res.diagnostics.some((d) => d.kind === 'missing-pk' && d.table === 'notes'));
  assert.ok(res.diagnostics.some((d) => d.kind === 'missing-fk-index' && d.table === 'notes'));
  assert.ok(res.diagnostics.some((d) => d.kind === 'pii-column' && d.column === 'email'));
  assert.ok(res.diagnostics.some((d) => d.kind === 'missing-rls' && d.table === 'notes'));
  assert.ok(res.healthScore < 100);
});

test('diffDbSchemas and computeLiveDrift detect added, removed, and modified tables/columns', () => {
  const baseTables: DbTable[] = [
    {
      name: 'users',
      sourcePath: 'schema.sql',
      line: 1,
      primaryKey: ['id'],
      indexes: [],
      columns: [
        { name: 'id', type: 'UUID', nullable: false, primaryKey: true, unique: true },
        { name: 'legacy', type: 'TEXT', nullable: true, primaryKey: false, unique: false },
      ],
    },
  ];
  const currTables: DbTable[] = [
    {
      name: 'users',
      sourcePath: 'schema.sql',
      line: 1,
      primaryKey: ['id'],
      indexes: [],
      columns: [
        { name: 'id', type: 'UUID', nullable: false, primaryKey: true, unique: true },
        { name: 'email', type: 'TEXT', nullable: false, primaryKey: false, unique: true },
      ],
    },
    {
      name: 'sessions',
      sourcePath: 'schema.sql',
      line: 10,
      primaryKey: ['id'],
      indexes: [],
      columns: [{ name: 'id', type: 'UUID', nullable: false, primaryKey: true, unique: true }],
    },
  ];

  const diff = diffDbSchemas(baseTables, currTables, 'HEAD');
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.summary.modified, 1);
  assert.equal(diff.summary.destructive, 1);

  const schema: DbSchemaResult = {
    rootPath: '/tmp',
    dialect: 'postgresql',
    sources: [],
    tables: currTables,
    relations: [],
    enums: [],
    warnings: [],
    scanDurationMs: 0,
  };
  const drift = computeLiveDrift(schema, [
    { name: 'users', rowCount: 42, columns: [{ name: 'id', type: 'uuid', nullable: false }] },
  ]);
  assert.ok(drift.some((d) => d.table === 'users' && d.status === 'drifted'));
  assert.ok(drift.some((d) => d.table === 'sessions' && d.status === 'missing-in-db'));
});
