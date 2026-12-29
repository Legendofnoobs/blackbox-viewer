import './styles.css';
import { BlackboxCanvas, type ZoomTier } from './canvas';
import { EditorPortal } from './editorPortal';
import type { HostMessage } from './types';

declare function acquireVsCodeApi(): {
  postMessage: (msg: unknown) => void;
};

const vscode = acquireVsCodeApi();

const canvasRoot = document.getElementById('canvas-root')!;
const editorPortalRoot = document.getElementById('editor-portal')!;
const engineBadge = document.getElementById('engine-badge')!;
const statsLabel = document.getElementById('stats-label')!;
const livePill = document.getElementById('live-pill')!;
const zoomLabel = document.getElementById('zoom-label')!;
const lodBadge = document.getElementById('lod-badge')!;
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const toggleEdges = document.getElementById('toggle-edges') as HTMLInputElement;
const toggleHidden = document.getElementById('toggle-hidden') as HTMLInputElement;
const btnFit = document.getElementById('btn-fit')!;
const btnRescan = document.getElementById('btn-rescan')!;
const toast = document.getElementById('toast')!;

let latestEditedPath: string | null = null;

const editors = new EditorPortal(editorPortalRoot, {
  onEdit: (relativePath, content) => {
    vscode.postMessage({ type: 'file:edit', relativePath, content });
  },
  onSave: (relativePath) => {
    vscode.postMessage({ type: 'file:save', relativePath });
  },
  onOpenInTab: (relativePath) => {
    vscode.postMessage({ type: 'file:open', relativePath });
  },
});

const canvas = new BlackboxCanvas(canvasRoot, {
  onOpenFile: (relativePath) => {
    vscode.postMessage({ type: 'file:read', relativePath });
  },
  onZoomChange: (zoom, tier: ZoomTier) => {
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    lodBadge.textContent = tier;
  },
});

function showError(message: string): void {
  engineBadge.textContent = 'Error';
  engineBadge.className = 'badge badge-error';
  toast.textContent = message;
  toast.classList.remove('hidden');
}

function clearError(): void {
  toast.classList.add('hidden');
}

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const msg = event.data;
  if (!msg) {
    return;
  }

  switch (msg.type) {
    case 'engine:status': {
      clearError();
      engineBadge.textContent = `Rust v${msg.payload.version}`;
      engineBadge.className = 'badge badge-ready';
      break;
    }
    case 'repo:graphResult': {
      clearError();
      const { nodes, edges, stats } = msg.payload;
      const totalMs = stats.scanDurationMs + stats.parseDurationMs;
      statsLabel.textContent = `${stats.totalNodes} files • ${stats.totalEdges} edges • ${stats.totalSymbols} sym • ${totalMs}ms`;
      canvas.setGraph(nodes, edges);
      break;
    }
    case 'file:content': {
      editors.openOrFocus(msg.payload);
      break;
    }
    case 'live:edit': {
      const { relativePath, addedLines, removedLines, source } = msg.payload;
      latestEditedPath = relativePath;
      canvas.markLiveEdit(relativePath, addedLines, removedLines);
      editors.applyLiveEdit(msg.payload);
      const name = relativePath.split('/').pop() ?? relativePath;
      const tag = source === 'disk' ? 'AI' : 'LIVE';
      livePill.textContent = `${tag}: ${name} (+${addedLines} -${removedLines})`;
      livePill.classList.remove('hidden');
      break;
    }
    case 'engine:error': {
      showError(msg.payload.message);
      break;
    }
  }
});

livePill.addEventListener('click', () => {
  if (!latestEditedPath) {
    return;
  }
  canvas.focusNode(latestEditedPath);
  vscode.postMessage({ type: 'file:read', relativePath: latestEditedPath });
});

searchInput.addEventListener('input', () => {
  canvas.setSearchQuery(searchInput.value);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    canvas.focusFirstMatch();
  }
});

toggleEdges.addEventListener('change', () => {
  canvas.setShowEdges(toggleEdges.checked);
});

toggleHidden.addEventListener('change', () => {
  vscode.postMessage({ type: 'repo:rescan', includeHidden: toggleHidden.checked });
});

btnRescan.addEventListener('click', () => {
  vscode.postMessage({ type: 'repo:rescan', includeHidden: toggleHidden.checked });
});

btnFit.addEventListener('click', () => {
  canvas.fitToView();
});

canvas.init().then(() => {
  vscode.postMessage({ type: 'webview:ready' });
});
