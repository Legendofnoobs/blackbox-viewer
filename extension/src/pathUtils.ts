import * as fs from 'node:fs';
import * as path from 'node:path';

const NOISE_DIRS = new Set([
  '.git',
  '.blackbox',
  'node_modules',
  'target',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  'coverage',
  '.pnpm-store',
  '.idea',
  '.vscode-test',
  'vendor',
  '.gradle',
  'pods',
  '.terraform',
  '.svelte-kit',
  '.angular',
  '.dart_tool',
  'bin',
  'obj',
]);

/**
 * Normalizes Windows drive letter casing (`c:\` -> `C:\`) so strict comparisons match.
 */
export function normalizePathCase(p: string): string {
  if (/^[a-z]:[\\/]/.test(p)) {
    return p[0].toUpperCase() + p.slice(1);
  }
  return p;
}

/**
 * Checks whether a workspace-relative POSIX path points inside a known noise directory.
 * Always expects POSIX separators (`/`).
 */
export function isNoisePath(relPosix: string): boolean {
  const segments = relPosix.toLowerCase().split('/');
  for (let i = 0; i < segments.length; i++) {
    if (NOISE_DIRS.has(segments[i])) {
      return true;
    }
  }
  return false;
}

/**
 * Converts an absolute filesystem path into a workspace-relative POSIX path,
 * or returns `null` if it escapes `rootPath` (including Windows cross-drive paths).
 */
export function toRelativePosix(rootPath: string, fsPath: string): string | null {
  if (!rootPath || !fsPath) {
    return null;
  }
  const rel = path.relative(normalizePathCase(rootPath), normalizePathCase(fsPath));
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join('/');
}

const realRootCache = new Map<string, string>();

function getRealRoot(resolvedRoot: string): string {
  const cached = realRootCache.get(resolvedRoot);
  if (cached !== undefined) {
    return cached;
  }
  const real = fs.realpathSync(resolvedRoot);
  if (realRootCache.size > 16) {
    realRootCache.clear();
  }
  realRootCache.set(resolvedRoot, real);
  return real;
}

/**
 * Resolves a workspace-relative path safely within `rootPath`.
 * Rejects absolute paths, null bytes, empty strings, `..` traversal, and symlinks escaping root.
 */
export function resolveWithinRoot(rootPath: string, relativePath: string): string | null {
  if (!rootPath || !relativePath || relativePath.includes('\0')) {
    return null;
  }
  if (path.isAbsolute(relativePath)) {
    return null;
  }
  const resolvedRoot = path.resolve(rootPath);
  const resolvedTarget = path.resolve(resolvedRoot, relativePath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  try {
    const realRoot = getRealRoot(resolvedRoot);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRel = path.relative(realRoot, realTarget);
    if (!realRel || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
      return null;
    }
    return realTarget;
  } catch {
    return null;
  }
}
