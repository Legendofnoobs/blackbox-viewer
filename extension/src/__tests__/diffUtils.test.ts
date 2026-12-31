import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLineDiff,
  computeNewFileDiff,
  computeTextPatch,
  hasImportChange,
  normalizeLf,
} from '../diffUtils';

test('normalizeLf converts CRLF to LF', () => {
  assert.equal(normalizeLf('a\r\nb\r\nc'), 'a\nb\nc');
  assert.equal(normalizeLf('a\nb\nc'), 'a\nb\nc');
});

test('computeNewFileDiff marks lines as added', () => {
  const empty = computeNewFileDiff('');
  assert.equal(empty.addedLines, 0);
  assert.equal(empty.changedLines.length, 0);

  const res = computeNewFileDiff('line1\nline2\nline3');
  assert.equal(res.addedLines, 3);
  assert.equal(res.removedLines, 0);
  assert.deepEqual(res.changedLines, [
    { line: 1, kind: 'added' },
    { line: 2, kind: 'added' },
    { line: 3, kind: 'added' },
  ]);
});

test('computeLineDiff detects added, removed, and modified lines', () => {
  const res = computeLineDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
  assert.equal(res.addedLines, 2);
  assert.equal(res.removedLines, 1);
  assert.ok(res.changedLines.length >= 1);
});

test('hasImportChange detects import additions and ignores body edits', () => {
  assert.equal(hasImportChange('const x = 1;\n', 'import fs from "node:fs";\nconst x = 1;\n'), true);
  assert.equal(hasImportChange('const x = 1;\n', 'const x = 2;\n'), false);
});

test('computeTextPatch round-trips cleanly', () => {
  const prev = 'hello world!';
  const next = 'hello blackbox!';
  const patch = computeTextPatch(prev, next);
  const applied = prev.slice(0, patch.start) + patch.insertText + prev.slice(patch.oldEnd);
  assert.equal(applied, next);
});
