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
  truncated?: boolean;
  totalLines?: number;
}

const MAX_DIFF_LINES = 1200;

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

async function resolveDefaultBranch(rootPath: string): Promise<string> {
  const sym = (await runGit(rootPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
  if (sym) {
    return sym;
  }
  for (const candidate of ['main', 'master', 'develop', 'trunk']) {
    const verify = (await runGit(rootPath, ['rev-parse', '--verify', candidate])).trim();
    if (verify) {
      return candidate;
    }
  }
  const hasPrev = (await runGit(rootPath, ['rev-parse', '--verify', 'HEAD~1'])).trim();
  return hasPrev ? 'HEAD~1' : 'HEAD';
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
    return { label: 'Working tree', diffText: '', files: [], truncated: false, totalLines: 0 };
  }
  let args: string[];
  let refLabel: string;
  if (ref === 'branch') {
    const base = await resolveDefaultBranch(rootPath);
    args = ['diff', '--unified=3', `${base}...HEAD`];
    refLabel = `Branch vs ${base}`;
  } else if (ref === 'staged') {
    args = ['diff', '--unified=3', '--cached'];
    refLabel = 'Staged changes';
  } else if (ref === 'unstaged') {
    args = ['diff', '--unified=3'];
    refLabel = 'Unstaged changes';
  } else if (ref) {
    args = ['show', '--unified=3', '--format=', ref];
    refLabel = `Commit ${ref.slice(0, 7)}`;
  } else {
    // Working tree: show both staged and unstaged changes against HEAD
    args = ['diff', '--unified=3', 'HEAD'];
    refLabel = 'Working tree (vs HEAD)';
  }
  if (relativePath) {
    args.push('--', relativePath);
  }
  let rawDiff = await runGit(rootPath, args);
  if (!ref && !rawDiff.trim()) {
    // Fallback for repos without an initial commit
    const fallbackArgs = ['diff', '--unified=3'];
    if (relativePath) {
      fallbackArgs.push('--', relativePath);
    }
    rawDiff = await runGit(rootPath, fallbackArgs);
  }
  const files: string[] = [];
  const allLines = rawDiff.split('\n');
  for (const line of allLines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/b\/(.+)$/);
      if (m && !files.includes(m[1])) {
        files.push(m[1]);
      }
    }
  }
  const totalLines = allLines.length;
  const truncated = totalLines > MAX_DIFF_LINES;
  const diffText = truncated ? allLines.slice(0, MAX_DIFF_LINES).join('\n') : rawDiff;
  const label = relativePath ? `${refLabel} · ${relativePath}` : refLabel;
  return { label, diffText, files, truncated, totalLines };
}
