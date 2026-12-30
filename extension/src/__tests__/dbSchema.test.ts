import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  detectSqlDialect,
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
  type DbTable,
} from '../dbSchema';

test('parseSqlContent handles CREATE TABLE, ALTER TABLE, FK, ENUM, and DROP TABLE', () => {
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const enums: DbEnum[] = [];

  parseSqlContent(
    `
    CREATE TYPE order_status AS ENUM ('pending', 'paid', 'shipped');
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT
    );
    CREATE TABLE orders (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status order_status DEFAULT 'pending'
    );
    CREATE TABLE temp_notes (
      id INT PRIMARY KEY
    );
    `,
    'migrations/001_init.sql',
    tables,
    relations,
    enums
  );

  parseSqlContent(
    `
    ALTER TABLE orders ADD COLUMN total_cents INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN reviewer_id UUID;
    ALTER TABLE orders ADD CONSTRAINT fk_reviewer FOREIGN KEY (reviewer_id) REFERENCES users(id) ON DELETE SET NULL;
    CREATE UNIQUE INDEX idx_users_email ON users (email);
    DROP TABLE temp_notes;
    `,
    'migrations/002_alter.sql',
    tables,
    relations,
    enums
  );

  assert.equal(enums.length, 1);
  assert.deepEqual(enums[0].values, ['pending', 'paid', 'shipped']);
  assert.equal(tables.has('temp_notes'), false);
  const orders = tables.get('orders');
  assert.ok(orders);
  assert.ok(orders.columns.some((c) => c.name === 'total_cents' && !c.nullable));
  assert.equal(relations.length, 2);
  assert.equal(relations[0].fromTable, 'orders');
  assert.equal(relations[0].toTable, 'users');
  assert.equal(relations[0].onDelete, 'CASCADE');
  assert.equal(relations[1].onDelete, 'SET NULL');
});

test('parsePrismaContent parses real fixture schema.prisma with self-relation and composite PK', () => {
  const schemaPath = path.resolve(
    __dirname,
    '../../fixtures/showcase-app/task-manager/server/prisma/schema.prisma'
  );
  const raw = fs.readFileSync(schemaPath, 'utf8');
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const enums: DbEnum[] = [];

  const res = parsePrismaContent(raw, 'server/prisma/schema.prisma', tables, relations, enums);
  assert.equal(res.dialect, 'sqlite');
  assert.ok(tables.has('project'));
  assert.ok(tables.has('task'));
  assert.ok(tables.has('tasklabel'));

  const taskLabel = tables.get('tasklabel');
  assert.ok(taskLabel);
  assert.deepEqual(taskLabel.primaryKey, ['taskId', 'labelId']);

  const selfRel = relations.find((r) => r.fromTable === 'Task' && r.toTable === 'Task');
  assert.ok(selfRel, 'Expected Task self-relation for subtasks');
  assert.deepEqual(selfRel.fromColumns, ['parentId']);
});

test('parseDrizzleContent extracts tables, columns, and references', () => {
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];

  const res = parseDrizzleContent(
    `
    export const accounts = pgTable('accounts', {
      id: serial('id').primaryKey(),
      email: text('email').notNull().unique(),
    });
    export const sessions = pgTable('sessions', {
      id: text('id').primaryKey(),
      accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
    });
    `,
    'src/db/schema.ts',
    tables,
    relations
  );

  assert.equal(res.dialect, 'postgresql');
  assert.equal(tables.size, 2);
  assert.equal(relations.length, 1);
  assert.equal(relations[0].fromTable, 'sessions');
  assert.equal(relations[0].fromColumns[0], 'account_id');
  assert.equal(relations[0].toTable, 'accounts');
  assert.equal(relations[0].onDelete, 'cascade');
});

test('detectSqlDialect recognizes major SQL engines', () => {
  assert.equal(detectSqlDialect('CREATE TABLE t (id SERIAL PRIMARY KEY, meta JSONB);'), 'postgresql');
  assert.equal(detectSqlDialect('CREATE TABLE t (id INT AUTO_INCREMENT PRIMARY KEY) ENGINE=InnoDB;'), 'mysql');
  assert.equal(detectSqlDialect('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT);'), 'sqlite');
  assert.equal(detectSqlDialect('CREATE TABLE [dbo].[t] (id INT IDENTITY(1,1), name NVARCHAR(50));'), 'sqlserver');
  assert.equal(detectSqlDialect('CREATE TABLE t (id NUMBER(10), name VARCHAR2(50));'), 'oracle');
  assert.equal(detectSqlDialect('CREATE TABLE t (id UInt64) ENGINE = MergeTree() ORDER BY id;'), 'clickhouse');
});

