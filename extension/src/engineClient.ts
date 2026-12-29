import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type {
  BlastRadiusResult,
  ExplodeParams,
  ExplodeResult,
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

export class EngineClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private rl: readline.Interface | null = null;

  constructor(
    private readonly extensionPath: string,
    private readonly log: (message: string) => void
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
        return candidate;
      }
    }

    throw new Error(
      `blackbox-engine binary not found. Checked:\n${candidates.join('\n')}\nRun "cargo build --workspace" first.`
    );
  }

  public start(): void {
    if (this.proc) {
      return;
    }

    const binaryPath = this.resolveBinaryPath();
    this.log(`Starting Rust engine: ${binaryPath}`);

    const proc = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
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
    });

    proc.on('error', (err) => {
      this.log(`Engine spawn error: ${err.message}`);
      if (this.proc !== proc) {
        return;
      }
      this.cleanupPending(err);
      this.rl?.close();
      this.rl = null;
      this.proc = null;
    });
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

  public async request<T>(method: string, params: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    if (!this.proc) {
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

  public dispose(): void {
    this.cleanupPending(new Error('Engine disposed'));
    this.rl?.close();
    this.rl = null;
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
  }
}
