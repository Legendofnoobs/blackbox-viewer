import './styles.css';
import { BlackboxCanvas } from './canvas';
import type { HostMessage } from './types';

declare function acquireVsCodeApi(): {
  postMessage: (msg: unknown) => void;
};

const vscode = acquireVsCodeApi();

const canvasRoot = document.getElementById('canvas-root')!;
const engineBadge = document.getElementById('engine-badge')!;
const statsLabel = document.getElementById('stats-label')!;
const zoomLabel = document.getElementById('zoom-label')!;
const toggleHidden = document.getElementById('toggle-hidden') as HTMLInputElement;
const btnFit = document.getElementById('btn-fit')!;
const btnRescan = document.getElementById('btn-rescan')!;
const toast = document.getElementById('toast')!;

const canvas = new BlackboxCanvas(canvasRoot, {
  onOpenFile: (relativePath) => {
    vscode.postMessage({ type: 'file:open', relativePath });
  },
  onZoomChange: (zoom) => {
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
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
    case 'repo:scanResult': {
      clearError();
      const { files, stats } = msg.payload;
      statsLabel.textContent = `${stats.shownFiles} shown • ${stats.hiddenFiles} hidden • ${stats.scanDurationMs}ms`;
      canvas.setFiles(files);
      break;
    }
    case 'engine:error': {
      showError(msg.payload.message);
      break;
    }
  }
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
