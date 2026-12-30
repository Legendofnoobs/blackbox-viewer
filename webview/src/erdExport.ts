import type { DbSchemaResult } from './types';

function sanitizeId(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_');
}

export function exportToMermaid(schema: DbSchemaResult): string {
  const lines: string[] = ['erDiagram'];
  for (const rel of schema.relations) {
    const from = sanitizeId(rel.fromTable);
    const to = sanitizeId(rel.toTable);
    const op = rel.cardinality === '1:1' ? '||--||' : '}o--||';
    const label = `${rel.fromColumns.join(',')}`;
    lines.push(`  ${from} ${op} ${to} : "${label}"`);
  }
  for (const table of schema.tables) {
    lines.push(`  ${sanitizeId(table.name)} {`);
    for (const col of table.columns) {
      const cleanType = sanitizeId(col.type || 'string');
      const cleanName = sanitizeId(col.name);
      const flags = [
        col.primaryKey ? 'PK' : '',
        col.foreignKey ? 'FK' : '',
        col.unique && !col.primaryKey ? 'UK' : '',
      ].filter(Boolean);
      const suffix = flags.length > 0 ? ` ${flags.join(',')}` : '';
      lines.push(`    ${cleanType} ${cleanName}${suffix}`);
    }
    lines.push('  }');
  }
  return lines.join('\n');
}

export function exportToDbml(schema: DbSchemaResult): string {
  const blocks: string[] = [];
  for (const en of schema.enums) {
    blocks.push(
      [`Enum ${sanitizeId(en.name)} {`, ...en.values.map((v) => `  ${sanitizeId(v)}`), '}'].join('\n')
    );
  }
  for (const table of schema.tables) {
    const lines = [`Table ${sanitizeId(table.name)} {`];
    for (const col of table.columns) {
      const settings: string[] = [];
      if (col.primaryKey) settings.push('pk');
      if (col.unique && !col.primaryKey) settings.push('unique');
      if (!col.nullable && !col.primaryKey) settings.push('not null');
      if (col.defaultValue) settings.push(`default: \`${col.defaultValue}\``);
      const suffix = settings.length > 0 ? ` [${settings.join(', ')}]` : '';
      lines.push(`  ${sanitizeId(col.name)} ${col.type.replace(/\s+/g, '_')}${suffix}`);
    }
    if (table.indexes.length > 0) {
      lines.push('  indexes {');
      for (const idx of table.indexes) {
        const cols = idx.columns.length > 1 ? `(${idx.columns.join(', ')})` : idx.columns[0];
        lines.push(`    ${cols}${idx.unique ? ' [unique]' : ''}`);
      }
      lines.push('  }');
    }
    lines.push('}');
    blocks.push(lines.join('\n'));
  }
  for (const rel of schema.relations) {
    const op = rel.cardinality === '1:1' ? '-' : '>';
    const from = `${sanitizeId(rel.fromTable)}.${sanitizeId(rel.fromColumns[0] ?? 'id')}`;
    const to = `${sanitizeId(rel.toTable)}.${sanitizeId(rel.toColumns[0] ?? 'id')}`;
    const onDel = rel.onDelete ? ` [delete: ${rel.onDelete.toLowerCase()}]` : '';
    blocks.push(`Ref: ${from} ${op} ${to}${onDel}`);
  }
  return blocks.join('\n\n');
}

export function exportToSqlDdl(schema: DbSchemaResult): string {
  const blocks: string[] = [];
  for (const en of schema.enums) {
    const vals = en.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
    blocks.push(`CREATE TYPE ${sanitizeId(en.name)} AS ENUM (${vals});`);
  }
  for (const table of schema.tables) {
    const colLines: string[] = [];
    for (const col of table.columns) {
      const parts = [`  ${col.name}`, col.type || 'TEXT'];
      if (!col.nullable && !col.primaryKey) parts.push('NOT NULL');
      if (col.primaryKey && table.primaryKey.length === 1) parts.push('PRIMARY KEY');
      if (col.unique && !col.primaryKey) parts.push('UNIQUE');
      if (col.defaultValue) parts.push(`DEFAULT ${col.defaultValue}`);
      colLines.push(parts.join(' '));
    }
    if (table.primaryKey.length > 1) {
      colLines.push(`  PRIMARY KEY (${table.primaryKey.join(', ')})`);
    }
    for (const rel of schema.relations.filter((r) => r.fromTable === table.name)) {
      const onDel = rel.onDelete ? ` ON DELETE ${rel.onDelete}` : '';
      colLines.push(
        `  FOREIGN KEY (${rel.fromColumns.join(', ')}) REFERENCES ${rel.toTable}(${rel.toColumns.join(', ')})${onDel}`
      );
    }
    blocks.push(`CREATE TABLE ${table.name} (\n${colLines.join(',\n')}\n);`);
    for (const idx of table.indexes) {
      const name = idx.name ?? `idx_${table.name.toLowerCase()}_${idx.columns.join('_').toLowerCase()}`;
      blocks.push(`CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${table.name} (${idx.columns.join(', ')});`);
    }
  }
  return blocks.join('\n\n');
}
