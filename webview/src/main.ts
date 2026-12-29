import './styles.css';
import { BlackboxCanvas, type QuickFilter, type ZoomTier } from './canvas';
import { EditorPortal } from './editorPortal';
import { CanvasMinimap } from './minimap';
import type { LayoutMode } from './layout';
import type {
  BlastRadiusResult,
  ExplodeResult,
  GitCommitSummary,
  GitDiffResult,
  GraphEdge,
  GraphNode,
  HostMessage,
  HttpEndpoint,
  RuntimeRequestEvent,
  SavedFlow,
  TraceResult,
} from './types';

declare function acquireVsCodeApi(): {
  postMessage: (msg: unknown) => void;
};

const vscode = acquireVsCodeApi();

const canvasRoot = document.getElementById('canvas-root')!;
const loadingOverlay = document.getElementById('loading-overlay')!;
const loadingText = document.getElementById('loading-text')!;
const emptyFilterBanner = document.getElementById('empty-filter-banner')!;
const emptyFilterText = document.getElementById('empty-filter-text')!;
const btnResetFilters = document.getElementById('btn-reset-filters')!;

const nodeMenuTrigger = document.getElementById('node-menu-trigger')!;
const nodeActions = document.getElementById('node-actions')!;
const naTrace = document.getElementById('na-trace')!;
const naImpact = document.getElementById('na-impact')!;
const naExplode = document.getElementById('na-explode')!;
const naNote = document.getElementById('na-note')!;
const naPeek = document.getElementById('na-peek')!;
const naCopyPath = document.getElementById('na-copy-path')!;
const naFold = document.getElementById('na-fold')!;
const naFocus = document.getElementById('na-focus')!;
const naSplit = document.getElementById('na-split')!;

const inspector = document.getElementById('inspector')!;
const inspFilename = document.getElementById('insp-filename')!;
const inspPath = document.getElementById('insp-path')!;
const inspClose = document.getElementById('insp-close')!;
const inspOpen = document.getElementById('insp-open')!;
const inspPeek = document.getElementById('insp-peek')!;
const inspSplit = document.getElementById('insp-split')!;
const inspCopy = document.getElementById('insp-copy')!;
const inspTrace = document.getElementById('insp-trace')!;
const inspBlast = document.getElementById('insp-blast')!;
const inspExplode = document.getElementById('insp-explode')!;
const inspHistory = document.getElementById('insp-history')!;
const inspBody = document.getElementById('insp-body')!;

const engineDot = document.getElementById('engine-dot')!;
const rootSelect = document.getElementById('root-select') as HTMLSelectElement;
const healthPills = document.getElementById('health-pills')!;
const livePillWrap = document.getElementById('live-pill-wrap')!;
const livePill = document.getElementById('live-pill')!;
const livePillDismiss = document.getElementById('live-pill-dismiss')!;

const searchInput = document.getElementById('search-input') as HTMLInputElement;
const searchCount = document.getElementById('search-count')!;
const searchPrev = document.getElementById('search-prev')!;
const searchNext = document.getElementById('search-next')!;

const btnViewPopover = document.getElementById('btn-view-popover')!;
const viewPopover = document.getElementById('view-popover')!;
const activeFilterDot = document.getElementById('active-filter-dot')!;
const toggleEdges = document.getElementById('toggle-edges') as HTMLInputElement;
const toggleFold = document.getElementById('toggle-fold') as HTMLInputElement;
const toggleHeatmap = document.getElementById('toggle-heatmap') as HTMLInputElement;
const heatmapLegend = document.getElementById('heatmap-legend')!;
const toggleHidden = document.getElementById('toggle-hidden') as HTMLInputElement;
const toggleCardScroll = document.getElementById('toggle-card-scroll') as HTMLInputElement;
const toggleLenses = document.getElementById('toggle-lenses') as HTMLInputElement;
const settingsBackdrop = document.getElementById('settings-backdrop')!;
const settingsClose = document.getElementById('settings-close')!;
const btnOpenSettings = document.getElementById('btn-open-settings')!;
const settingMaxZoom = document.getElementById('setting-max-zoom') as HTMLInputElement;
const maxZoomVal = document.getElementById('max-zoom-val')!;
const settingLenses = document.getElementById('setting-lenses') as HTMLInputElement;
const settingCardScroll = document.getElementById('setting-card-scroll') as HTMLInputElement;
const hiddenToggleLabel = document.getElementById('hidden-toggle-label')!;
const quickFilterChips = document.getElementById('quick-filter-chips')!;
const languageFilterChips = document.getElementById('language-filter-chips')!;
const savedFlowsSection = document.getElementById('saved-flows-section')!;
const savedFlowsList = document.getElementById('saved-flows-list')!;

const btnLivePopover = document.getElementById('btn-live-popover')!;
const livePopover = document.getElementById('live-popover')!;
const btnLiveTrace = document.getElementById('btn-live-trace')!;
const liveStatusDesc = document.getElementById('live-status-desc')!;
const btnCopyCurl = document.getElementById('btn-copy-curl')!;
const btnMcpToggle = document.getElementById('btn-mcp-toggle')!;
const mcpStatusDesc = document.getElementById('mcp-status-desc')!;
const btnCopyMcp = document.getElementById('btn-copy-mcp')!;
const btnPalette = document.getElementById('btn-palette')!;
const paletteBackdrop = document.getElementById('palette-backdrop')!;
const paletteInput = document.getElementById('palette-input') as HTMLInputElement;
const paletteList = document.getElementById('palette-list')!;
const btnRescan = document.getElementById('btn-rescan')!;

const toast = document.getElementById('toast')!;
const toastText = document.getElementById('toast-text')!;
const toastClose = document.getElementById('toast-close')!;

const explodeModal = document.getElementById('explode-modal')!;
const diffModal = document.getElementById('diff-modal')!;
const promptBackdrop = document.getElementById('prompt-backdrop')!;
const promptTitle = document.getElementById('prompt-title')!;
const promptInput = document.getElementById('prompt-input') as HTMLInputElement;
const promptOk = document.getElementById('prompt-ok')!;
const promptCancel = document.getElementById('prompt-cancel')!;

const editorPortalRoot = document.getElementById('editor-portal')!;
const edgePill = document.getElementById('edge-pill')!;
const traceBar = document.getElementById('trace-bar')!;

const btnZoomOut = document.getElementById('btn-zoom-out')!;
const btnZoomIn = document.getElementById('btn-zoom-in')!;
const zoomLabel = document.getElementById('zoom-label')!;
const btnFit = document.getElementById('btn-fit')!;
const lodBadge = document.getElementById('lod-badge')!;
const btnHelp = document.getElementById('btn-help')!;
const helpPopover = document.getElementById('help-popover')!;

const minimapWrap = document.getElementById('minimap-wrap')!;
const minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement;
const btnMinimapToggle = document.getElementById('btn-minimap-toggle')!;

let livePillTargetPath: string | null = null;
let savedFlows: SavedFlow[] = [];
let notesMap: Record<string, string> = {};
let runtimeRunning = false;
let runtimePort = 4319;
let mcpRunning = false;
let mcpPort = 4320;
let currentNodes: GraphNode[] = [];
let currentRoutes: HttpEndpoint[] = [];
let currentEdges: GraphEdge[] = [];
let activeFilter: QuickFilter = 'none';
let activeLanguage: string | null = null;
let searchMatches: string[] = [];
let searchMatchIndex = 0;

let activePromptResolve: ((value: string | null) => void) | null = null;
let toastTimer: number | null = null;
let transitionTimer: number | null = null;
let transitionSafetyTimer: number | null = null;
let isTransitioningToEditor = false;
let hoveredActionPath: string | null = null;
let selectedInspectPath: string | null = null;
let menuOpen = false;
let hideActionsTimer: number | null = null;

function copyTextWithToast(text: string, label: string): void {
  navigator.clipboard?.writeText(text).then(
    () => showToast(`Copied ${label}`, 'info', 1800),
    () => showToast(text, 'info', 5000)
  );
}

