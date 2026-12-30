import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as vscode from 'vscode';
import type { EngineClient } from './engineClient';
import { isNoisePath, toRelativePosix } from './pathUtils';
import type { WorkspaceMetadataStore } from './workspaceState';
import { scanDbSchema } from './dbSchema';
import { computeDbBlastRadius } from './dbCodeBridge';

const DEFAULT_MCP_PORT = 4320;
const FALLBACK_START_PORT = 4340;
const MAX_BODY_BYTES = 512 * 1024;

export interface McpServerHooks {
  getRootPath: () => string;
  onFocusFile: (relativePath: string) => void;
  onFocusDbTable?: (tableName: string) => void;
  onMetadataChanged: () => void;
  onTraceResult: (result: unknown) => void;
  onBlastResult: (result: unknown) => void;
  onActivity?: (tool: string, detail: string) => void;
}

const TOOL_DEFINITIONS = [
  {
    name: 'blackbox_get_graph',
    description: 'Return a summary of repository files, dependency counts, routes, cycles, and backwards layering edges.',
    inputSchema: {
      type: 'object',
      properties: {
        includeHidden: { type: 'boolean', description: 'Include config, test, docs, and generated files.' },
      },
    },
  },
  {
    name: 'blackbox_trace_flow',
    description: 'Trace forward request flow from a file across UI, API clients, HTTP routes, controllers, services, and data.',
    inputSchema: {
      type: 'object',
      required: ['filePath'],
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative POSIX file path.' },
        includeHidden: { type: 'boolean' },
      },
    },
  },
  {
    name: 'blackbox_blast_radius',
    description: 'Compute reverse upstream dependencies (blast radius) impacting routes and UI components for a file.',
    inputSchema: {
      type: 'object',
      required: ['filePath'],
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative POSIX file path.' },
        includeHidden: { type: 'boolean' },
      },
    },
  },
  {
    name: 'blackbox_add_note',
    description: 'Attach or update an architectural note on a file card inside the Blackbox Canvas.',
    inputSchema: {
      type: 'object',
      required: ['filePath', 'note'],
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative POSIX file path.' },
        note: { type: 'string', description: 'Note text (empty string clears the note).' },
      },
    },
  },
  {
    name: 'blackbox_focus_file',
    description: 'Select and smoothly pan the user’s open Blackbox Canvas to a file.',
    inputSchema: {
      type: 'object',
      required: ['filePath'],
      properties: {
        filePath: { type: 'string', description: 'Workspace-relative POSIX file path.' },
      },
    },
  },
  {
    name: 'blackbox_list_diagnostics',
    description: 'List active VS Code compiler/linter errors and warnings in the workspace.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'blackbox_db_schema',
    description: 'Return parsed database schema (tables, columns, PK/FK relations, enums, dialect, health score, and diagnostics).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'blackbox_db_blast_radius',
    description: 'Compute cascading database tables and affected code files for a table or column change.',
    inputSchema: {
      type: 'object',
      required: ['table'],
      properties: {
        table: { type: 'string', description: 'Table or model name.' },
        column: { type: 'string', description: 'Optional column name.' },
      },
    },
  },
  {
    name: 'blackbox_db_focus_table',
    description: 'Switch the open Blackbox panel to DB mode and focus a specific table on the ERD.',
    inputSchema: {
      type: 'object',
      required: ['table'],
      properties: {
        table: { type: 'string', description: 'Table or model name.' },
      },
    },
  },
  {
    name: 'blackbox_api_catalog',
    description: 'Return discovered API endpoints (REST, GraphQL, gRPC, tRPC, Server Actions) with auth, contracts, callers, touched DB tables, and outbound deps.',
    inputSchema: {
      type: 'object',
      properties: {
        includeHidden: { type: 'boolean' },
      },
    },
  },
  {
    name: 'blackbox_api_diagnostics',
    description: 'Return API health score, penalty breakdown, dangling client calls, PII exposure, missing auth, and outbound timeout warnings.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'blackbox_api_blast_radius',
    description: 'Compute upstream UI/client callers, downstream services, and touched DB tables affected by changing an API endpoint.',
    inputSchema: {
      type: 'object',
      required: ['endpointId'],
      properties: {
        endpointId: { type: 'string', description: 'Endpoint ID returned by blackbox_api_catalog.' },
      },
    },
  },
];

function isValidLocalHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const lower = hostHeader.trim().toLowerCase();
  return lower === `127.0.0.1:${port}` || lower === `localhost:${port}`;
}

