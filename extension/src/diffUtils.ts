export interface ChangedLine {
  line: number;
  kind: 'added' | 'modified' | 'deleted';
}

export interface DiffRow {
  kind: 'context' | 'del' | 'add';
  text: string;
  oldLine?: number;
  newLine?: number;
  span?: [number, number];
}

export function normalizeLf(text: string): string {
  return text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text;
}

export function computeInlineSpan(oldText: string, newText: string): { oldSpan?: [number, number]; newSpan?: [number, number] } {
  const minLen = Math.min(oldText.length, newText.length);
  let pre = 0;
  while (pre < minLen && oldText.charCodeAt(pre) === newText.charCodeAt(pre)) {
    pre++;
  }
  let suf = 0;
  while (
    suf < minLen - pre &&
    oldText.charCodeAt(oldText.length - 1 - suf) === newText.charCodeAt(newText.length - 1 - suf)
  ) {
    suf++;
  }
  const oldEnd = oldText.length - suf;
  const newEnd = newText.length - suf;
  return {
    oldSpan: oldEnd > pre ? [pre, oldEnd] : undefined,
    newSpan: newEnd > pre ? [pre, newEnd] : undefined,
  };
}

export function computeNewFileDiff(
  next: string
): { addedLines: number; removedLines: number; changedLines: ChangedLine[]; diffRows?: DiffRow[] } {
  if (next.length === 0) {
    return { addedLines: 0, removedLines: 0, changedLines: [] };
  }
  const lines = next.split('\n');
  const changedLines: ChangedLine[] = [];
  for (let i = 0; i < lines.length && changedLines.length < 120; i++) {
    changedLines.push({ line: i + 1, kind: 'added' });
  }
  const diffRows: DiffRow[] | undefined =
    lines.length <= 1200
      ? lines.map((text, idx) => ({ kind: 'add' as const, text, newLine: idx + 1 }))
      : undefined;
  return {
    addedLines: lines.length,
    removedLines: 0,
    changedLines,
    diffRows,
  };
}