function openQuickPeek(relativePath: string): void {
  const rect = canvas.getNodeScreenRect(relativePath);
  if (rect) {
    editors.setNextOriginRect(rect);
  }
  vscode.postMessage({ type: 'file:read', relativePath });
}

function renderInspector(relativePath: string | null): void {
  selectedInspectPath = relativePath;
  if (!relativePath) {
    inspector.classList.add('hidden');
    return;
  }
  const node = canvas.getNodeData(relativePath);
  if (!node) {
    inspector.classList.add('hidden');
    return;
  }

  inspFilename.textContent = node.file.name;
  inspPath.textContent = relativePath;
  inspBody.innerHTML = '';

  // Health & Metadata badges
  const metaSec = document.createElement('div');
  metaSec.className = 'insp-section';
  const metaGrid = document.createElement('div');
  metaGrid.className = 'insp-meta-grid';
  const badges: { text: string; cls?: string }[] = [
    { text: node.file.language },
    { text: node.file.category },
    { text: `${node.file.lineCount}L` },
    { text: `${node.symbols.length} exports` },
  ];
  if (node.churnCount > 0) {
    badges.push({ text: `${node.churnCount} commits (30d)` });
  }
  if (node.gitStatus) {
    badges.push({ text: `git: ${node.gitStatus}` });
  }
  if (node.inCycle) {
    badges.push({ text: 'Cycle', cls: 'insp-badge-cycle' });
  }
  if (node.isHub) {
    badges.push({ text: 'Hub' });
  }
  if (node.isUnreferenced) {
    badges.push({ text: 'Unused' });
  }
  for (const b of badges) {
    const span = document.createElement('span');
    span.className = b.cls ? `insp-badge ${b.cls}` : 'insp-badge';
    span.textContent = b.text;
    metaGrid.appendChild(span);
  }
  metaSec.appendChild(metaGrid);
  inspBody.appendChild(metaSec);

  // Note section (readable & editable!)
  const noteSec = document.createElement('div');
  noteSec.className = 'insp-section';
  const noteTitle = document.createElement('div');
  noteTitle.className = 'insp-sec-title';
  noteTitle.textContent = 'Note';
  const noteArea = document.createElement('textarea');
  noteArea.className = 'insp-note-box';
  noteArea.placeholder = 'Add an architectural note for this file…';
  noteArea.value = notesMap[relativePath] ?? '';
  const noteSave = document.createElement('button');
  noteSave.type = 'button';
  noteSave.className = 'insp-note-save';
  noteSave.textContent = 'Save Note';
  noteSave.addEventListener('click', () => {
    vscode.postMessage({ type: 'note:set', relativePath, note: noteArea.value });
    showToast('Note saved', 'info', 1600);
  });
  noteSec.append(noteTitle, noteArea, noteSave);
  inspBody.appendChild(noteSec);

  // Diagnostics section
  const diag = canvas.getDiagnosticsForFile(relativePath);
  if (diag && diag.lines.length > 0) {
    const diagSec = document.createElement('div');
    diagSec.className = 'insp-section';
    const t = document.createElement('div');
    t.className = 'insp-sec-title';
    t.textContent = `Diagnostics (${diag.errorCount} err · ${diag.warningCount} warn)`;
    diagSec.appendChild(t);
    for (const dl of diag.lines.slice(0, 12)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `insp-row-btn ${dl.severity === 'error' ? 'insp-diag-err' : 'insp-diag-warn'}`;
      btn.textContent = `L${dl.line}: ${dl.message}`;
      btn.addEventListener('click', () => openNodeInNativeEditor(relativePath, dl.line));
      diagSec.appendChild(btn);
    }
    inspBody.appendChild(diagSec);
  }

  // Routes section
  const routes = canvas.getRoutesForFile(relativePath);
  if (routes.length > 0) {
    const rSec = document.createElement('div');
    rSec.className = 'insp-section';
    const t = document.createElement('div');
    t.className = 'insp-sec-title';
    t.textContent = `Endpoints (${routes.length})`;
    rSec.appendChild(t);
    for (const r of routes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn insp-route-tag';
      btn.textContent = `${r.method} ${r.rawPath} (L${r.line})`;
      btn.addEventListener('click', () => openNodeInNativeEditor(relativePath, r.line));
      rSec.appendChild(btn);
    }
    inspBody.appendChild(rSec);
  }

  // Exports section
  if (node.symbols.length > 0) {
    const sSec = document.createElement('div');
    sSec.className = 'insp-section';
    const t = document.createElement('div');
    t.className = 'insp-sec-title';
    t.textContent = `Exports (${node.symbols.length})`;
    sSec.appendChild(t);
    for (const sym of node.symbols.slice(0, 20)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn';
      btn.textContent = `${sym.exported ? 'export ' : ''}${sym.kind} ${sym.name} (L${sym.startLine})`;
      btn.title = 'Click to show cross-file LSP references · Double-click to open';
      btn.addEventListener('click', () => {
        vscode.postMessage({
          type: 'lsp:symbolLinks',
          relativePath,
          line: sym.startLine,
          symbolName: sym.name,
        });
      });
      btn.addEventListener('dblclick', () => openNodeInNativeEditor(relativePath, sym.startLine));
      sSec.appendChild(btn);
    }
    inspBody.appendChild(sSec);
  }

  // Connected callers / callees
  const conn = canvas.getConnectedFiles(relativePath);
  if (conn.incoming.length > 0 || conn.outgoing.length > 0) {
    const dSec = document.createElement('div');
    dSec.className = 'insp-section';
    const t = document.createElement('div');
    t.className = 'insp-sec-title';
    t.textContent = `Dependencies (←${conn.incoming.length} / ${conn.outgoing.length}→)`;
    dSec.appendChild(t);
    for (const e of conn.incoming.slice(0, 10)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn';
      btn.textContent = `← ${e.source}`;
      btn.addEventListener('click', () => {
        canvas.focusNode(e.source);
        canvas.setSelectedPath(e.source);
      });
      dSec.appendChild(btn);
    }
    for (const e of conn.outgoing.slice(0, 10)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn';
      btn.textContent = `→ ${e.target}`;
      btn.addEventListener('click', () => {
        canvas.focusNode(e.target);
        canvas.setSelectedPath(e.target);
      });
      dSec.appendChild(btn);
    }
    inspBody.appendChild(dSec);
  }

  inspector.classList.remove('hidden');
}

inspClose.addEventListener('click', () => canvas.setSelectedPath(null));
inspOpen.addEventListener('click', () => {
  if (selectedInspectPath) {
    openNodeInNativeEditor(selectedInspectPath);
  }
});
inspPeek.addEventListener('click', () => {
  if (selectedInspectPath) {
    openQuickPeek(selectedInspectPath);
  }
});
inspSplit.addEventListener('click', () => {
  if (selectedInspectPath) {
    vscode.postMessage({ type: 'file:open', relativePath: selectedInspectPath });
  }
});
inspCopy.addEventListener('click', () => {
  if (selectedInspectPath) {
    copyTextWithToast(selectedInspectPath, 'path');
  }
});
inspTrace.addEventListener('click', () => {
  if (selectedInspectPath) {
    vscode.postMessage({
      type: 'trace:request',
      fromPath: selectedInspectPath,
      includeHidden: toggleHidden.checked,
    });
  }
});
inspBlast.addEventListener('click', () => {
  if (selectedInspectPath) {
    vscode.postMessage({
      type: 'blast:request',
      fromPath: selectedInspectPath,
      includeHidden: toggleHidden.checked,
    });
  }
});
inspExplode.addEventListener('click', () => {
  if (selectedInspectPath) {
    vscode.postMessage({ type: 'symbol:explode', filePath: selectedInspectPath });
  }
});
inspHistory.addEventListener('click', () => {
  if (selectedInspectPath) {
    vscode.postMessage({ type: 'git:commits', relativePath: selectedInspectPath });
  }
});

