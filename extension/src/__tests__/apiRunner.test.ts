import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  diffAgainstSnapshot,
  diffJsonValues,
  loadApiSnapshot,
  saveApiSnapshot,
  signWebhookPayload,
} from '../apiRunner';

test('signWebhookPayload produces expected headers for hmac, github, and stripe', () => {
  const hmac = signWebhookPayload('{"ok":true}', 'secret', 'hmac');
  assert.ok(hmac['X-Webhook-Signature']?.length === 64);

  const gh = signWebhookPayload('{"ok":true}', 'secret', 'github');
  assert.ok(gh['X-Hub-Signature-256']?.startsWith('sha256='));

  const stripe = signWebhookPayload('{"ok":true}', 'secret', 'stripe');
  assert.ok(stripe['Stripe-Signature']?.includes('t=') && stripe['Stripe-Signature']?.includes(',v1='));
});

test('diffJsonValues detects added, removed, and changed fields structurally', () => {
  const diff = diffJsonValues(
    { id: 1, name: 'alice', oldField: true },
    { id: 1, name: 'bob', newField: 42 }
  );
  assert.equal(diff.length, 3);
  assert.ok(diff.some((d) => d.path === '$.name' && d.kind === 'changed'));
  assert.ok(diff.some((d) => d.path === '$.oldField' && d.kind === 'removed'));
  assert.ok(diff.some((d) => d.path === '$.newField' && d.kind === 'added'));
});

test('saveApiSnapshot, loadApiSnapshot, and diffAgainstSnapshot round-trip cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-api-snap-'));
  try {
    saveApiSnapshot(tmp, {
      endpointId: 'GET /api/orders',
      method: 'GET',
      url: 'http://127.0.0.1:3000/api/orders',
      status: 200,
      durationMs: 20,
      body: '{"total":10}',
      savedAt: '2026-01-01T00:00:00.000Z',
    });
    const loaded = loadApiSnapshot(tmp, 'GET /api/orders');
    assert.ok(loaded);
    assert.equal(loaded.status, 200);

    const diff = diffAgainstSnapshot('GET /api/orders', loaded, 201, 35, '{"total":12}');
    assert.equal(diff.hasSnapshot, true);
    assert.equal(diff.statusChanged, true);
    assert.equal(diff.latencyDeltaMs, 15);
    assert.equal(diff.entries.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