export function computeLineDiff(
  prev: string,
  next: string
): { addedLines: number; removedLines: number; changedLines: ChangedLine[]; diffRows?: DiffRow[] } {
  const a = prev.split('\n');
  const b = next.split('\n');
  const minLen = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  if (midA.length === 0 && midB.length === 0) {
    return { addedLines: 0, removedLines: 0, changedLines: [] };
  }

  // Exact LCS diff for normal-sized middle sections
  if (midA.length * midB.length <= 250_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] =
          midA[i] === midB[j]
            ? dp[(i + 1) * stride + (j + 1)] + 1
            : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }

    const ops: Array<{ kind: 'match' | 'del' | 'add'; oldIdx: number; newIdx: number }> = [];
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midA[i] === midB[j]) {
        ops.push({ kind: 'match', oldIdx: i, newIdx: j });
        i++;
        j++;
      } else if (i < m && (j >= n || dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])) {
        ops.push({ kind: 'del', oldIdx: i, newIdx: j });
        i++;
      } else {
        ops.push({ kind: 'add', oldIdx: i, newIdx: j });
        j++;
      }
    }

    const changedLines: ChangedLine[] = [];
    const buildRows = a.length + b.length <= 1200;
    const diffRows: DiffRow[] = [];
    if (buildRows) {
      for (let k = 0; k < prefix; k++) {
        diffRows.push({ kind: 'context', text: b[k], oldLine: k + 1, newLine: k + 1 });
      }
    }

    let addedLines = 0;
    let removedLines = 0;
    let p = 0;
    while (p < ops.length) {
      if (ops[p].kind === 'match') {
        if (buildRows) {
          const oi = prefix + ops[p].oldIdx;
          const ni = prefix + ops[p].newIdx;
          diffRows.push({ kind: 'context', text: b[ni], oldLine: oi + 1, newLine: ni + 1 });
        }
        p++;
        continue;
      }
      const dels: Array<{ oldIdx: number; newIdx: number }> = [];
      const adds: number[] = [];
      while (p < ops.length && ops[p].kind === 'del') {
        dels.push({ oldIdx: ops[p].oldIdx, newIdx: ops[p].newIdx });
        p++;
      }
      while (p < ops.length && ops[p].kind === 'add') {
        adds.push(ops[p].newIdx);
        p++;
      }

      removedLines += dels.length;
      addedLines += adds.length;

      if (buildRows) {
        const pairCount = Math.min(dels.length, adds.length);
        const delSpans: Array<[number, number] | undefined> = [];
        const addSpans: Array<[number, number] | undefined> = [];
        for (let k = 0; k < pairCount; k++) {
          const sp = computeInlineSpan(midA[dels[k].oldIdx], midB[adds[k]]);
          delSpans.push(sp.oldSpan);
          addSpans.push(sp.newSpan);
        }
        for (let k = 0; k < dels.length; k++) {
          const oi = dels[k].oldIdx;
          diffRows.push({
            kind: 'del',
            text: midA[oi],
            oldLine: prefix + oi + 1,
            span: delSpans[k],
          });
        }
        for (let k = 0; k < adds.length; k++) {
          const ni = adds[k];
          diffRows.push({
            kind: 'add',
            text: midB[ni],
            newLine: prefix + ni + 1,
            span: addSpans[k],
          });
        }
      }

      if (adds.length === 0 && dels.length > 0) {
        if (changedLines.length < 120) {
          const anchorLine = Math.min(
            Math.max(1, b.length),
            Math.max(1, prefix + dels[0].newIdx + 1)
          );
          if (!changedLines.some((c) => c.line === anchorLine)) {
            changedLines.push({ line: anchorLine, kind: 'deleted' });
          }
        }
      } else {
        for (let k = 0; k < adds.length && changedLines.length < 120; k++) {
          changedLines.push({
            line: prefix + adds[k] + 1,
            kind: k < dels.length ? 'modified' : 'added',
          });
        }
        if (dels.length > adds.length && changedLines.length < 120) {
          const anchorLine = Math.min(
            Math.max(1, b.length),
            Math.max(1, prefix + adds[adds.length - 1] + 2)
          );
          if (!changedLines.some((c) => c.line === anchorLine)) {
            changedLines.push({ line: anchorLine, kind: 'deleted' });
          }
        }
      }
    }

    if (buildRows) {
      for (let k = 0; k < suffix; k++) {
        const oi = a.length - suffix + k;
        const ni = b.length - suffix + k;
        diffRows.push({ kind: 'context', text: b[ni], oldLine: oi + 1, newLine: ni + 1 });
      }
    }

    return {
      addedLines,
      removedLines,
      changedLines,
      diffRows: buildRows && (addedLines > 0 || removedLines > 0) ? diffRows : undefined,
    };
  }

  // Fallback for very large diffs
  const addedLines = midB.length;
  const removedLines = midA.length;
  const changedLines: ChangedLine[] = [];
  const endNew = b.length - suffix;
  const oldChangedEnd = a.length - suffix;
  if (removedLines > 0 && endNew === prefix) {
    const anchorLine = Math.min(Math.max(1, b.length), Math.max(1, prefix + 1));
    changedLines.push({ line: anchorLine, kind: 'deleted' });
  } else {
    for (let i = prefix; i < endNew && changedLines.length < 120; i++) {
      changedLines.push({
        line: i + 1,
        kind: i < oldChangedEnd ? 'modified' : 'added',
      });
    }
    if (removedLines > addedLines && endNew < oldChangedEnd && changedLines.length < 120) {
      const anchorLine = Math.min(Math.max(1, b.length), Math.max(1, endNew + 1));
      if (!changedLines.some((c) => c.line === anchorLine)) {
        changedLines.push({ line: anchorLine, kind: 'deleted' });
      }
    }
  }
  return { addedLines, removedLines, changedLines };
}

const IMPORT_LINE_RE =
  /^\s*(import\b|export\b.*\bfrom\b|from\s+\S+\s+import\b|use\s+|pub(?:\([^)]*\))?\s+use\s+|mod\s+|.*require\s*\()/;

export function hasImportChange(prev: string, next: string): boolean {
  if (prev === next) {
    return false;
  }
  const a = prev.split('\n');
  const b = next.split('\n');
  const minLen = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  const endOld = a.length - suffix;
  for (let i = prefix; i < endOld && i - prefix < 80; i++) {
    if (IMPORT_LINE_RE.test(a[i] ?? '')) {
      return true;
    }
  }
  const endNew = b.length - suffix;
  for (let i = prefix; i < endNew && i - prefix < 80; i++) {
    if (IMPORT_LINE_RE.test(b[i] ?? '')) {
      return true;
    }
  }
  return false;
}

export function computeTextPatch(
  prev: string,
  next: string
): { start: number; oldEnd: number; insertText: string } {
  const minLen = Math.min(prev.length, next.length);
  let start = 0;
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start++;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }
  return {
    start,
    oldEnd: prevEnd,
    insertText: next.slice(start, nextEnd),
  };
}