function askInlinePrompt(title: string, initialValue = ''): Promise<string | null> {
  if (activePromptResolve) {
    activePromptResolve(null);
    activePromptResolve = null;
  }
  closeAllPopovers();
  promptTitle.textContent = title;
  promptInput.value = initialValue;
  promptBackdrop.classList.remove('hidden');
  window.setTimeout(() => {
    promptInput.focus();
    promptInput.select();
  }, 10);

  return new Promise((resolve) => {
    activePromptResolve = resolve;
  });
}

function closeInlinePrompt(result: string | null): void {
  promptBackdrop.classList.add('hidden');
  const resolve = activePromptResolve;
  activePromptResolve = null;
  resolve?.(result);
}

promptOk.addEventListener('click', () => closeInlinePrompt(promptInput.value));
promptCancel.addEventListener('click', () => closeInlinePrompt(null));
promptBackdrop.addEventListener('click', (e) => {
  if (e.target === promptBackdrop) {
    closeInlinePrompt(null);
  }
});
promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    closeInlinePrompt(promptInput.value);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeInlinePrompt(null);
  }
});

function showToast(message: string, kind: 'error' | 'info' = 'error', autoDismissMs?: number): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.classList.toggle('toast-info', kind === 'info');
  toastText.textContent = message;
  toast.classList.remove('hidden');
  if (kind === 'error') {
    engineDot.className = 'engine-dot dot-error';
    engineDot.title = message;
  }
  if (autoDismissMs) {
    toastTimer = window.setTimeout(() => {
      toast.classList.add('hidden');
      toastTimer = null;
    }, autoDismissMs);
  }
}

function clearToast(): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.classList.add('hidden');
}

toastClose.addEventListener('click', clearToast);

const popoverPairs: { btn: HTMLElement; panel: HTMLElement }[] = [
  { btn: btnViewPopover, panel: viewPopover },
  { btn: btnLivePopover, panel: livePopover },
  { btn: btnHelp, panel: helpPopover },
];

function closeAllPopovers(): void {
  for (const { btn, panel } of popoverPairs) {
    panel.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
  }
}

function togglePopover(btn: HTMLElement, panel: HTMLElement): void {
  const willOpen = panel.classList.contains('hidden');
  closeAllPopovers();
  if (willOpen) {
    panel.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
  }
}

popoverPairs.forEach(({ btn, panel }) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(btn, panel);
  });
});

function shortDisambiguatedLabel(filePath: string, allPaths: string[]): string {
  const parts = filePath.split('/');
  const base = parts[parts.length - 1] ?? filePath;
  const dupCount = allPaths.filter((p) => p.split('/').pop() === base).length;
  if (dupCount > 1 && parts.length >= 2) {
    return `${parts[parts.length - 2]}/${base}`;
  }
  return base;
}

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
  onTrace: (relativePath) => {
    editors.close();
    vscode.postMessage({
      type: 'trace:request',
      fromPath: relativePath,
      includeHidden: toggleHidden.checked,
    });
  },
  onClose: () => {
    canvas.restoreCamera();
  },
});

function clearTransitionState(): void {
  if (transitionTimer !== null) {
    window.clearTimeout(transitionTimer);
    transitionTimer = null;
  }
  if (transitionSafetyTimer !== null) {
    window.clearTimeout(transitionSafetyTimer);
    transitionSafetyTimer = null;
  }
  isTransitioningToEditor = false;
  document.body.classList.remove('transitioning-to-editor');
}

function closeNodeMenu(hideTrigger = false): void {
  menuOpen = false;
  nodeActions.classList.add('hidden');
  if (hideTrigger) {
    nodeMenuTrigger.classList.add('hidden');
  }
}

function openNodeInNativeEditor(relativePath: string, line?: number): void {
  clearTransitionState();
  closeNodeMenu(true);
  closeAllPopovers();
  isTransitioningToEditor = true;
  canvas.expandToNode(relativePath);
  document.body.classList.add('transitioning-to-editor');
  transitionTimer = window.setTimeout(() => {
    vscode.postMessage({ type: 'file:openInPlace', relativePath, line });
    transitionTimer = null;
  }, 60);
  transitionSafetyTimer = window.setTimeout(() => {
    document.body.classList.remove('transitioning-to-editor');
    isTransitioningToEditor = false;
    transitionSafetyTimer = null;
  }, 600);
}

const minimap = new CanvasMinimap(minimapCanvas, (worldX, worldY) => {
  canvas.navigateToWorld(worldX, worldY);
});

const canvas = new BlackboxCanvas(canvasRoot, {
  onOpenFile: (relativePath, _rect, line) => {
    openNodeInNativeEditor(relativePath, line);
  },
  onSelectFile: (relativePath) => {
    renderInspector(relativePath);
  },
  onContextMenu: (relativePath, clientX, clientY) => {
    closeAllPopovers();
    hoveredActionPath = relativePath;
    naFocus.classList.toggle('active', canvas.isFileFocused(relativePath));
    naFold.querySelector('span')!.textContent = canvas.isFileFolded(relativePath)
      ? 'Unfold card'
      : 'Fold card';
    const menuW = 190;
    const menuH = 290;
    const menuLeft = Math.max(12, Math.min(window.innerWidth - menuW - 12, clientX));
    const menuTop = Math.max(54, Math.min(window.innerHeight - menuH - 12, clientY));
    nodeActions.style.left = `${menuLeft}px`;
    nodeActions.style.top = `${menuTop}px`;
    nodeActions.classList.remove('hidden');
    menuOpen = true;
  },
  onHoverFile: (relativePath, rect) => {
    if (hideActionsTimer !== null) {
      window.clearTimeout(hideActionsTimer);
      hideActionsTimer = null;
    }
    if (!menuOpen || hoveredActionPath === relativePath) {
      hoveredActionPath = relativePath;
      naFocus.classList.toggle('active', canvas.isFileFocused(relativePath));
      naFold.querySelector('span')!.textContent = canvas.isFileFolded(relativePath)
        ? 'Unfold Card'
        : 'Fold Card';
      const btnLeft = Math.max(12, Math.min(window.innerWidth - 36, rect.left + rect.width - 30));
      const btnTop = Math.max(58, rect.top - 26);
      nodeMenuTrigger.style.left = `${btnLeft}px`;
      nodeMenuTrigger.style.top = `${btnTop}px`;
      nodeMenuTrigger.classList.remove('hidden');
    }
  },
  onHoverLeave: () => {
    hideActionsTimer = window.setTimeout(() => {
      if (!menuOpen) {
        nodeMenuTrigger.classList.add('hidden');
      }
    }, 180);
  },
  onEdgePill: (pill) => {
    if (!pill) {
      edgePill.classList.add('hidden');
      return;
    }
    edgePill.textContent = pill.label;
    edgePill.style.left = `${pill.x}px`;
    edgePill.style.top = `${pill.y}px`;
    edgePill.classList.toggle('route-pill', pill.isRoute);
    edgePill.classList.remove('hidden');
  },
  onZoomChange: (zoom, tier: ZoomTier) => {
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    lodBadge.textContent = tier.charAt(0) + tier.slice(1).toLowerCase();
  },
  onMinimapUpdate: (state) => {
    minimap.render(state);
  },
});

nodeMenuTrigger.addEventListener('mouseenter', () => {
  if (hideActionsTimer !== null) {
    window.clearTimeout(hideActionsTimer);
    hideActionsTimer = null;
  }
});

nodeMenuTrigger.addEventListener('mouseleave', () => {
  hideActionsTimer = window.setTimeout(() => {
    if (!menuOpen) {
      nodeMenuTrigger.classList.add('hidden');
    }
  }, 180);
});

