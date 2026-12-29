import * as http from 'node:http';
import * as vscode from 'vscode';
import type { EngineClient } from './engineClient';
import type { WorkspaceMetadataStore } from './workspaceState';

const DEFAULT_MCP_PORT = 4320;

export interface McpServerHooks {
  getRootPath: () => string;
  onFocusFile: (relativePath: string) => void;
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
];

/**
 * Localhost-only JSON-RPC MCP server (127.0.0.1:4320/mcp) so AI coding agents
 * (Claude Code, Antigravity, Codex) can query the graph, trace flows, and annotate nodes.
 */
export class BlackboxMcpServer implements vscode.Disposable {
  private server: http.Server | undefined;
  private running = false;
  private boundPort = DEFAULT_MCP_PORT;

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

  public start(preferredPort: number = DEFAULT_MCP_PORT): Promise<number> {
    if (this.server && this.running) {
      return Promise.resolve(this.boundPort);
    }

    const tryListen = (port: number, remaining: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const server = http.createServer(async (req, res) => {
          res.setHeader('Content-Type', 'application/json');
          if (req.method === 'GET' && req.url === '/health') {
            res.writeHead(200).end(JSON.stringify({ ok: true, server: 'blackbox-mcp', port }));
            return;
          }
          if (req.method !== 'POST') {
            res.writeHead(405).end(JSON.stringify({ error: 'Use POST /mcp with JSON-RPC 2.0' }));
            return;
          }

          let body = '';
          req.on('data', (chunk: Buffer) => {
            body += chunk.toString('utf8');
            if (body.length > 512 * 1024) {
              req.destroy();
            }
          });

          req.on('end', async () => {
            try {
              const rpc = JSON.parse(body || '{}') as {
                id?: number | string | null;
                method?: string;
                params?: Record<string, unknown>;
              };
              const response = await this.handleRpc(rpc.id ?? null, rpc.method ?? '', rpc.params ?? {});
              res.writeHead(200).end(JSON.stringify(response));
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              res.writeHead(400).end(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: null,
                  error: { code: -32700, message },
                })
              );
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
        const args = (params.arguments as Record<string, unknown>) ?? {};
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
      case 'blackbox_get_graph': {
        const res = await this.engine.getGraph({
          rootPath,
          includeHidden: Boolean(args.includeHidden),
        });
        const cycles = res.nodes.filter((n) => n.inCycle).map((n) => n.file.relativePath);
        const backwards = res.edges
          .filter((e) => (e as { isBackwardsEdge?: boolean }).isBackwardsEdge)
          .map((e) => `${e.source} -> ${e.target}`);
        return {
          stats: res.stats,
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
        const fromPath = String(args.filePath ?? '');
        const res = await this.engine.traceFromFile({
          rootPath,
          fromPath,
          includeHidden: Boolean(args.includeHidden),
        });
        this.hooks.onTraceResult(res);
        return res;
      }
      case 'blackbox_blast_radius': {
        const fromPath = String(args.filePath ?? '');
        const res = await this.engine.traceBlastRadius({
          rootPath,
          fromPath,
          includeHidden: Boolean(args.includeHidden),
        });
        this.hooks.onBlastResult(res);
        return res;
      }
      case 'blackbox_add_note': {
        const filePath = String(args.filePath ?? '');
        const note = String(args.note ?? '');
        this.metadataStore.setNote(filePath, note);
        this.hooks.onMetadataChanged();
        return { ok: true, filePath, note };
      }
      case 'blackbox_focus_file': {
        const filePath = String(args.filePath ?? '');
        this.hooks.onFocusFile(filePath);
        return { ok: true, focused: filePath };
      }
      case 'blackbox_list_diagnostics': {
        const out: { file: string; line: number; severity: string; message: string }[] = [];
        for (const [uri, diags] of vscode.languages.getDiagnostics()) {
          if (uri.scheme !== 'file' || diags.length === 0) {
            continue;
          }
          for (const d of diags) {
            if (d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning) {
              out.push({
                file: uri.fsPath,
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
