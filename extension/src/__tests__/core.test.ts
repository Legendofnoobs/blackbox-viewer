import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isNoisePath, normalizePathCase, resolveWithinRoot, toRelativePosix } from '../pathUtils';
import { WorkspaceMetadataStore } from '../workspaceState';

test('isNoisePath detects excluded ecosystem directories', () => {
  assert.equal(isNoisePath('node_modules/pkg/index.js'), true);
  assert.equal(isNoisePath('apps/web/.next/chunk.js'), true);
  assert.equal(isNoisePath('vendor/github.com/pkg/foo.go'), true);
  assert.equal(isNoisePath('src/components/Button.tsx'), false);
});

test('normalizePathCase uppercases Windows drive letters', () => {
  assert.equal(normalizePathCase('c:\\Users\\dev\\repo'), 'C:\\Users\\dev\\repo');
  assert.equal(normalizePathCase('/Users/dev/repo'), '/Users/dev/repo');
});

test('toRelativePosix rejects paths outside root', () => {
  const root = path.resolve(os.tmpdir(), 'bb-rel-root');
  assert.equal(toRelativePosix(root, path.join(root, 'src', 'app.ts')), 'src/app.ts');
  assert.equal(toRelativePosix(root, path.resolve(root, '..', 'outside.ts')), null);
});

test('resolveWithinRoot blocks traversal and symlink escapes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-out-'));
  try {
    const insideFile = path.join(root, 'ok.ts');
    const outsideFile = path.join(outside, 'secret.ts');
    fs.writeFileSync(insideFile, 'export const ok = true;\n');
    fs.writeFileSync(outsideFile, 'export const secret = true;\n');
    fs.symlinkSync(outsideFile, path.join(root, 'escape.ts'));

    assert.ok(resolveWithinRoot(root, 'ok.ts'));
    assert.equal(resolveWithinRoot(root, '../outside.ts'), null);
    assert.equal(resolveWithinRoot(root, '/etc/passwd'), null);
    assert.equal(resolveWithinRoot(root, 'escape.ts'), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('WorkspaceMetadataStore persists schemaVersion, notes, and flows', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-meta-'));
  try {
    const store = new WorkspaceMetadataStore(root);
    store.setNote('src/app.ts', 'Entry point');
    store.upsertFlow({ name: 'Login', fromPath: 'src/login.ts', mode: 'forward' });

    const loaded = store.load();
    assert.equal(loaded.schemaVersion, 1);
    assert.equal(loaded.notes['src/app.ts'], 'Entry point');
    assert.equal(loaded.savedFlows.length, 1);
    assert.equal(loaded.savedFlows[0].name, 'Login');

    // Forbidden prototype keys are ignored
    store.setNote('__proto__', 'bad');
    assert.equal(Object.prototype.hasOwnProperty.call(store.load().notes, '__proto__'), false);

    store.deleteFlow('Login');
    assert.equal(store.load().savedFlows.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