function constantTimeTokenMatch(header: string | undefined, expectedToken: string): boolean {
  if (!header || !header.startsWith('Bearer ')) {
    return false;
  }
  const provided = Buffer.from(header.slice('Bearer '.length).trim(), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(provided, expected);
}

/**
 * Localhost-only JSON-RPC MCP server (127.0.0.1:4320/mcp) protected by Host/Origin/Content-Type
 * validation and a per-session Bearer token so AI agents can query the graph safely.
 */
export class BlackboxMcpServer implements vscode.Disposable {
  private server: http.Server | undefined;
  private running = false;
  private boundPort = DEFAULT_MCP_PORT;
  private startPromise: Promise<number> | null = null;
  private readonly authToken = crypto.randomBytes(24).toString('hex');
  private readonly sessionId = crypto.randomUUID();

  constructor(
    private readonly engine: EngineClient,
    private readonly metadataStore: WorkspaceMetadataStore,
    private readonly hooks: McpServerHooks
  ) {}

  public isRunning(): boolean {
    return this.running;
  }

  public getPort(): number {
    return this.boundPort;
  }

  public getToken(): string {
    return this.authToken;
  }

  public start(preferredPort: number = DEFAULT_MCP_PORT): Promise<number> {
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

          const urlPath = (req.url ?? '').split('?')[0];
          if (req.method === 'GET' && urlPath === '/health') {
            res.writeHead(200).end(JSON.stringify({ ok: true, server: 'blackbox-mcp', port }));
            return;
          }
          if (req.method !== 'POST' || urlPath !== '/mcp') {
            res.writeHead(405).end(JSON.stringify({ error: 'Use POST /mcp with JSON-RPC 2.0' }));
            return;
          }

          if (!constantTimeTokenMatch(req.headers.authorization, this.authToken)) {
            res.writeHead(401).end(JSON.stringify({ error: 'Missing or invalid Bearer token' }));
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
            void (async () => {
              try {
                const body = Buffer.concat(chunks).toString('utf8');
                const rpc = JSON.parse(body || '{}') as {
                  id?: number | string | null;
                  method?: string;
                  params?: Record<string, unknown>;
                };
                if (rpc.method === 'notifications/initialized' && rpc.id === undefined) {
                  res.writeHead(202).end();
                  return;
                }
                const response = await this.handleRpc(rpc.id ?? null, rpc.method ?? '', rpc.params ?? {});
                if (!res.writableEnded) {
                  res.setHeader('Mcp-Session-Id', this.sessionId);
                  res.writeHead(200).end(JSON.stringify(response));
                }
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                if (!res.writableEnded) {
                  res.writeHead(400).end(
                    JSON.stringify({
                      jsonrpc: '2.0',
                      id: null,
                      error: { code: -32700, message },
                    })
                  );
                }
              }
            })();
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

  private async handleRpc(
    id: number | string | null,
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'blackbox-viewer', version: '0.1.0' },
          },
        };
      case 'notifications/initialized':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: { tools: TOOL_DEFINITIONS },
        };
      case 'tools/call': {
        const toolName = String(params.name ?? '');
        const rawArgs = params.arguments;
        const args =
          rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        const def = TOOL_DEFINITIONS.find((t) => t.name === toolName);
        if (def) {
          const reqKeys = 'required' in def.inputSchema ? (def.inputSchema.required as readonly string[]) : [];
          for (const k of reqKeys) {
            if (typeof args[k] !== 'string' && args[k] === undefined) {
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: `Missing required argument: ${k}` }],
                },
              };
            }
          }
        }
        try {
          const data = await this.callTool(toolName, args);
          this.hooks.onActivity?.(toolName, String(args.filePath ?? ''));
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: message }],
            },
          };
        }
      }
      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const rootPath = this.hooks.getRootPath();
    if (!rootPath) {
      throw new Error('No workspace folder open in VS Code.');
    }

    switch (name) {
      case 'blackbox_db_schema': {
        try {
          return await this.engine.getDbSchema(rootPath);
        } catch {
          return scanDbSchema(rootPath);
        }
      }
      case 'blackbox_db_blast_radius': {
        const table = String(args.table ?? '').trim();
        if (!table) {
          throw new Error('table is required.');
        }
        const column = typeof args.column === 'string' && args.column.trim() ? args.column.trim() : undefined;
        try {
          return await this.engine.getDbBlastRadius(rootPath, table, column);
        } catch {
          const schema = scanDbSchema(rootPath);
          const graph = await this.engine.getGraph({ rootPath, includeHidden: true });
          return computeDbBlastRadius(
            rootPath,
            schema,
            table,
            graph.nodes.map((n) => n.file.relativePath),
            column
          );
        }
      }
      case 'blackbox_db_focus_table': {
        const table = String(args.table ?? '').trim();
        if (!table) {
          throw new Error('table is required.');
        }
        this.hooks.onFocusDbTable?.(table);
        return { focused: table };
      }
      case 'blackbox_api_catalog': {
        return await this.engine.getApiCatalog(rootPath, Boolean(args.includeHidden));
      }
      case 'blackbox_api_diagnostics': {
        const cat = (await this.engine.getApiCatalog(rootPath, false)) as {
          healthScore: number;
          healthBreakdown: unknown[];
          diagnostics: unknown[];
          unmatchedCalls: unknown[];
        };
        return {
          healthScore: cat.healthScore,
          healthBreakdown: cat.healthBreakdown,
          diagnostics: cat.diagnostics,
          unmatchedCalls: cat.unmatchedCalls,
        };
      }
      case 'blackbox_api_blast_radius': {
        const endpointId = String(args.endpointId ?? '').trim();
        if (!endpointId) {
          throw new Error('endpointId is required.');
        }
        return await this.engine.getApiBlastRadius(rootPath, endpointId, false);
      }
      case 'blackbox_get_graph': {
        const res = await this.engine.getGraph({
          rootPath,
          includeHidden: Boolean(args.includeHidden),
        });
        const cycles = res.nodes.filter((n) => n.inCycle).map((n) => n.file.relativePath);
        const backwards = res.edges
          .filter((e) => e.isBackwardsEdge)
          .map((e) => `${e.source} -> ${e.target}`);
        return {
          stats: res.stats,
          frameworks: res.frameworks ?? [],
          routeCount: res.routes.length,
          routes: res.routes.map((r) => `${r.method} ${r.rawPath} (${r.filePath}:${r.line})`),
          cycles,
          backwardsEdges: backwards,
          files: res.nodes.map((n) => ({
            path: n.file.relativePath,
            category: n.file.category,
            in: n.incomingCount,
            out: n.outgoingCount,
            inCycle: n.inCycle,
          })),
        };
      }
      case 'blackbox_trace_flow': {
        const fromPath = String(args.filePath ?? '').trim();
        if (!fromPath) {
          throw new Error('filePath is required.');
        }
        const res = await this.engine.traceFromFile({
          rootPath,
          fromPath,
          includeHidden: Boolean(args.includeHidden),
        });
        this.hooks.onTraceResult(res);
        return res;
      }
      case 'blackbox_blast_radius': {
        const fromPath = String(args.filePath ?? '').trim();
        if (!fromPath) {
          throw new Error('filePath is required.');
        }
        const res = await this.engine.traceBlastRadius({
          rootPath,
          fromPath,
          includeHidden: Boolean(args.includeHidden),
        });
        this.hooks.onBlastResult(res);
        return res;
      }
      case 'blackbox_add_note': {
        const filePath = String(args.filePath ?? '').trim();
        if (!filePath) {
          throw new Error('filePath is required.');
        }
        const note = String(args.note ?? '');
        this.metadataStore.setNote(filePath, note);
        this.hooks.onMetadataChanged();
        return { ok: true, filePath, note };
      }
      case 'blackbox_focus_file': {
        const filePath = String(args.filePath ?? '').trim();
        if (!filePath) {
          throw new Error('filePath is required.');
        }
        this.hooks.onFocusFile(filePath);
        return { ok: true, focused: filePath };
      }
      case 'blackbox_list_diagnostics': {
        const out: { file: string; line: number; severity: string; message: string }[] = [];
        for (const [uri, diags] of vscode.languages.getDiagnostics()) {
          if (uri.scheme !== 'file' || diags.length === 0) {
            continue;
          }
          const rel = toRelativePosix(rootPath, uri.fsPath);
          if (!rel || isNoisePath(rel)) {
            continue;
          }
          for (const d of diags) {
            if (d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning) {
              out.push({
                file: rel,
                line: d.range.start.line + 1,
                severity: d.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning',
                message: d.message,
              });
            }
          }
        }
        return out.slice(0, 100);
      }
      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }
}
