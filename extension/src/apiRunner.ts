import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ApiRunRequest {
  endpointId: string;
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  webhookSecret?: string;
  webhookStyle?: 'hmac' | 'github' | 'stripe';
}

export interface ApiRunResponse {
  endpointId: string;
  ok: boolean;
  status: number;
  statusText: string;
  durationMs: number;
  headers: Record<string, string>;
  body: string;
  error?: string;
}

export interface ApiSnapshot {
  endpointId: string;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  body: string;
  savedAt: string;
}

export interface ApiSnapshotDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

export interface ApiSnapshotDiffResult {
  endpointId: string;
  hasSnapshot: boolean;
  statusChanged: boolean;
  beforeStatus?: number;
  afterStatus?: number;
  latencyDeltaMs?: number;
  entries: ApiSnapshotDiffEntry[];
}

export function signWebhookPayload(
  payload: string,
  secret: string,
  style: 'hmac' | 'github' | 'stripe' = 'hmac'
): Record<string, string> {
  if (style === 'stripe') {
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.${payload}`, 'utf8')
      .digest('hex');
    return { 'Stripe-Signature': `t=${ts},v1=${sig}` };
  }
  const digest = crypto
    .createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('hex');
  if (style === 'github') {
    return { 'X-Hub-Signature-256': `sha256=${digest}` };
  }
  return { 'X-Webhook-Signature': digest };
}

export async function executeApiRequest(req: ApiRunRequest): Promise<ApiRunResponse> {
  const started = Date.now();
  const headers: Record<string, string> = { ...(req.headers ?? {}) };
  const method = (req.method || 'GET').toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD' && typeof req.body === 'string' && req.body.length > 0;

  if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  if (req.webhookSecret) {
    Object.assign(headers, signWebhookPayload(req.body ?? '', req.webhookSecret, req.webhookStyle));
  }

  const controller = new AbortController();
  const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.min(req.timeoutMs, 30000) : 10000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const parsedUrl = new URL(req.url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        endpointId: req.endpointId,
        ok: false,
        status: 0,
        statusText: 'Invalid URL protocol',
        durationMs: 0,
        headers: {},
        body: '',
        error: `Only http:// and https:// URLs are allowed (got ${parsedUrl.protocol})`,
      };
    }
  } catch {
    return {
      endpointId: req.endpointId,
      ok: false,
      status: 0,
      statusText: 'Invalid URL',
      durationMs: 0,
      headers: {},
      body: '',
      error: `Invalid URL: ${req.url}`,
    };
  }

  try {
    const res = await fetch(req.url, {
      method,
      headers,
      body: hasBody ? req.body : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    const resHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      resHeaders[k] = v;
    });
    return {
      endpointId: req.endpointId,
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      durationMs: Date.now() - started,
      headers: resHeaders,
      body: text.slice(0, 64 * 1024),
    };
  } catch (err) {
    return {
      endpointId: req.endpointId,
      ok: false,
      status: 0,
      statusText: 'Network Error',
      durationMs: Date.now() - started,
      headers: {},
      body: '',
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function snapshotFileName(endpointId: string): string {
  const hash = crypto.createHash('sha1').update(endpointId).digest('hex').slice(0, 12);
  return `${hash}.json`;
}

export function saveApiSnapshot(rootPath: string, snap: ApiSnapshot): string {
  const dir = path.join(rootPath, '.blackbox', 'api-snapshots');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, snapshotFileName(snap.endpointId));
  fs.writeFileSync(file, JSON.stringify(snap, null, 2) + '\n', 'utf8');
  return file;
}

export function loadApiSnapshot(rootPath: string, endpointId: string): ApiSnapshot | null {
  try {
    const file = path.join(rootPath, '.blackbox', 'api-snapshots', snapshotFileName(endpointId));
    return JSON.parse(fs.readFileSync(file, 'utf8')) as ApiSnapshot;
  } catch {
    return null;
  }
}

export function diffJsonValues(before: unknown, after: unknown, prefix = '$'): ApiSnapshotDiffEntry[] {
  if (Object.is(before, after)) return [];
  if (
    typeof before !== 'object' ||
    typeof after !== 'object' ||
    before === null ||
    after === null ||
    Array.isArray(before) !== Array.isArray(after)
  ) {
    return [{ path: prefix, kind: 'changed', before, after }];
  }

  const entries: ApiSnapshotDiffEntry[] = [];
  if (Array.isArray(before) && Array.isArray(after)) {
    const max = Math.max(before.length, after.length);
    for (let i = 0; i < max; i++) {
      if (i >= before.length) {
        entries.push({ path: `${prefix}[${i}]`, kind: 'added', after: after[i] });
      } else if (i >= after.length) {
        entries.push({ path: `${prefix}[${i}]`, kind: 'removed', before: before[i] });
      } else {
        entries.push(...diffJsonValues(before[i], after[i], `${prefix}[${i}]`));
      }
    }
    return entries;
  }

  const bObj = before as Record<string, unknown>;
  const aObj = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(bObj), ...Object.keys(aObj)]);
  for (const k of keys) {
    const hasB = Object.prototype.hasOwnProperty.call(bObj, k);
    const hasA = Object.prototype.hasOwnProperty.call(aObj, k);
    const p = `${prefix}.${k}`;
    if (!hasB && hasA) {
      entries.push({ path: p, kind: 'added', after: aObj[k] });
    } else if (hasB && !hasA) {
      entries.push({ path: p, kind: 'removed', before: bObj[k] });
    } else {
      entries.push(...diffJsonValues(bObj[k], aObj[k], p));
    }
  }
  return entries;
}

export function diffAgainstSnapshot(
  endpointId: string,
  snap: ApiSnapshot | null,
  currentStatus: number,
  currentDurationMs: number,
  currentBody: string
): ApiSnapshotDiffResult {
  if (!snap) {
    return {
      endpointId,
      hasSnapshot: false,
      statusChanged: false,
      entries: [],
    };
  }
  let entries: ApiSnapshotDiffEntry[] = [];
  try {
    const bJson = JSON.parse(snap.body);
    const aJson = JSON.parse(currentBody);
    entries = diffJsonValues(bJson, aJson);
  } catch {
    if (snap.body !== currentBody) {
      entries = [{ path: '$', kind: 'changed', before: snap.body.slice(0, 120), after: currentBody.slice(0, 120) }];
    }
  }
  return {
    endpointId,
    hasSnapshot: true,
    statusChanged: snap.status !== currentStatus,
    beforeStatus: snap.status,
    afterStatus: currentStatus,
    latencyDeltaMs: currentDurationMs - snap.durationMs,
    entries: entries.slice(0, 50),
  };
}