nodeMenuTrigger.addEventListener('click', (e) => {
  e.stopPropagation();
  if (menuOpen) {
    closeNodeMenu(false);
    return;
  }
  closeAllPopovers();
  const rect = nodeMenuTrigger.getBoundingClientRect();
  const menuW = 184;
  const menuLeft = Math.max(12, Math.min(window.innerWidth - menuW - 12, rect.right - menuW));
  const menuTop = Math.min(window.innerHeight - 260, rect.bottom + 6);
  nodeActions.style.left = `${menuLeft}px`;
  nodeActions.style.top = `${menuTop}px`;
  nodeActions.classList.remove('hidden');
  menuOpen = true;
});

nodeActions.addEventListener('mouseenter', () => {
  if (hideActionsTimer !== null) {
    window.clearTimeout(hideActionsTimer);
    hideActionsTimer = null;
  }
});

window.addEventListener('pointerdown', (e) => {
  const target = e.target as Node;
  if (menuOpen && !nodeActions.contains(target) && !nodeMenuTrigger.contains(target)) {
    closeNodeMenu(true);
  }
  const insidePopover = popoverPairs.some(
    ({ btn, panel }) => btn.contains(target) || panel.contains(target)
  );
  if (!insidePopover) {
    closeAllPopovers();
  }
});

naTrace.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  vscode.postMessage({
    type: 'trace:request',
    fromPath: hoveredActionPath,
    includeHidden: toggleHidden.checked,
  });
  closeNodeMenu(true);
});

naImpact.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  vscode.postMessage({
    type: 'blast:request',
    fromPath: hoveredActionPath,
    includeHidden: toggleHidden.checked,
  });
  closeNodeMenu(true);
});

naExplode.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  vscode.postMessage({ type: 'symbol:explode', filePath: hoveredActionPath });
  closeNodeMenu(true);
});

naPeek.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  const targetPath = hoveredActionPath;
  closeNodeMenu(true);
  openQuickPeek(targetPath);
});

naCopyPath.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  const targetPath = hoveredActionPath;
  closeNodeMenu(true);
  copyTextWithToast(targetPath, 'path');
});

naNote.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  const existing = notesMap[hoveredActionPath] ?? '';
  const targetPath = hoveredActionPath;
  closeNodeMenu(true);
  askInlinePrompt(`Note for ${targetPath}`, existing).then((next) => {
    if (next !== null) {
      vscode.postMessage({ type: 'note:set', relativePath: targetPath, note: next });
    }
  });
});

naFold.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  canvas.toggleFoldNode(hoveredActionPath);
  closeNodeMenu(false);
});

naFocus.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  const active = canvas.toggleFocusNeighbors(hoveredActionPath);
  naFocus.classList.toggle('active', active);
  closeNodeMenu(false);
});

naSplit.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  vscode.postMessage({ type: 'file:open', relativePath: hoveredActionPath });
  closeNodeMenu(true);
});

function setFilterState(filter: QuickFilter, language: string | null = activeLanguage): void {
  activeFilter = filter;
  activeLanguage = language;
  canvas.setActiveFilter(filter);
  canvas.setLanguageFilter(language);

  quickFilterChips.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.filter === filter);
  });
  languageFilterChips.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
    chip.classList.toggle('active', (chip.dataset.lang || null) === language);
  });
  const hasAny = filter !== 'none' || language !== null;
  activeFilterDot.classList.toggle('hidden', !hasAny);
  renderHealthPills();

  if (hasAny && currentNodes.length > 0 && canvas.getFilterMatchCount() === 0) {
    emptyFilterText.textContent = `No files match "${filter !== 'none' ? filter : language}".`;
    emptyFilterBanner.classList.remove('hidden');
  } else {
    emptyFilterBanner.classList.add('hidden');
  }
}

btnResetFilters.addEventListener('click', () => setFilterState('none', null));

quickFilterChips.querySelectorAll<HTMLButtonElement>('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const next = (chip.dataset.filter as QuickFilter) ?? 'none';
    setFilterState(next);
  });
});

function renderLanguageChips(nodes: GraphNode[]): void {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const lang = n.file.language;
    counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  languageFilterChips.innerHTML = '';
  if (sorted.length <= 1) {
    languageFilterChips.classList.add('hidden');
    return;
  }
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = activeLanguage === null ? 'chip active' : 'chip';
  allBtn.dataset.lang = '';
  allBtn.textContent = 'All langs';
  allBtn.addEventListener('click', () => setFilterState(activeFilter, null));
  languageFilterChips.appendChild(allBtn);

  for (const [lang, count] of sorted.slice(0, 6)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = activeLanguage === lang ? 'chip active' : 'chip';
    btn.dataset.lang = lang;
    btn.textContent = `${lang} (${count})`;
    btn.addEventListener('click', () =>
      setFilterState(activeFilter, activeLanguage === lang ? null : lang)
    );
    languageFilterChips.appendChild(btn);
  }
  languageFilterChips.classList.remove('hidden');
}

function renderHealthPills(): void {
  const counts = canvas.getHealthCounts();
  healthPills.innerHTML = '';

  const defs: { count: number; label: string; cls: string; filter: QuickFilter }[] = [
    { count: counts.errors, label: counts.errors === 1 ? 'error' : 'errors', cls: 'pill-error', filter: 'errors' },
    { count: counts.cycles, label: counts.cycles === 1 ? 'cycle' : 'cycles', cls: 'pill-cycle', filter: 'cycles' },
    { count: counts.backwards, label: 'reverse', cls: 'pill-cycle', filter: 'backwards' },
    { count: counts.modified, label: 'mod', cls: 'pill-mod', filter: 'changed' },
  ];

  for (const d of defs) {
    if (d.count <= 0) {
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `health-pill ${d.cls}${activeFilter === d.filter ? ' active' : ''}`;
    btn.textContent = `${d.count} ${d.label}`;
    btn.title = `Filter canvas to ${d.label}`;
    btn.addEventListener('click', () => {
      setFilterState(activeFilter === d.filter ? 'none' : d.filter);
    });
    healthPills.appendChild(btn);
  }
}

function updateSearchUI(): void {
  searchMatches = canvas.getSearchMatches();
  const hasQuery = searchInput.value.trim().length > 0;
  if (!hasQuery) {
    searchCount.classList.add('hidden');
    searchPrev.classList.add('hidden');
    searchNext.classList.add('hidden');
    return;
  }
  searchMatchIndex = Math.min(searchMatchIndex, Math.max(0, searchMatches.length - 1));
  searchCount.textContent =
    searchMatches.length === 0 ? '0' : `${searchMatchIndex + 1}/${searchMatches.length}`;
  searchCount.classList.remove('hidden');
  searchPrev.classList.toggle('hidden', searchMatches.length <= 1);
  searchNext.classList.toggle('hidden', searchMatches.length <= 1);
}

function stepSearch(delta: number): void {
  if (searchMatches.length === 0) {
    return;
  }
  searchMatchIndex = (searchMatchIndex + delta + searchMatches.length) % searchMatches.length;
  canvas.focusMatchAt(searchMatchIndex);
  updateSearchUI();
}

searchInput.addEventListener('input', () => {
  searchMatchIndex = 0;
  canvas.setSearchQuery(searchInput.value);
  updateSearchUI();
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (searchMatches.length > 0) {
      canvas.focusMatchAt(searchMatchIndex);
      if (searchMatches.length > 1) {
        searchMatchIndex = (searchMatchIndex + (e.shiftKey ? -1 : 1) + searchMatches.length) % searchMatches.length;
        updateSearchUI();
      }
    }
  }
});

searchPrev.addEventListener('click', () => stepSearch(-1));
searchNext.addEventListener('click', () => stepSearch(1));

