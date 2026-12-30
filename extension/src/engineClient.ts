import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type {
  BlastRadiusResult,
  ExplodeParams,
  ExplodeResult,
  FileMutationParams,
  GraphResult,
  JsonRpcResponse,
  PingResult,
  ScanParams,
  TraceParams,
  TraceResult,
} from './protocol';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESTART_ATTEMPTS = 3;

export class EngineClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private rl: readline.Interface | null = null;
  private restartAttempts = 0;
  private lastCrashAt = 0;
  private disposed = false;

  constructor(
    private readonly extensionPath: string,
    private readonly log: (message: string) => void,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS
  ) {}

  private resolveBinaryPath(): string {
    const exe = process.platform === 'win32' ? 'blackbox-engine.exe' : 'blackbox-engine';
    const candidates = [
      path.join(this.extensionPath, 'bin', exe),
      path.resolve(this.extensionPath, '..', 'target', 'release', exe),
      path.resolve(this.extensionPath, '..', 'target', 'debug', exe),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        if (process.platform !== 'win32') {
          try {
            fs.accessSync(candidate, fs.constants.X_OK);
          } catch {
            throw new Error(
              `blackbox-engine binary is not executable: ${candidate}. Run "chmod +x ${candidate}" and try again.`
            );
          }
        }
        return candidate;
      }
    }

    throw new Error(
      `blackbox-engine binary not found. Checked:\n${candidates.join('\n')}\nRun "cargo build --workspace" first.`
    );
  }

  public start(): void {
    if (this.proc || this.disposed) {
      return;
    }

    const binaryPath = this.resolveBinaryPath();
    this.log(`Starting Rust engine: ${binaryPath}`);

    const proc = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.proc = proc;
    const rl = readline.createInterface({ input: proc.stdout });
    this.rl = rl;

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      this.handleLine(trimmed);
    });

    proc.stdin.on('error', (err) => {
      this.log(`[engine stdin error] ${err.message}`);
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      this.log(`[engine stderr] ${chunk.toString('utf8').trimEnd()}`);
    });

    proc.on('exit', (code, signal) => {
      this.log(`Engine exited (code=${code}, signal=${signal})`);
      if (this.proc !== proc) {
        return;
      }
      this.cleanupPending(new Error(`blackbox-engine exited (code=${code})`));
      this.proc = null;
      this.rl?.close();
      this.rl = null;
      if (!this.disposed && code !== 0) {
        const now = Date.now();
        if (now - this.lastCrashAt > 60_000) {
          this.restartAttempts = 0;
        }
        this.lastCrashAt = now;
        this.restartAttempts++;
      }
    });

    proc.on('error', (err: NodeJS.ErrnoException) => {
      const hint =
        err.code === 'EACCES'
          ? ' (permission denied — check execute permissions or OS Gatekeeper quarantine)'
          : err.code === 'ENOEXEC'
            ? ' (incompatible binary format — ensure the engine matches your OS/CPU architecture)'
            : '';
      this.log(`Engine spawn error: ${err.message}${hint}`);
      if (this.proc !== proc) {
        return;
      }
      this.cleanupPending(new Error(`Failed to spawn blackbox-engine: ${err.message}${hint}`));
      this.rl?.close();
      this.rl = null;
      this.proc = null;
    });
  }

  public restart(): void {
    this.stopProcess();
    this.restartAttempts = 0;
    this.start();
  }

  private stopProcess(): void {
    this.cleanupPending(new Error('Engine restarting'));
    this.rl?.close();
    this.rl = null;
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try {
        proc.kill('SIGTERM');
      } catch {
        return;
      }
      const timer = setTimeout(() => {
        if (!proc.killed) {
          try {
            proc.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
      }, 2000);
      timer.unref?.();
    }
  }

  private handleLine(line: string): void {
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(line) as JsonRpcResponse;
    } catch {
      this.log(`Failed to parse engine JSON-RPC line: ${line}`);
      return;
    }

    if (typeof msg.id !== 'number') {
      if (msg.error) {
        this.log(`[engine error] [${msg.error.code}] ${msg.error.message}`);
      }
      return;
    }

    const pending = this.pending.get(msg.id);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timer);
    this.pending.delete(msg.id);
    if (msg.error) {
      pending.reject(new Error(`[${msg.error.code}] ${msg.error.message}`));
    } else {
      pending.resolve(msg.result);
    }
  }

  private cleanupPending(err: Error): void {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(err);
    }
    this.pending.clear();
  }

  public async request<T>(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.disposed) {
      throw new Error('Engine client is disposed');
    }
    if (!this.proc) {
      if (this.restartAttempts > MAX_RESTART_ATTEMPTS) {
        throw new Error(
          'blackbox-engine crashed repeatedly. Use "Blackbox: Restart Engine" after checking Engine Logs.'
        );
      }
      this.start();
    }
    const proc = this.proc;
    if (!proc) {
      throw new Error('Failed to start blackbox-engine');
    }

    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    });

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`blackbox-engine request timed out: ${method}`));
        }
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      proc.stdin.write(payload + '\n', (err) => {
        if (err) {
          const call = this.pending.get(id);
          if (call) {
            clearTimeout(call.timer);
            this.pending.delete(id);
            reject(err);
          }
        }
      });
    });
  }

  public notify(method: string, params: unknown): void {
    if (!this.proc) {
      return;
    }
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      method,
      params,
    });
    this.proc.stdin.write(payload + '\n', (err) => {
      if (err) {
        this.log(`[engine notify error] ${err.message}`);
      }
    });
  }

  public ping(): Promise<PingResult> {
    return this.request<PingResult>('engine/ping', {});
  }

  public invalidateRepo(rootPath: string): void {
    this.notify('repo/invalidate', { rootPath });
  }

  public getGraph(params: ScanParams): Promise<GraphResult> {
    return this.request<GraphResult>('repo/graph', params);
  }

  public traceFromFile(params: TraceParams): Promise<TraceResult> {
    return this.request<TraceResult>('trace/fromFile', params);
  }

  public traceBlastRadius(params: TraceParams): Promise<BlastRadiusResult> {
    return this.request<BlastRadiusResult>('trace/blastRadius', params);
  }

  public explodeFile(params: ExplodeParams): Promise<ExplodeResult> {
    return this.request<ExplodeResult>('symbol/explode', params);
  }

  public updateFile(params: FileMutationParams): Promise<GraphResult> {
    return this.request<GraphResult>('repo/updateFile', params);
  }

  public removeFile(params: FileMutationParams): Promise<GraphResult> {
    return this.request<GraphResult>('repo/removeFile', params);
  }

  public getDbSchema<T = unknown>(rootPath: string): Promise<T> {
    return this.request<T>('db/getSchema', { rootPath });
  }

  public getDbTimeline<T = unknown>(rootPath: string): Promise<T> {
    return this.request<T>('db/getTimeline', { rootPath });
  }

  public getDbCodeUsages<T = unknown>(rootPath: string, table: string): Promise<T> {
    return this.request<T>('db/codeUsages', { rootPath, table });
  }

  public getDbBlastRadius<T = unknown>(rootPath: string, table: string, column?: string): Promise<T> {
    return this.request<T>('db/blastRadius', { rootPath, table, column });
  }

  public diffDbSchema<T = unknown>(rootPath: string, baseRef = 'HEAD'): Promise<T> {
    return this.request<T>('db/diff', { rootPath, baseRef });
  }

  public getDbTimelineStep<T = unknown>(rootPath: string, index: number): Promise<T> {
    return this.request<T>('db/getTimelineStep', { rootPath, index });
  }

  public exportDbSchema<T = unknown>(rootPath: string, format: 'mermaid' | 'dbml' | 'sql'): Promise<T> {
    return this.request<T>('db/export', { rootPath, format });
  }

  public getApiCatalog<T = unknown>(rootPath: string, includeHidden = false): Promise<T> {
    return this.request<T>('api/getCatalog', { rootPath, includeHidden });
  }

  public getApiBlastRadius<T = unknown>(
    rootPath: string,
    endpointId: string,
    includeHidden = false
  ): Promise<T> {
    return this.request<T>('api/blastRadius', { rootPath, endpointId, includeHidden });
  }

  public exportApi<T = unknown>(
    rootPath: string,
    format: 'openapi-json' | 'openapi-yaml' | 'http' | 'curl' | 'mermaid',
    endpointId?: string
  ): Promise<T> {
    return this.request<T>('api/export', { rootPath, format, endpointId });
  }

  public dispose(): void {
    this.disposed = true;
    this.cleanupPending(new Error('Engine disposed'));
    this.stopProcess();
  }
}
