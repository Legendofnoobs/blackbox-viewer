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

const DEFAULT_PORT = 4319;

/**
 * Opt-in localhost-only HTTP receiver (127.0.0.1:4319) accepting lightweight
 * dev events (`POST /event`) and OTLP/HTTP JSON (`POST /v1/traces`).
 */
export class RuntimeTelemetryServer implements vscode.Disposable {
  private server: http.Server | undefined;
  private running = false;
  private boundPort = DEFAULT_PORT;

  constructor(private readonly onEvent: (event: RuntimeRequestEvent) => void) {}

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

    const tryListen = (port: number, remaining: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
          if (req.method !== 'POST') {
            res.writeHead(405).end();
            return;
          }
          let body = '';
          req.on('data', (chunk: Buffer) => {
            body += chunk.toString('utf8');
            if (body.length > 256 * 1024) {
              req.destroy();
            }
          });
          req.on('end', () => {
            try {
              const parsed = JSON.parse(body || '{}');
              if (req.url?.startsWith('/v1/traces')) {
                const events = parseOtlpTraces(parsed);
                for (const ev of events) {
                  this.onEvent(ev);
                }
              } else {
                const ev = parseSimpleEvent(parsed);
                if (ev) {
                  this.onEvent(ev);
                }
              }
              res.writeHead(202, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } catch {
              res.writeHead(400).end(JSON.stringify({ error: 'invalid json' }));
            }
          });
        });

        server.once('error', (err: NodeJS.ErrnoException) => {
          server.close();
          if (err.code === 'EADDRINUSE' && remaining > 0) {
            tryListen(port + 1, remaining - 1).then(resolve, reject);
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

    return tryListen(preferredPort, 10);
  }

  public stop(): void {
    if (this.server) {
      this.server.close();
      this.server = undefined;
    }
    this.running = false;
  }

  public dispose(): void {
    this.stop();
  }
}

function normalizePath(raw: string): string {
  const noQuery = raw.split('?')[0].split('#')[0].trim();
  const withColon = noQuery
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

function parseSimpleEvent(obj: Record<string, unknown>): RuntimeRequestEvent | null {
  const pathStr = typeof obj.path === 'string' ? obj.path : null;
  if (!pathStr) {
    return null;
  }
  return {
    method: String(obj.method ?? 'GET').toUpperCase(),
    path: pathStr,
    normalizedPath: normalizePath(pathStr),
    status: Number(obj.status ?? 200),
    durationMs: Number(obj.durationMs ?? 0),
    timestamp: Date.now(),
  };
}

function parseOtlpTraces(obj: Record<string, unknown>): RuntimeRequestEvent[] {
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
        const pathStr = attrs.get('http.target') ?? attrs.get('url.path') ?? attrs.get('http.route');
        if (!pathStr) {
          continue;
        }
        const startNs = Number(span?.startTimeUnixNano ?? 0);
        const endNs = Number(span?.endTimeUnixNano ?? 0);
        const durationMs = endNs > startNs ? Math.round((endNs - startNs) / 1e6) : 0;
        results.push({
          method: (attrs.get('http.method') ?? attrs.get('http.request.method') ?? 'GET').toUpperCase(),
          path: pathStr,
          normalizedPath: normalizePath(pathStr),
          status: Number(attrs.get('http.status_code') ?? attrs.get('http.response.status_code') ?? 200),
          durationMs,
          timestamp: Date.now(),
        });
      }
    }
  }
  return results;
}