function renderTraceBar(trace: TraceResult): void {
  traceBar.innerHTML = '';
  if (trace.steps.length === 0) {
    traceBar.classList.add('hidden');
    canvas.clearTrace();
    showToast(
      `No outgoing flow found from ${trace.originPath.split('/').pop() ?? trace.originPath}.`,
      'info',
      3200
    );
    return;
  }

  const paths = trace.steps.map((s) => s.filePath);
  canvas.setTracedPaths(paths, 'forward');
  canvas.fitPaths(paths);

  trace.steps.forEach((step, idx) => {
    if (idx > 0) {
      const arrow = document.createElement('span');
      arrow.className = 'trace-arrow';
      arrow.textContent = step.edgeKind === 'routeCall' ? `── ${step.detail} ──▸` : '▸';
      traceBar.appendChild(arrow);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = step.edgeKind === 'routeCall' ? 'trace-step route-step' : 'trace-step';
    btn.textContent = shortDisambiguatedLabel(step.filePath, paths);
    btn.title = `${step.filePath} (${step.role}) — click to focus, double-click to open`;
    btn.addEventListener('click', () => canvas.focusNode(step.filePath));
    btn.addEventListener('dblclick', () => openNodeInNativeEditor(step.filePath, step.line));
    traceBar.appendChild(btn);
  });

  const saveFlowBtn = document.createElement('button');
  saveFlowBtn.type = 'button';
  saveFlowBtn.className = 'trace-save';
  saveFlowBtn.textContent = 'Save';
  saveFlowBtn.addEventListener('click', () => {
    const def = trace.originPath.split('/').pop() ?? 'Flow';
    askInlinePrompt('Save flow bookmark as:', `${def} Flow`).then((name) => {
      if (name?.trim()) {
        vscode.postMessage({
          type: 'flow:save',
          name: name.trim(),
          fromPath: trace.originPath,
          mode: 'forward',
        });
      }
    });
  });
  traceBar.appendChild(saveFlowBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'trace-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Clear trace spotlight (Esc)';
  closeBtn.addEventListener('click', () => {
    traceBar.classList.add('hidden');
    canvas.clearTrace();
  });
  traceBar.appendChild(closeBtn);
  traceBar.classList.remove('hidden');
}

function renderBlastBar(blast: BlastRadiusResult): void {
  traceBar.innerHTML = '';
  if (blast.steps.length === 0) {
    traceBar.classList.add('hidden');
    canvas.clearTrace();
    showToast(
      `No upstream callers found for ${blast.targetPath.split('/').pop() ?? blast.targetPath}.`,
      'info',
      3200
    );
    return;
  }

  const paths = blast.steps.map((s) => s.filePath);
  canvas.setTracedPaths(paths, 'blast');
  canvas.fitPaths(paths);

  const summary = document.createElement('span');
  summary.className = 'trace-summary';
  summary.textContent = `Impact: ${blast.summary.totalFiles} files · ${blast.summary.routes} routes · ${blast.summary.uiComponents} UI`;
  traceBar.appendChild(summary);

  blast.steps.forEach((step, idx) => {
    if (idx > 0) {
      const arrow = document.createElement('span');
      arrow.className = 'trace-arrow';
      arrow.textContent = '◂';
      traceBar.appendChild(arrow);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'trace-step impact-step';
    btn.textContent = shortDisambiguatedLabel(step.filePath, paths);
    btn.title = `${step.filePath} (${step.role}) — click to focus, double-click to open`;
    btn.addEventListener('click', () => canvas.focusNode(step.filePath));
    btn.addEventListener('dblclick', () => openNodeInNativeEditor(step.filePath, step.line));
    traceBar.appendChild(btn);
  });

  const saveBlastBtn = document.createElement('button');
  saveBlastBtn.type = 'button';
  saveBlastBtn.className = 'trace-save';
  saveBlastBtn.textContent = 'Save';
  saveBlastBtn.addEventListener('click', () => {
    const def = blast.targetPath.split('/').pop() ?? 'Impact';
    askInlinePrompt('Save impact bookmark as:', `${def} Impact`).then((name) => {
      if (name?.trim()) {
        vscode.postMessage({
          type: 'flow:save',
          name: name.trim(),
          fromPath: blast.targetPath,
          mode: 'blast',
        });
      }
    });
  });
  traceBar.appendChild(saveBlastBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'trace-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Clear blast radius (Esc)';
  closeBtn.addEventListener('click', () => {
    traceBar.classList.add('hidden');
    canvas.clearTrace();
  });
  traceBar.appendChild(closeBtn);
  traceBar.classList.remove('hidden');
}

function renderExplodeModal(res: ExplodeResult): void {
  explodeModal.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'ex-header';

  const title = document.createElement('span');
  title.className = 'ex-title';
  title.textContent = `${res.filePath} · ${res.symbols.length} exports · ${res.edges.length} internal calls`;

  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close ×';
  closeBtn.addEventListener('click', () => explodeModal.classList.add('hidden'));
  header.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'ex-body';

  if (res.symbols.length === 0) {
    const empty = document.createElement('div');
    empty.style.color = '#71717a';
    empty.style.fontSize = '12.5px';
    empty.textContent = 'No exports extracted for this file.';
    body.appendChild(empty);
  } else {
    for (const sym of res.symbols) {
      const card = document.createElement('div');
      card.className = 'ex-sym-card';
      const callsOut = res.edges.filter((e) => e.fromSymbol === sym.name).map((e) => e.toSymbol);

      const kind = document.createElement('div');
      kind.className = 'ex-sym-kind';
      kind.textContent = `${sym.kind}${sym.exported ? ' · export' : ''} · L${sym.startLine}`;

      const name = document.createElement('div');
      name.className = 'ex-sym-name';
      name.textContent = sym.name;

      const meta = document.createElement('div');
      meta.className = 'ex-sym-meta';
      meta.textContent = callsOut.length > 0 ? `Calls ${callsOut.join(', ')}` : 'No outgoing calls';

      card.append(kind, name, meta);
      card.addEventListener('click', () => {
        explodeModal.classList.add('hidden');
        openNodeInNativeEditor(res.filePath, sym.startLine);
      });
      body.appendChild(card);
    }
  }

  explodeModal.append(header, body);
  explodeModal.classList.remove('hidden');
}

function renderSavedFlows(flows: SavedFlow[]): void {
  savedFlows = flows;
  savedFlowsList.innerHTML = '';
  if (flows.length === 0) {
    savedFlowsSection.classList.add('hidden');
    return;
  }
  savedFlowsSection.classList.remove('hidden');
  for (const flow of flows) {
    const row = document.createElement('div');
    row.className = 'saved-flow-row';

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'saved-flow-run';
    runBtn.textContent = flow.name;
    runBtn.title = `${flow.mode === 'blast' ? 'Blast radius' : 'Trace flow'} from ${flow.fromPath}`;
    runBtn.addEventListener('click', () => {
      closeAllPopovers();
      vscode.postMessage({
        type: flow.mode === 'blast' ? 'blast:request' : 'trace:request',
        fromPath: flow.fromPath,
        includeHidden: toggleHidden.checked,
      });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'saved-flow-del';
    delBtn.textContent = '×';
    delBtn.title = `Delete "${flow.name}"`;
    delBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'flow:delete', name: flow.name });
    });

    row.append(runBtn, delBtn);
    savedFlowsList.appendChild(row);
  }
}

function renderCommitsModal(relativePath: string | null, commits: GitCommitSummary[]): void {
  diffModal.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'ex-header';
  const title = document.createElement('span');
  title.className = 'ex-title';
  title.textContent = relativePath ? `History · ${relativePath}` : 'Recent commits';
  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => diffModal.classList.add('hidden'));
  header.append(title, closeBtn);

  const list = document.createElement('div');
  list.className = 'commit-list';
  if (commits.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'palette-meta';
    empty.textContent = 'No git commits found';
    list.appendChild(empty);
  } else {
    for (const c of commits) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'commit-row';
      const subj = document.createElement('span');
      subj.className = 'commit-subject';
      subj.textContent = c.subject;
      const meta = document.createElement('span');
      meta.className = 'commit-meta';
      meta.textContent = `${c.shortHash} · ${c.author} · ${c.relativeDate}`;
      row.append(subj, meta);
      row.addEventListener('click', () => {
        vscode.postMessage({
          type: 'git:diff',
          ref: c.hash,
          relativePath: relativePath ?? undefined,
        });
      });
      list.appendChild(row);
    }
  }
  diffModal.append(header, list);
  diffModal.classList.remove('hidden');
}