test('parseMongooseContent extracts MongoDB collections and ObjectId refs', () => {
  const tables = new Map<string, DbTable>();
  const relations: DbRelation[] = [];
  const res = parseMongooseContent(
    `
    const userSchema = new mongoose.Schema({
      email: { type: String, required: true, unique: true },
    });
    const postSchema = new Schema({
      title: { type: String, required: true },
      author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    });
    export const User = mongoose.model('User', userSchema);
    export const Post = mongoose.model('Post', postSchema);
    `,
    'src/models/blog.ts',
    tables,
    relations
  );
  assert.equal(res.dialect, 'mongodb');
  assert.ok(tables.has('user'));
  assert.ok(tables.has('post'));
  assert.equal(relations.length, 1);
  assert.equal(relations[0].fromTable, 'Post');
  assert.equal(relations[0].toTable, 'User');
});

test('parseTypeOrmContent, parseSequelizeContent, parseSqlAlchemyContent, parseDjangoContent, parseActiveRecordContent, parseDieselContent, and parseGormContent parse schemas', () => {
  // TypeORM
  const toTables = new Map<string, DbTable>();
  const toRels: DbRelation[] = [];
  parseTypeOrmContent(
    `@Entity('items') export class Item { @PrimaryGeneratedColumn() id!: number; @ManyToOne(() => Order) order!: Order; }`,
    'src/entities/item.ts',
    toTables,
    toRels
  );
  assert.ok(toTables.has('items'));
  assert.equal(toRels[0]?.toTable, 'Order');

  // Sequelize
  const sqTables = new Map<string, DbTable>();
  const sqRels: DbRelation[] = [];
  parseSequelizeContent(
    `sequelize.define('invoices', { id: { type: DataTypes.INTEGER, primaryKey: true }, userId: { type: DataTypes.INTEGER, references: { model: 'users', key: 'id' } } })`,
    'src/models/invoice.js',
    sqTables,
    sqRels
  );
  assert.ok(sqTables.has('invoices'));
  assert.equal(sqRels[0]?.toTable, 'users');

  // SQLAlchemy
  const saTables = new Map<string, DbTable>();
  const saRels: DbRelation[] = [];
  parseSqlAlchemyContent(
    `class Order(Base):\n    __tablename__ = 'orders'\n    id = Column(Integer, primary_key=True)\n    user_id = Column(Integer, ForeignKey('users.id'), nullable=False)\n`,
    'app/models.py',
    saTables,
    saRels
  );
  assert.ok(saTables.has('orders'));
  assert.equal(saRels[0]?.toTable, 'users');

  // Django
  const djTables = new Map<string, DbTable>();
  const djRels: DbRelation[] = [];
  parseDjangoContent(
    `class Comment(models.Model):\n    body = models.TextField()\n    post = models.ForeignKey('Post', on_delete=models.CASCADE)\n`,
    'blog/models.py',
    djTables,
    djRels
  );
  assert.ok(djTables.has('comment'));
  assert.equal(djRels[0]?.toTable, 'Post');

  // ActiveRecord
  const arTables = new Map<string, DbTable>();
  const arRels: DbRelation[] = [];
  parseActiveRecordContent(
    `create_table "comments" do |t|\n  t.text "body", null: false\n  t.references :post, foreign_key: true\nend\n`,
    'db/schema.rb',
    arTables,
    arRels
  );
  assert.ok(arTables.has('comments'));
  assert.equal(arRels[0]?.toTable, 'posts');

  // Diesel
  const dsTables = new Map<string, DbTable>();
  const dsRels: DbRelation[] = [];
  parseDieselContent(
    `diesel::table! {\n  posts (id) {\n    id -> Int4,\n    user_id -> Int4,\n  }\n}\njoinable!(posts -> users (user_id));`,
    'src/schema.rs',
    dsTables,
    dsRels
  );
  assert.ok(dsTables.has('posts'));
  assert.equal(dsRels[0]?.toTable, 'users');

  // GORM
  const goTables = new Map<string, DbTable>();
  const goRels: DbRelation[] = [];
  parseGormContent(
    `type Profile struct {\n\tID uint \`gorm:"primaryKey"\`\n\tUserID uint \`gorm:"not null"\`\n\tUser User \`gorm:"foreignKey:UserID"\`\n}`,
    'models/profile.go',
    goTables,
    goRels
  );
  assert.ok(goTables.has('profile'));
  assert.equal(goRels[0]?.toTable, 'User');
});
