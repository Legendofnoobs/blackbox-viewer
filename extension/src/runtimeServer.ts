import * as http from 'node:http';
import * as vscode from 'vscode';

export interface RuntimeRequestEvent {
  method: string;
  path: string;
  normalizedPath: string;
  status: number;
  durationMs: number;
  timestamp: number;
}

export interface AgentActivityEvent {
  filePath: string;
  action: 'read' | 'edit' | 'retry';
  isRuleFile: boolean;
  spanName?: string;
  timestamp: number;
}

export interface DbQueryEvent {
  table: string;
  operation: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'OTHER';
  durationMs: number;
  statement?: string;
  traceId?: string;
  route?: string;
  timestamp: number;
}

export interface DbNPlusOneAlert {
  table: string;
  count: number;
  totalMs: number;
  traceId?: string;
  route?: string;
  timestamp: number;
}

const MAX_REPLAY_BUFFER = 200;
const RULE_FILE_RE = /(?:^|\/)(?:agents\.md|claude\.md|\.cursorrules|\.blackboxrc\.json)$/i;

const DEFAULT_PORT = 4319;
const FALLBACK_START_PORT = 4330;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_EVENTS_PER_WINDOW = 60;
const RATE_WINDOW_MS = 1000;
const BATCH_FLUSH_MS = 100;

function isValidLocalHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const lower = hostHeader.trim().toLowerCase();
  return lower === `127.0.0.1:${port}` || lower === `localhost:${port}`;
}

/**
 * Opt-in localhost-only HTTP receiver (127.0.0.1:4319) accepting lightweight
 * dev events (`POST /event`) and OTLP/HTTP JSON (`POST /v1/traces`).
 */
export class RuntimeTelemetryServer implements vscode.Disposable {
  private server: http.Server | undefined;
  private running = false;
  private boundPort = DEFAULT_PORT;
  private startPromise: Promise<number> | null = null;
  private windowStart = Date.now();
  private windowCount = 0;
  private pendingEvents: RuntimeRequestEvent[] = [];
  private replayBuffer: (RuntimeRequestEvent | AgentActivityEvent)[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private queryWindows = new Map<string, { count: number; totalMs: number; started: number; lastAlertAt: number }>();

  constructor(
    private readonly onEvent: (event: RuntimeRequestEvent) => void,
    private readonly onAgentEvent?: (event: AgentActivityEvent) => void,
    private readonly onDbQuery?: (event: DbQueryEvent) => void,
    private readonly onDbNPlusOne?: (alert: DbNPlusOneAlert) => void
  ) {}

  private handleDbQueryEvent(ev: DbQueryEvent): void {
    this.onDbQuery?.(ev);
    if (ev.operation !== 'SELECT') {
      return;
    }
    const bucketKey = `${ev.traceId ?? ev.route ?? 'global'}::${ev.table.toLowerCase()}`;
    const now = ev.timestamp;
    if (this.queryWindows.size > 256) {
      for (const [k, v] of this.queryWindows) {
        if (now - v.started > 1500) {
          this.queryWindows.delete(k);
        }
      }
    }
    const prev = this.queryWindows.get(bucketKey);
    if (!prev || now - prev.started > 1500) {
      this.queryWindows.set(bucketKey, { count: 1, totalMs: ev.durationMs, started: now, lastAlertAt: 0 });
      return;
    }
    prev.count++;
    prev.totalMs += ev.durationMs;
    if (prev.count >= 8 && now - prev.lastAlertAt > 2000) {
      prev.lastAlertAt = now;
      this.onDbNPlusOne?.({
        table: ev.table,
        count: prev.count,
        totalMs: prev.totalMs,
        traceId: ev.traceId,
        route: ev.route,
        timestamp: now,
      });
    }
  }

  public getReplayBuffer(): readonly (RuntimeRequestEvent | AgentActivityEvent)[] {
    return this.replayBuffer;
  }

  private pushReplay(ev: RuntimeRequestEvent | AgentActivityEvent): void {
    this.replayBuffer.push(ev);
    if (this.replayBuffer.length > MAX_REPLAY_BUFFER) {
      this.replayBuffer.shift();
    }
  }

  private allowRate(): boolean {
    const now = Date.now();
    if (now - this.windowStart >= RATE_WINDOW_MS) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    this.windowCount++;
    return this.windowCount <= MAX_EVENTS_PER_WINDOW;
  }

  private enqueueEvent(ev: RuntimeRequestEvent): void {
    this.pendingEvents.push(ev);
    if (this.pendingEvents.length > 100) {
      this.pendingEvents.shift();
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        const batch = this.pendingEvents.splice(0, this.pendingEvents.length);
        for (const item of batch) {
          this.onEvent(item);
        }
      }, BATCH_FLUSH_MS);
    }
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getPort(): number {
    return this.boundPort;
  }