function renderDiffModal(res: GitDiffResult): void {
  diffModal.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'ex-header';
  const title = document.createElement('span');
  title.className = 'ex-title';
  title.textContent = `${res.label} · ${res.files.length} files`;
  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => diffModal.classList.add('hidden'));
  header.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'diff-body';
  if (!res.diffText.trim()) {
    const empty = document.createElement('div');
    empty.className = 'diff-meta';
    empty.textContent = 'No diff changes to display';
    body.appendChild(empty);
  } else {
    for (const line of res.diffText.split('\n').slice(0, 1200)) {
      const div = document.createElement('div');
      div.className = 'diff-line';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) {
        div.classList.add('diff-meta');
      } else if (line.startsWith('@@')) {
        div.classList.add('diff-hunk');
      } else if (line.startsWith('+')) {
        div.classList.add('diff-add');
      } else if (line.startsWith('-')) {
        div.classList.add('diff-del');
      }
      div.textContent = line || ' ';
      body.appendChild(div);
    }
  }
  diffModal.append(header, body);
  diffModal.classList.remove('hidden');
}

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const msg = event.data;
  if (!msg) {
    return;
  }

  switch (msg.type) {
    case 'engine:status': {
      clearToast();
      engineDot.className = 'engine-dot dot-ready';
      engineDot.title = `Rust engine v${msg.payload.version} connected`;
      break;
    }
    case 'repo:graphResult': {
      clearToast();
      loadingOverlay.classList.add('hidden');
      btnRescan.classList.remove('spinning');
      btnRescan.classList.remove('stale');
      btnRescan.textContent = 'Rescan';
      btnRescan.title = 'Rescan workspace';

      const { nodes, edges, routes, stats } = msg.payload;
      currentNodes = nodes;
      currentRoutes = routes;
      currentEdges = edges;
      hiddenToggleLabel.textContent =
        stats.hiddenFiles > 0 ? `Configs & Tests (+${stats.hiddenFiles})` : 'Configs & Tests';
      canvas.setGraph(nodes, edges, routes);
      renderLanguageChips(nodes);
      renderHealthPills();
      updateSearchUI();
      break;
    }
    case 'file:content': {
      editors.openExpanded(msg.payload);
      break;
    }
    case 'live:edit': {
      const { relativePath, addedLines, removedLines, source, content, changedLines } = msg.payload;
      livePillTargetPath = relativePath;
      canvas.markLiveEdit(relativePath, addedLines, removedLines, content, changedLines);
      editors.applyLiveEdit(msg.payload);
      const name = relativePath.split('/').pop() ?? relativePath;
      const tag = source === 'disk' ? 'AI' : 'LIVE';
      livePill.textContent =
        addedLines === 0 && removedLines === 0
          ? `${tag}: ${name} (updated)`
          : `${tag}: ${name} (+${addedLines} -${removedLines})`;
      livePillWrap.classList.remove('hidden');
      break;
    }
    case 'diagnostics:update': {
      canvas.setDiagnostics(msg.payload);
      renderHealthPills();
      break;
    }
    case 'trace:result': {
      renderTraceBar(msg.payload);
      break;
    }
    case 'blast:result': {
      renderBlastBar(msg.payload);
      break;
    }
    case 'symbol:exploded': {
      renderExplodeModal(msg.payload);
      break;
    }
    case 'workspace:metadata': {
      notesMap = msg.payload.notes ?? {};
      canvas.setNotes(notesMap);
      renderSavedFlows(msg.payload.savedFlows ?? []);
      break;
    }
    case 'runtime:status': {
      runtimeRunning = msg.payload.running;
      runtimePort = msg.payload.port;
      btnLivePopover.textContent = runtimeRunning ? `Live :${runtimePort}` : 'Live: Off';
      btnLivePopover.classList.toggle('running', runtimeRunning);
      btnLiveTrace.textContent = runtimeRunning ? 'Stop' : 'Start';
      liveStatusDesc.innerHTML = runtimeRunning
        ? `Listening on <code>127.0.0.1:${runtimePort}</code> for <code>POST /event</code> or OTLP <code>POST /v1/traces</code>.`
        : `Listen on <code>127.0.0.1:${runtimePort}</code> for dev events (<code>POST /event</code>) or OTLP/HTTP JSON (<code>POST /v1/traces</code>).`;
      break;
    }
    case 'runtime:request': {
      handleRuntimeRequest(msg.payload);
      break;
    }
    case 'mcp:status': {
      mcpRunning = msg.payload.running;
      mcpPort = msg.payload.port;
      btnMcpToggle.textContent = mcpRunning ? 'Stop' : 'Start';
      mcpStatusDesc.innerHTML = mcpRunning
        ? `MCP listening on <code>http://127.0.0.1:${mcpPort}/mcp</code>.`
        : `Expose graph, trace, blast radius, and notes to AI agents on <code>127.0.0.1:${mcpPort}/mcp</code>.`;
      break;
    }
    case 'canvas:focusFile': {
      canvas.setSelectedPath(msg.payload.relativePath);
      canvas.focusNode(msg.payload.relativePath);
      break;
    }
    case 'git:commitsResult': {
      renderCommitsModal(msg.payload.relativePath, msg.payload.commits);
      break;
    }
    case 'git:diffResult': {
      renderDiffModal(msg.payload);
      break;
    }
    case 'workspace:roots': {
      const { roots, activeRoot } = msg.payload;
      rootSelect.innerHTML = '';
      for (const r of roots) {
        const opt = document.createElement('option');
        opt.value = r.path;
        opt.textContent = r.name;
        opt.selected = r.path === activeRoot;
        rootSelect.appendChild(opt);
      }
      rootSelect.classList.toggle('hidden', roots.length <= 1);
      break;
    }
    case 'config:sync': {
      toggleHidden.checked = msg.payload.includeHidden;
      break;
    }
    case 'file:saved': {
      editors.markSaved(msg.payload.relativePath);
      break;
    }
    case 'graph:stale': {
      btnRescan.classList.add('stale');
      btnRescan.title = `Workspace changed (${msg.payload.reason}: ${msg.payload.relativePath}) — click to Rescan`;
      break;
    }
    case 'editor:active': {
      if (canvas.getNodeData(msg.payload.relativePath)) {
        canvas.setSelectedPath(msg.payload.relativePath);
      }
      break;
    }
    case 'lsp:linksResult': {
      const { sourcePath, sourceLine, symbolName, links } = msg.payload;
      canvas.setLspLinks(sourcePath, sourceLine, links);
      if (links.length === 0) {
        showToast(`No cross-file LSP references found for ${symbolName}`, 'info', 2600);
      } else {
        const targets = Array.from(new Set([sourcePath, ...links.map((l) => l.targetPath)]));
        canvas.fitPaths(targets);
        showToast(`${links.length} LSP links for ${symbolName}`, 'info', 2600);
      }
      break;
    }
    case 'canvas:restoreCamera': {
      if (isTransitioningToEditor) {
        clearTransitionState();
        requestAnimationFrame(() => {
          canvas.restoreCamera();
        });
      }
      break;
    }
    case 'engine:error': {
      loadingOverlay.classList.add('hidden');
      btnRescan.classList.remove('spinning');
      btnRescan.classList.remove('stale');
      btnRescan.textContent = 'Rescan';
      btnRescan.title = 'Rescan workspace';
      showToast(msg.payload.message, 'error');
      break;
    }
  }
});

livePill.addEventListener('click', () => {
  if (!livePillTargetPath) {
    return;
  }
  openNodeInNativeEditor(livePillTargetPath);
});

livePillDismiss.addEventListener('click', (e) => {
  e.stopPropagation();
  livePillWrap.classList.add('hidden');
});

editorPortalRoot.addEventListener('click', (e) => {
  if (e.target === editorPortalRoot && editors.isOpen()) {
    editors.close();
  }
});

interface PaletteItem {
  label: string;
  meta: string;
  run: () => void;
}

