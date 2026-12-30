import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SavedFlow {
  name: string;
  fromPath: string;
  mode: 'forward' | 'blast';
}

export interface SavedDbView {
  name: string;
  tables: string[];
  positions?: Record<string, { x: number; y: number }>;
}

export interface SavedApiView {
  name: string;
  endpointIds: string[];
  positions?: Record<string, { x: number; y: number }>;
}

export interface WorkspaceMetadata {
  schemaVersion: number;
  savedFlows: SavedFlow[];
  notes: Record<string, string>;
  dbNotes: Record<string, string>;
  dbViews: SavedDbView[];
  apiNotes: Record<string, string>;
  apiViews: SavedApiView[];
}

const CURRENT_SCHEMA_VERSION = 1;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class WorkspaceMetadataStore {
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(private rootPath: string) {}

  public setRootPath(rootPath: string): void {
    this.rootPath = rootPath;
  }

  private filePath(): string {
    return path.join(this.rootPath, '.blackbox', 'workspace.json');
  }

  private runSerialized<T>(fn: () => T): T {
    const res = fn();
    this.writeQueue = this.writeQueue.then(() => undefined, () => undefined);
    return res;
  }

  public load(): WorkspaceMetadata {
    if (!this.rootPath) {
      return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        savedFlows: [],
        notes: {},
        dbNotes: {},
        dbViews: [],
        apiNotes: {},
        apiViews: [],
      };
    }
    try {
      const raw = fs.readFileSync(this.filePath(), 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceMetadata>;
      const notes: Record<string, string> = {};
      if (parsed.notes && typeof parsed.notes === 'object' && !Array.isArray(parsed.notes)) {
        for (const [k, v] of Object.entries(parsed.notes)) {
          if (k && !FORBIDDEN_KEYS.has(k) && typeof v === 'string') {
            notes[k] = v;
          }
        }
      }
      const dbNotes: Record<string, string> = {};
      if (parsed.dbNotes && typeof parsed.dbNotes === 'object' && !Array.isArray(parsed.dbNotes)) {
        for (const [k, v] of Object.entries(parsed.dbNotes)) {
          if (k && !FORBIDDEN_KEYS.has(k) && typeof v === 'string') {
            dbNotes[k] = v;
          }
        }
      }
      const apiNotes: Record<string, string> = {};
      if (parsed.apiNotes && typeof parsed.apiNotes === 'object' && !Array.isArray(parsed.apiNotes)) {
        for (const [k, v] of Object.entries(parsed.apiNotes)) {
          if (k && !FORBIDDEN_KEYS.has(k) && typeof v === 'string') {
            apiNotes[k] = v;
          }
        }
      }
      return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        savedFlows: Array.isArray(parsed.savedFlows) ? parsed.savedFlows : [],
        notes,
        dbNotes,
        dbViews: Array.isArray(parsed.dbViews) ? parsed.dbViews : [],
        apiNotes,
        apiViews: Array.isArray(parsed.apiViews) ? parsed.apiViews : [],
      };
    } catch {
      return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        savedFlows: [],
        notes: {},
        dbNotes: {},
        dbViews: [],
        apiNotes: {},
        apiViews: [],
      };
    }
  }

  public save(data: WorkspaceMetadata): void {
    if (!this.rootPath) {
      return;
    }
    const normalized: WorkspaceMetadata = {
      ...data,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
    const target = this.filePath();
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, target);
  }

  public upsertFlow(flow: SavedFlow): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      const idx = data.savedFlows.findIndex((f) => f.name === flow.name);
      if (idx >= 0) {
        data.savedFlows[idx] = flow;
      } else {
        data.savedFlows.push(flow);
      }
      this.save(data);
      return data;
    });
  }

  public deleteFlow(name: string): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      data.savedFlows = data.savedFlows.filter((f) => f.name !== name);
      this.save(data);
      return data;
    });
  }

  public setNote(relativePath: string, note: string): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      const key = relativePath.trim();
      if (!key || FORBIDDEN_KEYS.has(key)) {
        return data;
      }
      const trimmed = note.trim();
      if (trimmed) {
        data.notes[key] = trimmed;
      } else {
        delete data.notes[key];
      }
      this.save(data);
      return data;
    });
  }

  public setDbNote(tableName: string, note: string): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      const key = tableName.trim();
      if (!key || FORBIDDEN_KEYS.has(key)) {
        return data;
      }
      const trimmed = note.trim();
      if (trimmed) {
        data.dbNotes[key] = trimmed;
      } else {
        delete data.dbNotes[key];
      }
      this.save(data);
      return data;
    });
  }

  public upsertDbView(view: SavedDbView): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      const idx = data.dbViews.findIndex((v) => v.name === view.name);
      if (idx >= 0) {
        data.dbViews[idx] = view;
      } else {
        data.dbViews.push(view);
      }
      this.save(data);
      return data;
    });
  }

  public deleteDbView(name: string): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      data.dbViews = data.dbViews.filter((v) => v.name !== name);
      this.save(data);
      return data;
    });
  }

  public setApiNote(endpointId: string, note: string): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      const key = endpointId.trim();
      if (!key || FORBIDDEN_KEYS.has(key)) {
        return data;
      }
      const trimmed = note.trim();
      if (trimmed) {
        data.apiNotes[key] = trimmed;
      } else {
        delete data.apiNotes[key];
      }
      this.save(data);
      return data;
    });
  }

  public upsertApiView(view: SavedApiView): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      const idx = data.apiViews.findIndex((v) => v.name === view.name);
      if (idx >= 0) {
        data.apiViews[idx] = view;
      } else {
        data.apiViews.push(view);
      }
      this.save(data);
      return data;
    });
  }

  public deleteApiView(name: string): WorkspaceMetadata {
    return this.runSerialized(() => {
      const data = this.load();
      data.apiViews = data.apiViews.filter((v) => v.name !== name);
      this.save(data);
      return data;
    });
  }
}
