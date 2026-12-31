import { execFile, spawn } from 'node:child_process';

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
const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/~^@:{}-]+$/;

function isSafeGitRef(ref: string): boolean {
  if (!ref || ref.startsWith('-') || ref.length > 200) {
    return false;
  }
  return SAFE_GIT_REF_RE.test(ref);
}

function runGit(rootPath: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotePath=false', ...args],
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

function runGitStreamTruncated(
  rootPath: string,
  args: string[],
  maxLines: number
): Promise<{ text: string; totalLines: number; truncated: boolean }> {
  return new Promise((resolve) => {
    const proc = spawn('git', ['-c', 'core.quotePath=false', ...args], {
      cwd: rootPath,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const collected: string[] = [];
    let totalLines = 0;
    let truncated = false;
    let remainder = '';
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (remainder && !truncated) {
        totalLines++;
        if (collected.length < maxLines) {
          collected.push(remainder);
        } else {
          truncated = true;
        }
      }
      resolve({ text: collected.join('\n'), totalLines, truncated });
    };

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      const data = remainder + chunk;
      const lines = data.split('\n');
      remainder = lines.pop() ?? '';
      for (const line of lines) {
        totalLines++;
        if (collected.length < maxLines) {
          collected.push(line);
        } else {
          truncated = true;
          proc.kill();
          finish();
          return;
        }
      }
    });

    proc.on('error', finish);
    proc.on('close', finish);
  });
}

const defaultBranchCache = new Map<string, string>();

async function resolveDefaultBranch(rootPath: string): Promise<string> {
  const cached = defaultBranchCache.get(rootPath);
  if (cached) {
    return cached;
  }
  const sym = (await runGit(rootPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
  if (sym && isSafeGitRef(sym)) {
    defaultBranchCache.set(rootPath, sym);
    return sym;
  }
  const candidates = ['main', 'master', 'develop', 'trunk'];
  const checks = await Promise.all(
    candidates.map(async (candidate) => ({
      candidate,
      ok: Boolean((await runGit(rootPath, ['rev-parse', '--verify', candidate])).trim()),
    }))
  );
  const found = checks.find((c) => c.ok)?.candidate;
  if (found) {
    defaultBranchCache.set(rootPath, found);
    return found;
  }
  const hasPrev = (await runGit(rootPath, ['rev-parse', '--verify', 'HEAD~1'])).trim();
  const result = hasPrev ? 'HEAD~1' : 'HEAD';
  defaultBranchCache.set(rootPath, result);
  return result;
}

export async function listRecentCommits(
  rootPath: string,
  limit = 25,
  relativePath?: string
): Promise<GitCommitSummary[]> {
  if (!rootPath) {
    return [];
  }
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const args = [
    'log',
    '-n',
    String(safeLimit),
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
  let diffArgs: string[];
  let nameArgs: string[];
  let refLabel: string;
  if (ref === 'branch') {
    const base = await resolveDefaultBranch(rootPath);
    diffArgs = ['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', `${base}...HEAD`];
    nameArgs = ['diff', '--name-only', '-z', `${base}...HEAD`];
    refLabel = `Branch vs ${base}`;
  } else if (ref === 'staged') {
    diffArgs = ['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', '--cached'];
    nameArgs = ['diff', '--name-only', '-z', '--cached'];
    refLabel = 'Staged changes';
  } else if (ref === 'unstaged') {
    diffArgs = ['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3'];
    nameArgs = ['diff', '--name-only', '-z'];
    refLabel = 'Unstaged changes';
  } else if (ref) {
    if (!isSafeGitRef(ref)) {
      return {
        label: 'Invalid git ref',
        diffText: '',
        files: [],
        truncated: false,
        totalLines: 0,
      };
    }
    diffArgs = ['show', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', '--format=', '--end-of-options', ref];
    nameArgs = ['show', '--name-only', '--format=', '-z', '--end-of-options', ref];
    refLabel = `Commit ${ref.slice(0, 7)}`;
  } else {
    diffArgs = ['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', 'HEAD'];
    nameArgs = ['diff', '--name-only', '-z', 'HEAD'];
    refLabel = 'Working tree (vs HEAD)';
  }
  if (relativePath) {
    diffArgs.push('--', relativePath);
    nameArgs.push('--', relativePath);
  }

  let [diffRes, namesRaw] = await Promise.all([
    runGitStreamTruncated(rootPath, diffArgs, MAX_DIFF_LINES),
    runGit(rootPath, nameArgs),
  ]);

  if (!ref && !diffRes.text.trim()) {
    const fallbackDiff = ['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3'];
    const fallbackNames = ['diff', '--name-only', '-z'];
    if (relativePath) {
      fallbackDiff.push('--', relativePath);
      fallbackNames.push('--', relativePath);
    }
    [diffRes, namesRaw] = await Promise.all([
      runGitStreamTruncated(rootPath, fallbackDiff, MAX_DIFF_LINES),
      runGit(rootPath, fallbackNames),
    ]);
  }

  const files = Array.from(new Set(namesRaw.split('\0').filter(Boolean)));
  const label = relativePath ? `${refLabel} · ${relativePath}` : refLabel;
  return {
    label,
    diffText: diffRes.text,
    files,
    truncated: diffRes.truncated,
    totalLines: diffRes.totalLines,
  };
}

export async function getChangedFilesAgainstBase(
  rootPath: string,
  requestedBase: string
): Promise<{ baseRef: string; files: string[] }> {
  const baseRef =
    requestedBase && isSafeGitRef(requestedBase)
      ? requestedBase
      : await resolveDefaultBranch(rootPath);
  let namesRaw = '';
  if (baseRef === 'HEAD') {
    namesRaw = await runGit(rootPath, ['diff', '--name-only', '-z', 'HEAD']);
  } else {
    namesRaw = await runGit(rootPath, ['diff', '--name-only', '-z', `${baseRef}...HEAD`]);
    if (!namesRaw.trim()) {
      namesRaw = await runGit(rootPath, ['diff', '--name-only', '-z', baseRef]);
    }
  }
  const files = Array.from(new Set(namesRaw.split('\0').filter(Boolean))).map((f) =>
    f.replace(/\\/g, '/')
  );
  return { baseRef, files };
}