let paletteItems: PaletteItem[] = [];
let paletteIndex = 0;

function buildPaletteItems(query: string): PaletteItem[] {
  const q = query.trim().toLowerCase();
  const base: PaletteItem[] = [
    { label: 'Fit all files in view', meta: '0', run: () => canvas.fitToView() },
    { label: 'Rescan workspace', meta: 'Action', run: () => triggerRescan() },
    { label: 'Layout: Flow layers', meta: 'Layout', run: () => switchLayout('flow') },
    { label: 'Layout: Groups by folder', meta: 'Layout', run: () => switchLayout('groups') },
    { label: 'Layout: Auto islands', meta: 'Layout', run: () => switchLayout('auto') },
    { label: 'Layout: Tree map (by size)', meta: 'Layout', run: () => switchLayout('treemap') },
    { label: 'View working tree diff', meta: 'Git', run: () => vscode.postMessage({ type: 'git:diff' }) },
    { label: 'View branch diff vs main', meta: 'Git', run: () => vscode.postMessage({ type: 'git:diff', ref: 'branch' }) },
    { label: 'Browse recent commits', meta: 'Git', run: () => vscode.postMessage({ type: 'git:commits' }) },
    { label: 'Toggle dependency edges', meta: 'Overlay', run: () => toggleCheckbox(toggleEdges) },
    { label: 'Toggle churn heatmap', meta: 'Overlay', run: () => toggleCheckbox(toggleHeatmap) },
    { label: 'Toggle fold all cards', meta: 'Overlay', run: () => toggleCheckbox(toggleFold) },
    { label: 'Toggle scroll card on wheel', meta: 'Overlay', run: () => toggleCheckbox(toggleCardScroll) },
    { label: 'Toggle symbol outlines (lenses)', meta: 'Overlay', run: () => toggleCheckbox(toggleLenses) },
    { label: 'Open settings', meta: 'Prefs', run: () => openSettingsModal() },
    { label: 'Toggle configs & tests', meta: 'Filter', run: () => toggleCheckbox(toggleHidden) },
    { label: 'Filter: Modified files', meta: 'Filter', run: () => setFilterState('changed') },
    { label: 'Filter: Errors', meta: 'Filter', run: () => setFilterState('errors') },
    { label: 'Filter: Cycles', meta: 'Filter', run: () => setFilterState('cycles') },
    { label: 'Filter: Backwards edges', meta: 'Filter', run: () => setFilterState('backwards') },
    { label: 'Reset filters', meta: 'Filter', run: () => setFilterState('none', null) },
    {
      label: runtimeRunning ? 'Stop live runtime listener' : 'Start live runtime listener',
      meta: 'Runtime',
      run: () => vscode.postMessage({ type: 'runtime:toggle', enabled: !runtimeRunning }),
    },
    {
      label: mcpRunning ? 'Stop MCP server' : 'Start MCP server',
      meta: 'AI / MCP',
      run: () => vscode.postMessage({ type: 'mcp:toggle', enabled: !mcpRunning }),
    },
  ];
  for (const f of savedFlows) {
    base.push({
      label: `Run flow: ${f.name}`,
      meta: f.mode === 'blast' ? 'Blast' : 'Trace',
      run: () =>
        vscode.postMessage({
          type: f.mode === 'blast' ? 'blast:request' : 'trace:request',
          fromPath: f.fromPath,
          includeHidden: toggleHidden.checked,
        }),
    });
  }
  for (const n of currentNodes) {
    base.push({
      label: n.file.relativePath,
      meta: n.file.category,
      run: () => {
        canvas.setSelectedPath(n.file.relativePath);
        canvas.focusNode(n.file.relativePath);
      },
    });
  }
  if (!q) {
    return base.slice(0, 40);
  }
  return base.filter((item) => item.label.toLowerCase().includes(q) || item.meta.toLowerCase().includes(q)).slice(0, 40);
}

function toggleCheckbox(el: HTMLInputElement): void {
  el.checked = !el.checked;
  el.dispatchEvent(new Event('change'));
}

function switchLayout(mode: LayoutMode): void {
  layoutButtons.forEach((b) => b.classList.toggle('active', b.dataset.layout === mode));
  canvas.setLayoutMode(mode);
}

function renderPaletteList(): void {
  paletteList.innerHTML = '';
  if (paletteItems.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'palette-meta';
    empty.style.padding = '12px';
    empty.textContent = 'No matching commands or files';
    paletteList.appendChild(empty);
    return;
  }
  paletteItems.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = idx === paletteIndex ? 'palette-item active' : 'palette-item';
    btn.setAttribute('role', 'option');
    const lbl = document.createElement('span');
    lbl.textContent = item.label;
    const meta = document.createElement('span');
    meta.className = 'palette-meta';
    meta.textContent = item.meta;
    btn.append(lbl, meta);
    btn.addEventListener('click', () => {
      closePalette();
      item.run();
    });
    paletteList.appendChild(btn);
  });
}

function openPalette(): void {
  closeAllPopovers();
  closeNodeMenu(true);
  paletteInput.value = '';
  paletteIndex = 0;
  paletteItems = buildPaletteItems('');
  renderPaletteList();
  paletteBackdrop.classList.remove('hidden');
  window.setTimeout(() => paletteInput.focus(), 10);
}

function closePalette(): void {
  paletteBackdrop.classList.add('hidden');
}

btnPalette.addEventListener('click', openPalette);
paletteBackdrop.addEventListener('click', (e) => {
  if (e.target === paletteBackdrop) {
    closePalette();
  }
});
paletteInput.addEventListener('input', () => {
  paletteIndex = 0;
  paletteItems = buildPaletteItems(paletteInput.value);
  renderPaletteList();
});
paletteInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (paletteItems.length > 0) {
      paletteIndex = (paletteIndex + 1) % paletteItems.length;
      renderPaletteList();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (paletteItems.length > 0) {
      paletteIndex = (paletteIndex - 1 + paletteItems.length) % paletteItems.length;
      renderPaletteList();
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const chosen = paletteItems[paletteIndex];
    if (chosen) {
      closePalette();
      chosen.run();
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePalette();
  }
});

