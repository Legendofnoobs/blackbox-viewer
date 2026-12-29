import { execFile } from 'node:child_process';

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  author: string;
  relativeDate: string;
  subject: string;
}

export interface GitDiffResult {
  label: string;
  diffText: string;
  files: string[];
}

function runGit(rootPath: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd: rootPath, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve('');
        } else {
          resolve(stdout);
        }
      }
    );
  });
}

export async function listRecentCommits(
  rootPath: string,
  limit = 25,
  relativePath?: string
): Promise<GitCommitSummary[]> {
  if (!rootPath) {
    return [];
  }
  const args = [
    'log',
    `-n`,
    String(limit),
    '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s',
  ];
  if (relativePath) {
    args.push('--', relativePath);
  }
  const out = await runGit(rootPath, args);
  if (!out.trim()) {
    return [];
  }
  return out
    .trim()
    .split('\n')
    .map((line) => {
      const [hash, shortHash, author, relativeDate, ...rest] = line.split('\x1f');
      return {
        hash: hash ?? '',
        shortHash: shortHash ?? '',
        author: author ?? '',
        relativeDate: relativeDate ?? '',
        subject: rest.join(' ') ?? '',
      };
    })
    .filter((c) => Boolean(c.hash));
}

export async function getDiffForRef(
  rootPath: string,
  ref?: string,
  relativePath?: string
): Promise<GitDiffResult> {
  if (!rootPath) {
    return { label: 'Working tree', diffText: '', files: [] };
  }
  const args = ref
    ? ref === 'branch'
      ? ['diff', '--unified=3', 'main...HEAD']
      : ['show', '--unified=3', '--format=', ref]
    : ['diff', '--unified=3'];
  if (relativePath) {
    args.push('--', relativePath);
  }
  const diffText = await runGit(rootPath, args);
  const files: string[] = [];
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/b\/(.+)$/);
      if (m && !files.includes(m[1])) {
        files.push(m[1]);
      }
    }
  }
  const label = relativePath
    ? `${ref ?? 'Working tree'} · ${relativePath}`
    : ref === 'branch'
      ? 'Branch vs main'
      : ref
        ? `Commit ${ref.slice(0, 7)}`
        : 'Working tree';
  return { label, diffText, files };
}
