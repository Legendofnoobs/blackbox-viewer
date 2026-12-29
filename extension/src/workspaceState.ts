import * as fs from 'node:fs';
import * as path from 'node:path';

export interface SavedFlow {
  name: string;
  fromPath: string;
  mode: 'forward' | 'blast';
}

export interface WorkspaceMetadata {
  savedFlows: SavedFlow[];
  notes: Record<string, string>;
}

const DEFAULT_METADATA: WorkspaceMetadata = {
  savedFlows: [],
  notes: {},
};

export class WorkspaceMetadataStore {
  constructor(private rootPath: string) {}

  public setRootPath(rootPath: string): void {
    this.rootPath = rootPath;
  }

  private filePath(): string {
    return path.join(this.rootPath, '.blackbox', 'workspace.json');
  }

  public load(): WorkspaceMetadata {
    if (!this.rootPath) {
      return { ...DEFAULT_METADATA, savedFlows: [], notes: {} };
    }
    try {
      const raw = fs.readFileSync(this.filePath(), 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceMetadata>;
      return {
        savedFlows: Array.isArray(parsed.savedFlows) ? parsed.savedFlows : [],
        notes: parsed.notes && typeof parsed.notes === 'object' ? parsed.notes : {},
      };
    } catch {
      return { savedFlows: [], notes: {} };
    }
  }

  public save(data: WorkspaceMetadata): void {
    if (!this.rootPath) {
      return;
    }
    const target = this.filePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }

  public upsertFlow(flow: SavedFlow): WorkspaceMetadata {
    const data = this.load();
    const idx = data.savedFlows.findIndex((f) => f.name === flow.name);
    if (idx >= 0) {
      data.savedFlows[idx] = flow;
    } else {
      data.savedFlows.push(flow);
    }
    this.save(data);
    return data;
  }

  public deleteFlow(name: string): WorkspaceMetadata {
    const data = this.load();
    data.savedFlows = data.savedFlows.filter((f) => f.name !== name);
    this.save(data);
    return data;
  }

  public setNote(relativePath: string, note: string): WorkspaceMetadata {
    const data = this.load();
    const trimmed = note.trim();
    if (trimmed) {
      data.notes[relativePath] = trimmed;
    } else {
      delete data.notes[relativePath];
    }
    this.save(data);
    return data;
  }
}