// Unified layered keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  const isTyping =
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.isContentEditable;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (paletteBackdrop.classList.contains('hidden')) {
      openPalette();
    } else {
      closePalette();
    }
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && !editors.isOpen()) {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
    return;
  }

  if (e.key === 'Escape') {
    if (!paletteBackdrop.classList.contains('hidden')) {
      closePalette();
    } else if (!settingsBackdrop.classList.contains('hidden')) {
      settingsBackdrop.classList.add('hidden');
    } else if (!promptBackdrop.classList.contains('hidden')) {
      closeInlinePrompt(null);
    } else if (menuOpen) {
      closeNodeMenu(true);
    } else if (popoverPairs.some(({ panel }) => !panel.classList.contains('hidden'))) {
      closeAllPopovers();
    } else if (!diffModal.classList.contains('hidden')) {
      diffModal.classList.add('hidden');
    } else if (!explodeModal.classList.contains('hidden')) {
      explodeModal.classList.add('hidden');
    } else if (editors.isOpen()) {
      editors.close();
    } else if (canvas.hasLspLinks()) {
      canvas.clearLspLinks();
    } else if (!traceBar.classList.contains('hidden')) {
      traceBar.classList.add('hidden');
      canvas.clearTrace();
    } else if (searchInput.value) {
      searchInput.value = '';
      canvas.setSearchQuery('');
      updateSearchUI();
    } else if (selectedInspectPath) {
      canvas.setSelectedPath(null);
    }
    return;
  }

  if (isTyping || editors.isOpen()) {
    return;
  }

  if (e.key === ' ' && selectedInspectPath) {
    e.preventDefault();
    openQuickPeek(selectedInspectPath);
    return;
  }

  // Keyboard panning with Arrow keys (Shift for faster movement)
  if (
    e.key === 'ArrowUp' ||
    e.key === 'ArrowDown' ||
    e.key === 'ArrowLeft' ||
    e.key === 'ArrowRight'
  ) {
    e.preventDefault();
    const step = e.shiftKey ? 240 : 96;
    const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
    const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
    canvas.panBy(dx, dy);
    return;
  }

  // Keyboard node cycling when no modal/popover/menu is open
  const modalOrPopoverOpen =
    !promptBackdrop.classList.contains('hidden') ||
    !explodeModal.classList.contains('hidden') ||
    menuOpen ||
    popoverPairs.some(({ panel }) => !panel.classList.contains('hidden'));

  if (e.key === 'Tab' && !modalOrPopoverOpen) {
    e.preventDefault();
    canvas.selectNextNode(e.shiftKey ? -1 : 1);
    return;
  }

  if (e.key === 'Enter' && selectedInspectPath && !modalOrPopoverOpen) {
    e.preventDefault();
    openNodeInNativeEditor(selectedInspectPath);
    return;
  }

  if (selectedInspectPath && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 't') {
      vscode.postMessage({
        type: 'trace:request',
        fromPath: selectedInspectPath,
        includeHidden: toggleHidden.checked,
      });
      return;
    }
    if (k === 'b') {
      vscode.postMessage({
        type: 'blast:request',
        fromPath: selectedInspectPath,
        includeHidden: toggleHidden.checked,
      });
      return;
    }
    if (k === 'e') {
      vscode.postMessage({ type: 'symbol:explode', filePath: selectedInspectPath });
      return;
    }
    if (k === 'f') {
      canvas.toggleFoldNode(selectedInspectPath);
      return;
    }
    if (k === 'n') {
      canvas.toggleFocusNeighbors(selectedInspectPath);
      return;
    }
  }

  if (e.key === '/') {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  } else if (e.key === '0') {
    canvas.fitToView();
  } else if (e.key === '=' || e.key === '+') {
    canvas.zoomBy(1.18);
  } else if (e.key === '-') {
    canvas.zoomBy(0.85);
  }
});

toggleHeatmap.addEventListener('change', () => {
  canvas.setHeatmapMode(toggleHeatmap.checked);
  heatmapLegend.classList.toggle('hidden', !toggleHeatmap.checked);
});

toggleFold.addEventListener('change', () => {
  canvas.setGlobalFold(toggleFold.checked);
});

toggleEdges.addEventListener('change', () => {
  canvas.setShowEdges(toggleEdges.checked);
});

toggleCardScroll.addEventListener('change', () => {
  canvas.setScrollCardWithoutShift(toggleCardScroll.checked);
  settingCardScroll.checked = toggleCardScroll.checked;
});

toggleLenses.addEventListener('change', () => {
  canvas.setShowLenses(toggleLenses.checked);
  settingLenses.checked = toggleLenses.checked;
});

function openSettingsModal(): void {
  closeAllPopovers();
  settingLenses.checked = toggleLenses.checked;
  settingCardScroll.checked = toggleCardScroll.checked;
  settingsBackdrop.classList.remove('hidden');
}

btnOpenSettings.addEventListener('click', openSettingsModal);
settingsClose.addEventListener('click', () => settingsBackdrop.classList.add('hidden'));
settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === settingsBackdrop) {
    settingsBackdrop.classList.add('hidden');
  }
});

settingMaxZoom.addEventListener('input', () => {
  const val = Number(settingMaxZoom.value);
  maxZoomVal.textContent = `${val.toFixed(1)}x`;
  canvas.setMaxZoom(val);
});

settingLenses.addEventListener('change', () => {
  toggleLenses.checked = settingLenses.checked;
  canvas.setShowLenses(settingLenses.checked);
});

settingCardScroll.addEventListener('change', () => {
  toggleCardScroll.checked = settingCardScroll.checked;
  canvas.setScrollCardWithoutShift(settingCardScroll.checked);
});

rootSelect.addEventListener('change', () => {
  vscode.postMessage({ type: 'workspace:selectRoot', rootPath: rootSelect.value });
});

// Interactive Guide: clicking a guide item opens/highlights the real control
document.querySelectorAll<HTMLButtonElement>('[data-guide-target]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.guideTarget;
    closeAllPopovers();
    if (!id) {
      return;
    }
    const target = document.getElementById(id);
    if (!target) {
      return;
    }
    target.focus();
    target.classList.add('guide-highlight');
    window.setTimeout(() => target.classList.remove('guide-highlight'), 1800);
  });
});

function triggerRescan(): void {
  btnRescan.classList.add('spinning');
  btnRescan.textContent = 'Scanning…';
  loadingText.textContent = 'Scanning repository…';
  vscode.postMessage({ type: 'repo:rescan', includeHidden: toggleHidden.checked });
}

toggleHidden.addEventListener('change', triggerRescan);
btnRescan.addEventListener('click', triggerRescan);

function handleRuntimeRequest(ev: RuntimeRequestEvent): void {
  const matchedRoutes = currentRoutes.filter(
    (r) =>
      r.normalizedPath === ev.normalizedPath &&
      (r.method === 'ANY' || r.method === ev.method)
  );
  const pathSet = new Set<string>();
  for (const r of matchedRoutes) {
    pathSet.add(r.filePath);
    for (const e of currentEdges) {
      if (e.kind === 'routeCall' && e.target === r.filePath) {
        pathSet.add(e.source);
      }
    }
  }

  livePill.textContent = `${ev.method} ${ev.path} · ${ev.status} · ${ev.durationMs}ms`;
  livePillWrap.classList.remove('hidden');

  if (pathSet.size > 0) {
    const firstMatchedRoute = matchedRoutes[0]?.filePath ?? null;
    if (firstMatchedRoute) {
      livePillTargetPath = firstMatchedRoute;
    }
    canvas.setTracedPaths(Array.from(pathSet), ev.status >= 400 ? 'blast' : 'forward');
    for (const p of pathSet) {
      canvas.markRuntimeHit(p, ev.status, ev.durationMs);
    }
  }
}

btnLiveTrace.addEventListener('click', () => {
  vscode.postMessage({ type: 'runtime:toggle', enabled: !runtimeRunning });
});

btnCopyCurl.addEventListener('click', () => {
  const cmd = `curl -X POST http://127.0.0.1:${runtimePort}/event -H "Content-Type: application/json" -d '{"method":"GET","path":"/api/health","status":200,"durationMs":14}'`;
  navigator.clipboard?.writeText(cmd).then(
    () => showToast('Copied curl command', 'info', 2200),
    () => showToast(cmd, 'info', 6000)
  );
});

btnMcpToggle.addEventListener('click', () => {
  vscode.postMessage({ type: 'mcp:toggle', enabled: !mcpRunning });
});

btnCopyMcp.addEventListener('click', () => {
  const cfg = JSON.stringify(
    {
      mcpServers: {
        blackbox: { url: `http://127.0.0.1:${mcpPort}/mcp` },
      },
    },
    null,
    2
  );
  copyTextWithToast(cfg, 'MCP config');
});

btnZoomOut.addEventListener('click', () => canvas.zoomBy(0.84));
btnZoomIn.addEventListener('click', () => canvas.zoomBy(1.19));
zoomLabel.addEventListener('click', () => canvas.resetZoom());
btnFit.addEventListener('click', () => canvas.fitToView());

btnMinimapToggle.addEventListener('click', () => {
  const collapsed = minimapWrap.classList.toggle('collapsed');
  btnMinimapToggle.textContent = collapsed ? 'Map' : '×';
  btnMinimapToggle.title = collapsed ? 'Show minimap' : 'Collapse minimap';
});

const layoutButtons = document.querySelectorAll<HTMLButtonElement>('.layout-switch button');
layoutButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.layout as LayoutMode;
    layoutButtons.forEach((b) => b.classList.toggle('active', b === btn));
    canvas.setLayoutMode(mode);
  });
});

canvas.init().then(() => {
  vscode.postMessage({ type: 'webview:ready' });
});
