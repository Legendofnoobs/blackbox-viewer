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
]);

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
  const rel = path.relative(rootPath, fsPath);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join('/');
}

/**
 * Resolves a workspace-relative path safely within `rootPath`.
 * Rejects absolute paths, null bytes, empty strings, and `..` traversal escaping the root.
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
  return resolvedTarget;
}
