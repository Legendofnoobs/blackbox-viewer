function isLikelySeedSql(relativePath: string): boolean {
  const base = relativePath.toLowerCase().split('/').pop() ?? '';
  return base.includes('seed') || base.includes('fixture') || base.includes('sample');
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