  public start(preferredPort: number = DEFAULT_PORT): Promise<number> {
    if (this.server && this.running) {
      return Promise.resolve(this.boundPort);
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    const ports = [preferredPort];
    for (let p = FALLBACK_START_PORT; p < FALLBACK_START_PORT + 10; p++) {
      if (p !== preferredPort) {
        ports.push(p);
      }
    }

    const tryListen = (idx: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const port = ports[idx];
        const server = http.createServer((req, res) => {
          res.setHeader('Content-Type', 'application/json');

          if (!isValidLocalHost(req.headers.host, port)) {
            res.writeHead(403).end(JSON.stringify({ error: 'Forbidden host header' }));
            return;
          }
          if (req.headers.origin) {
            res.writeHead(403).end(JSON.stringify({ error: 'Cross-origin requests are not allowed' }));
            return;
          }
          if (req.method !== 'POST') {
            res.writeHead(405).end(JSON.stringify({ error: 'Use POST /event or POST /v1/traces' }));
            return;
          }
          if (!this.allowRate()) {
            res.writeHead(429).end(JSON.stringify({ error: 'Rate limit exceeded' }));
            return;
          }
          const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
          if (!contentType.startsWith('application/json')) {
            res.writeHead(415).end(JSON.stringify({ error: 'Content-Type must be application/json' }));
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let aborted = false;

          req.on('data', (chunk: Buffer) => {
            if (aborted) {
              return;
            }
            totalBytes += chunk.length;
            if (totalBytes > MAX_BODY_BYTES) {
              aborted = true;
              res.writeHead(413).end(JSON.stringify({ error: 'Payload too large' }));
              req.destroy();
              return;
            }
            chunks.push(chunk);
          });

          req.on('end', () => {
            if (aborted || res.writableEnded) {
              return;
            }
            try {
              const body = Buffer.concat(chunks).toString('utf8');
              const parsed = JSON.parse(body || '{}');
              const urlPath = (req.url ?? '').split('?')[0];
              if (urlPath.startsWith('/v1/traces')) {
                const events = parseOtlpTraces(parsed);
                for (const ev of events) {
                  this.pushReplay(ev);
                  this.enqueueEvent(ev);
                }
                const agentEvents = parseOtlpAgentEvents(parsed);
                for (const aev of agentEvents) {
                  this.pushReplay(aev);
                  this.onAgentEvent?.(aev);
                }
                const dbEvents = parseOtlpDbQueries(parsed);
                for (const dev of dbEvents) {
                  this.handleDbQueryEvent(dev);
                }
              } else if (urlPath.startsWith('/db-event')) {
                const dev = parseSimpleDbQuery(parsed);
                if (dev) {
                  this.handleDbQueryEvent(dev);
                }
              } else {
                const ev = parseSimpleEvent(parsed);
                if (ev) {
                  this.pushReplay(ev);
                  this.enqueueEvent(ev);
                }
                const aev = parseSimpleAgentEvent(parsed);
                if (aev) {
                  this.pushReplay(aev);
                  this.onAgentEvent?.(aev);
                }
              }
              res.writeHead(202).end(JSON.stringify({ ok: true }));
            } catch {
              if (!res.writableEnded) {
                res.writeHead(400).end(JSON.stringify({ error: 'invalid json' }));
              }
            }
          });
        });

        server.once('error', (err: NodeJS.ErrnoException) => {
          server.close();
          if (err.code === 'EADDRINUSE' && idx + 1 < ports.length) {
            tryListen(idx + 1).then(resolve, reject);
          } else {
            reject(err);
          }
        });
        server.listen(port, '127.0.0.1', () => {
          this.server = server;
          this.running = true;
          this.boundPort = port;
          resolve(port);
        });
      });

    this.startPromise = tryListen(0).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  public stop(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    this.pendingEvents = [];
    if (this.server) {
      this.server.closeAllConnections?.();
      this.server.close();
      this.server = undefined;
    }
    this.running = false;
  }

  public dispose(): void {
    this.stop();
  }
}

export function normalizePath(raw: string): string {
  const noQuery = raw.split('?')[0].split('#')[0].trim();
  let pathOnly = noQuery;
  if (pathOnly.startsWith('http://') || pathOnly.startsWith('https://')) {
    const rest = pathOnly.replace(/^https?:\/\//, '');
    const slashIdx = rest.indexOf('/');
    pathOnly = slashIdx >= 0 ? rest.slice(slashIdx) : '/';
  }
  const withoutBaseVar = pathOnly.replace(/^\$\{[^}]+\}\//, '/');
  const withColon = withoutBaseVar
    .replace(/\$\{[^}]+\}/g, ':param')
    .replace(/\{[^}]+\}/g, ':param')
    .replace(/\[[^\]]+\]/g, ':param')
    .replace(/<[^>]+>/g, ':param')
    .replace(/:[a-zA-Z_][a-zA-Z0-9_]*/g, ':param');
  let out = withColon.replace(/\/+/g, '/');
  if (!out.startsWith('/')) {
    out = '/' + out;
  }
  while (out.length > 1 && out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out.toLowerCase();
}

function finiteNumber(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function parseSimpleEvent(obj: Record<string, unknown>): RuntimeRequestEvent | null {
  const pathStr = typeof obj.path === 'string' ? obj.path : null;
  if (!pathStr) {
    return null;
  }
  return {
    method: String(obj.method ?? 'GET').toUpperCase(),
    path: pathStr,
    normalizedPath: normalizePath(pathStr),
    status: finiteNumber(obj.status, 200),
    durationMs: finiteNumber(obj.durationMs, 0),
    timestamp: Date.now(),
  };
}

export function parseOtlpTraces(obj: Record<string, unknown>): RuntimeRequestEvent[] {
  const results: RuntimeRequestEvent[] = [];
  const resourceSpans = Array.isArray(obj.resourceSpans) ? obj.resourceSpans : [];
  for (const rs of resourceSpans) {
    const scopeSpans = Array.isArray(rs?.scopeSpans) ? rs.scopeSpans : [];
    for (const ss of scopeSpans) {
      const spans = Array.isArray(ss?.spans) ? ss.spans : [];
      for (const span of spans) {
        const attrs = new Map<string, string>();
        if (Array.isArray(span?.attributes)) {
          for (const attr of span.attributes) {
            const val =
              attr?.value?.stringValue ??
              attr?.value?.intValue ??
              attr?.value?.doubleValue;
            if (attr?.key && val !== undefined) {
              attrs.set(String(attr.key), String(val));
            }
          }
        }
        // Prefer route template (`http.route`) over concrete URL (`http.target` / `url.path`)
        const pathStr = attrs.get('http.route') ?? attrs.get('http.target') ?? attrs.get('url.path');
        if (!pathStr) {
          continue;
        }
        const startNs = finiteNumber(span?.startTimeUnixNano, 0);
        const endNs = finiteNumber(span?.endTimeUnixNano, 0);
        const durationMs = endNs > startNs ? Math.round((endNs - startNs) / 1e6) : 0;
        results.push({
          method: (attrs.get('http.method') ?? attrs.get('http.request.method') ?? 'GET').toUpperCase(),
          path: pathStr,
          normalizedPath: normalizePath(pathStr),
          status: finiteNumber(attrs.get('http.status_code') ?? attrs.get('http.response.status_code'), 200),
          durationMs,
          timestamp: Date.now(),
        });
      }
    }
  }
  return results;
}

function classifySqlOperation(opOrStmt: string): DbQueryEvent['operation'] {
  const s = opOrStmt.trim().toUpperCase();
  if (s.startsWith('SELECT') || s.startsWith('WITH')) return 'SELECT';
  if (s.startsWith('INSERT')) return 'INSERT';
  if (s.startsWith('UPDATE')) return 'UPDATE';
  if (s.startsWith('DELETE')) return 'DELETE';
  return 'OTHER';
}

export function extractSqlTable(statement: string): string | null {
  const m = statement.match(/\b(?:FROM|INTO|UPDATE|DELETE\s+FROM)\s+["'`\[]?(?:\w+\.)?([a-zA-Z_][\w]*)/i);
  return m?.[1] ?? null;
}

function parseSimpleDbQuery(obj: Record<string, unknown>): DbQueryEvent | null {
  const statement = typeof obj.statement === 'string' ? obj.statement : undefined;
  const table =
    (typeof obj.table === 'string' && obj.table.trim()) ||
    (statement ? extractSqlTable(statement) : null);
  if (!table) {
    return null;
  }
  const op = classifySqlOperation(String(obj.operation ?? statement ?? 'SELECT'));
  return {
    table,
    operation: op,
    durationMs: finiteNumber(obj.durationMs, 0),
    statement,
    traceId: typeof obj.traceId === 'string' ? obj.traceId : undefined,
    route: typeof obj.route === 'string' ? obj.route : undefined,
    timestamp: Date.now(),
  };
}

export function parseOtlpDbQueries(obj: Record<string, unknown>): DbQueryEvent[] {
  const results: DbQueryEvent[] = [];
  const resourceSpans = Array.isArray(obj.resourceSpans) ? obj.resourceSpans : [];
  for (const rs of resourceSpans) {
    const scopeSpans = Array.isArray(rs?.scopeSpans) ? rs.scopeSpans : [];
    for (const ss of scopeSpans) {
      const spans = Array.isArray(ss?.spans) ? ss.spans : [];
      for (const span of spans) {
        const attrs = new Map<string, string>();
        if (Array.isArray(span?.attributes)) {
          for (const attr of span.attributes) {
            const val =
              attr?.value?.stringValue ??
              attr?.value?.intValue ??
              attr?.value?.doubleValue;
            if (attr?.key && val !== undefined) {
              attrs.set(String(attr.key), String(val));
            }
          }
        }
        const statement = attrs.get('db.statement') ?? attrs.get('db.query.text');
        const table = attrs.get('db.sql.table') ?? attrs.get('db.collection.name') ?? (statement ? extractSqlTable(statement) : null);
        if (!table || (!attrs.has('db.system') && !statement)) {
          continue;
        }
        const startNs = finiteNumber(span?.startTimeUnixNano, 0);
        const endNs = finiteNumber(span?.endTimeUnixNano, 0);
        const durationMs = endNs > startNs ? Math.round((endNs - startNs) / 1e6) : 0;
        const operation = classifySqlOperation(attrs.get('db.operation') ?? statement ?? 'SELECT');
        results.push({
          table,
          operation,
          durationMs,
          statement,
          traceId: typeof span?.traceId === 'string' ? span.traceId : undefined,
          route: attrs.get('http.route'),
          timestamp: Date.now(),
        });
      }
    }
  }
  return results;
}

function classifyAgentAction(rawAction: string, spanName?: string): 'read' | 'edit' | 'retry' {
  const combined = `${rawAction} ${spanName ?? ''}`.toLowerCase();
  if (combined.includes('retry') || combined.includes('fail') || combined.includes('error')) {
    return 'retry';
  }
  if (
    combined.includes('edit') ||
    combined.includes('write') ||
    combined.includes('patch') ||
    combined.includes('modify') ||
    combined.includes('replace')
  ) {
    return 'edit';
  }
  return 'read';
}

function parseSimpleAgentEvent(obj: Record<string, unknown>): AgentActivityEvent | null {
  const fp = typeof obj.filePath === 'string' ? obj.filePath.trim() : '';
  if (!fp) {
    return null;
  }
  const normalized = fp.replace(/\\/g, '/').replace(/^\.\//, '');
  const actionRaw = typeof obj.action === 'string' ? obj.action : 'read';
  return {
    filePath: normalized,
    action: classifyAgentAction(actionRaw),
    isRuleFile: RULE_FILE_RE.test(normalized),
    timestamp: Date.now(),
  };
}

export function parseOtlpAgentEvents(obj: Record<string, unknown>): AgentActivityEvent[] {
  const results: AgentActivityEvent[] = [];
  const resourceSpans = Array.isArray(obj.resourceSpans) ? obj.resourceSpans : [];
  for (const rs of resourceSpans) {
    const scopeSpans = Array.isArray(rs?.scopeSpans) ? rs.scopeSpans : [];
    for (const ss of scopeSpans) {
      const spans = Array.isArray(ss?.spans) ? ss.spans : [];
      for (const span of spans) {
        const attrs = new Map<string, string>();
        if (Array.isArray(span?.attributes)) {
          for (const attr of span.attributes) {
            const val =
              attr?.value?.stringValue ??
              attr?.value?.intValue ??
              attr?.value?.doubleValue;
            if (attr?.key && val !== undefined) {
              attrs.set(String(attr.key), String(val));
            }
          }
        }
        const filePath =
          attrs.get('blackbox.file') ??
          attrs.get('code.filepath') ??
          attrs.get('file.path') ??
          attrs.get('tool.file');
        if (!filePath) {
          continue;
        }
        const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
        const actionRaw = attrs.get('blackbox.action') ?? attrs.get('tool.name') ?? '';
        const spanName = typeof span?.name === 'string' ? span.name : undefined;
        results.push({
          filePath: normalized,
          action: classifyAgentAction(actionRaw, spanName),
          isRuleFile: RULE_FILE_RE.test(normalized),
          spanName,
          timestamp: Date.now(),
        });
      }
    }
  }
  return results;
}
