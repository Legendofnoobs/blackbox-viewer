import './styles.css';
import { BlackboxCanvas, type EdgeMode, type NavMode, type QuickFilter, type ZoomTier } from './canvas';
import type { EditorPortal } from './editorPortal';
import type { ScreenRect } from './canvas';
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
  getState: () => Record<string, unknown> | undefined;
  setState: (state: Record<string, unknown>) => void;
};

const vscode = acquireVsCodeApi();
const persistedState = vscode.getState() ?? {};
function saveUiState(patch: Record<string, unknown>): void {
  Object.assign(persistedState, patch);
  vscode.setState(persistedState);
}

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
const hudTop = document.getElementById('hud-top')!;
const dockBottomLeft = document.getElementById('dock-bottom-left')!;
const edgeModeSwitch = document.getElementById('edge-mode-switch')!;
const btnSettingsDock = document.getElementById('btn-settings-dock')!;
const spatialBreadcrumb = document.getElementById('spatial-breadcrumb')!;
const settingNavMode = document.getElementById('setting-nav-mode') as HTMLSelectElement;
const settingTheme = document.getElementById('setting-theme') as HTMLSelectElement;
const settingFollowAi = document.getElementById('setting-follow-ai') as HTMLInputElement;
const settingFollowEditor = document.getElementById('setting-follow-editor') as HTMLInputElement;
const settingsBackdrop = document.getElementById('settings-backdrop')!;
const settingsClose = document.getElementById('settings-close')!;
const btnOpenSettings = document.getElementById('btn-open-settings')!;
const settingMaxZoom = document.getElementById('setting-max-zoom') as HTMLInputElement;
const maxZoomVal = document.getElementById('max-zoom-val')!;
const settingLenses = document.getElementById('setting-lenses') as HTMLInputElement;
const settingLineLimit = document.getElementById('setting-line-limit') as HTMLSelectElement;
const settingLineLimitCustomRow = document.getElementById('setting-line-limit-custom-row')!;
const settingLineLimitCustom = document.getElementById('setting-line-limit-custom') as HTMLInputElement;
const settingLineLimitHint = document.getElementById('setting-line-limit-hint')!;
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
const helpBackdrop = document.getElementById('help-backdrop')!;
const helpClose = document.getElementById('help-close')!;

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
let mcpToken = '';
let currentNodes: GraphNode[] = [];
let currentRoutes: HttpEndpoint[] = [];
let currentEdges: GraphEdge[] = [];
let lastHealthScore: number | null = null;
let activeFilter: QuickFilter = 'none';
let activeLanguage: string | null = null;
let searchMatches: string[] = [];
let searchMatchIndex = 0;

let activePromptResolve: ((value: string | null) => void) | null = null;
let toastTimer: number | null = null;
let transitionTimer: number | null = null;
let isInitialGraphLoad = true;
let isPendingRescan = false;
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

  // Summary & Health/Metadata badges
  if (node.summary) {
    const sumEl = document.createElement('div');
    sumEl.className = 'insp-summary';
    sumEl.textContent = node.summary;
    inspBody.appendChild(sumEl);
  }

  const metaSec = document.createElement('div');
  metaSec.className = 'insp-section';
  const metaGrid = document.createElement('div');
  metaGrid.className = 'insp-meta-grid';
  const sizeLabel =
    node.file.sizeBytes >= 1024
      ? `${(node.file.sizeBytes / 1024).toFixed(1)} KB`
      : `${node.file.sizeBytes} B`;
  const badges: { text: string; cls?: string }[] = [
    { text: node.file.language },
    { text: node.file.category },
    { text: `${node.file.lineCount}L` },
    { text: sizeLabel },
    { text: `${node.symbols.length} symbols` },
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
  if ((node.backwardsCount ?? 0) > 0) {
    badges.push({ text: `${node.backwardsCount} reverse`, cls: 'insp-badge-backwards' });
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
  let lastSavedNoteVal = noteArea.value;
  const noteSave = document.createElement('button');
  noteSave.type = 'button';
  noteSave.className = 'insp-note-save';
  noteSave.textContent = 'Save Note';
  const commitNote = (showMsg: boolean) => {
    if (noteArea.value === lastSavedNoteVal && !showMsg) {
      return;
    }
    lastSavedNoteVal = noteArea.value;
    vscode.postMessage({ type: 'note:set', relativePath, note: noteArea.value });
    if (showMsg) {
      showToast('Note saved', 'info', 1600);
    }
  };
  noteSave.addEventListener('click', () => commitNote(true));
  noteArea.addEventListener('blur', () => {
    if (noteArea.value !== (notesMap[relativePath] ?? '')) {
      commitNote(false);
    }
  });
  noteArea.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      commitNote(true);
    }
  });
  noteSec.append(noteTitle, noteArea, noteSave);
  inspBody.appendChild(noteSec);

  // Helper for expandable inspector lists (no silent truncation)
  const appendExpandableList = <T>(
    parent: HTMLElement,
    items: T[],
    limit: number,
    renderItem: (item: T) => HTMLElement
  ) => {
    const initial = items.slice(0, limit);
    for (const item of initial) {
      parent.appendChild(renderItem(item));
    }
    if (items.length > limit) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'insp-more-btn';
      moreBtn.textContent = `Show all (+${items.length - limit} more)`;
      moreBtn.addEventListener('click', () => {
        moreBtn.remove();
        for (const item of items.slice(limit)) {
          parent.appendChild(renderItem(item));
        }
      });
      parent.appendChild(moreBtn);
    }
  };

  // Diagnostics section
  const diag = canvas.getDiagnosticsForFile(relativePath);
  if (diag && diag.lines.length > 0) {
    const diagSec = document.createElement('div');
    diagSec.className = 'insp-section';
    const t = document.createElement('div');
    t.className = 'insp-sec-title';
    t.textContent = `Diagnostics (${diag.errorCount} err · ${diag.warningCount} warn)`;
    diagSec.appendChild(t);
    appendExpandableList(diagSec, diag.lines, 12, (dl) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `insp-row-btn ${dl.severity === 'error' ? 'insp-diag-err' : 'insp-diag-warn'}`;
      btn.textContent = `L${dl.line}: ${dl.message}`;
      btn.addEventListener('click', () => openNodeInNativeEditor(relativePath, dl.line));
      return btn;
    });
    inspBody.appendChild(diagSec);
  }

  // Routes section (with framework & handlerName surfaced)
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
      const meta = [r.framework, r.handlerName].filter(Boolean).join(' · ');
      btn.textContent = `${r.method} ${r.rawPath} (L${r.line})`;
      if (meta) {
        btn.title = `${meta} — click to open`;
        const sub = document.createElement('span');
        sub.className = 'insp-row-meta';
        sub.textContent = meta;
        btn.appendChild(sub);
      }
      btn.addEventListener('click', () => openNodeInNativeEditor(relativePath, r.line));
      rSec.appendChild(btn);
    }
    inspBody.appendChild(rSec);
  }

  // Symbols section (expandable + explicit Refs affordance)
  if (node.symbols.length > 0) {
    const sSec = document.createElement('div');
    sSec.className = 'insp-section';
    const t = document.createElement('div');
    t.className = 'insp-sec-title';
    t.textContent = `Symbols (${node.symbols.length})`;
    sSec.appendChild(t);
    appendExpandableList(sSec, node.symbols, 20, (sym) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn insp-export-row';
      const lbl = document.createElement('span');
      lbl.className = 'insp-export-name';
      lbl.textContent = `${sym.exported ? 'export ' : ''}${sym.kind} ${sym.name} (L${sym.startLine})`;
      const action = document.createElement('span');
      action.className = 'insp-export-action';
      action.textContent = 'Refs';
      btn.append(lbl, action);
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
      return btn;
    });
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
    appendExpandableList(dSec, conn.incoming, 10, (e) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn';
      btn.textContent = `← ${e.source}`;
      btn.addEventListener('click', () => {
        canvas.focusNode(e.source);
        canvas.setSelectedPath(e.source);
      });
      return btn;
    });
    appendExpandableList(dSec, conn.outgoing, 10, (e) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'insp-row-btn';
      btn.textContent = `→ ${e.target}`;
      btn.addEventListener('click', () => {
        canvas.focusNode(e.target);
        canvas.setSelectedPath(e.target);
      });
      return btn;
    });
    inspBody.appendChild(dSec);
  }

  // External packages (imports that did not resolve to any internal workspace file)
  const resolvedLabels = new Set(conn.outgoing.map((e) => e.label));
  const externalImports = Array.from(
    new Set(
      node.imports.filter(
        (imp) =>
          imp &&
          !resolvedLabels.has(imp) &&
          !imp.startsWith('./') &&
          !imp.startsWith('../') &&
          !imp.startsWith('mod::') &&
          !imp.startsWith('crate::') &&
          !imp.startsWith('super::') &&
          !imp.startsWith('self::') &&
          !imp.startsWith('.')
      )
    )
  ).sort();
  if (externalImports.length > 0) {
    const extDet = document.createElement('details');
    extDet.className = 'insp-section insp-details';
    const sum = document.createElement('summary');
    sum.className = 'insp-sec-title';
    sum.textContent = `External imports (${externalImports.length})`;
    extDet.appendChild(sum);
    const chipWrap = document.createElement('div');
    chipWrap.className = 'insp-meta-grid';
    for (const pkg of externalImports) {
      const span = document.createElement('span');
      span.className = 'insp-badge';
      span.textContent = pkg;
      chipWrap.appendChild(span);
    }
    extDet.appendChild(chipWrap);
    inspBody.appendChild(extDet);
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
  toast.querySelectorAll('.toast-action').forEach((el) => el.remove());
  toast.classList.toggle('toast-info', kind === 'info');
  toastText.textContent = message;
  toast.classList.remove('hidden');
  if (kind === 'error') {
    engineDot.className = 'engine-dot dot-error';
    engineDot.title = message;
  }
  if (autoDismissMs) {
    toastTimer = window.setTimeout(() => {
      clearToast();
    }, autoDismissMs);
  }
}

function clearToast(): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.querySelectorAll('.toast-action').forEach((el) => el.remove());
  toast.classList.add('hidden');
}

function showToastWithAction(message: string, actionLabel: string, onAction: () => void): void {
  showToast(message, 'info', 5000);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-action';
  btn.textContent = actionLabel;
  btn.addEventListener('click', () => {
    clearToast();
    onAction();
  });
  toast.insertBefore(btn, toastClose);
}

function updateServerButtonStatus(): void {
  const anyRunning = runtimeRunning || mcpRunning;
  btnLivePopover.classList.toggle('running', anyRunning);
  if (runtimeRunning && mcpRunning) {
    btnLivePopover.textContent = `Servers :${runtimePort}/${mcpPort}`;
  } else if (runtimeRunning) {
    btnLivePopover.textContent = `Live :${runtimePort}`;
  } else if (mcpRunning) {
    btnLivePopover.textContent = `MCP :${mcpPort}`;
  } else {
    btnLivePopover.textContent = 'Servers';
  }
}

function generateMermaidFromTrace(): string {
  if (lastTracePaths.length === 0) {
    return '';
  }
  const idByPath = new Map<string, string>();
  const lines = ['flowchart LR'];
  for (let i = 0; i < lastTracePaths.length; i++) {
    const p = lastTracePaths[i];
    const id = `n${i}`;
    idByPath.set(p, id);
    const label = p.split('/').pop() ?? p;
    lines.push(`  ${id}["${label.replace(/"/g, "'")}"]`);
  }
  // Emit real graph edges between traced nodes instead of fabricating a linear chain
  let edgeCount = 0;
  const seen = new Set<string>();
  for (const e of currentEdges) {
    const sId = idByPath.get(e.source);
    const tId = idByPath.get(e.target);
    if (!sId || !tId) {
      continue;
    }
    const key = `${sId}->${tId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (lastTraceMode === 'blast') {
      lines.push(`  ${tId} <-- ${sId}`);
    } else {
      lines.push(`  ${sId} --> ${tId}`);
    }
    edgeCount++;
  }
  if (edgeCount === 0 && lastTracePaths.length > 1) {
    const arrow = lastTraceMode === 'blast' ? '<--' : '-->';
    for (let i = 0; i < lastTracePaths.length - 1; i++) {
      lines.push(`  n${i} ${arrow} n${i + 1}`);
    }
  }
  return lines.join('\n');
}

function generateScopedContextMarkdown(): string {
  const paths = lastTracePaths.length > 0
    ? lastTracePaths
    : selectedInspectPath
      ? [selectedInspectPath]
      : [];
  if (paths.length === 0) {
    return '';
  }
  const pathSet = new Set(paths);
  const modeLabel = lastTracePaths.length > 0
    ? (lastTraceMode === 'blast' ? 'Blast Radius' : 'Request Flow Trace')
    : 'Selected File';
  const lines: string[] = [
    `## Blackbox Scoped Context (${modeLabel})`,
    `Health: ${lastHealthScore ?? 100}/100 · Files: ${paths.length}`,
    '',
    '### Files',
  ];
  for (const p of paths) {
    const node = currentNodes.find((n) => n.file.relativePath === p);
    const diag = canvas.getDiagnostics(p);
    const note = notesMap[p];
    const role = node?.file.category ?? 'source';
    const syms = node ? node.symbols.slice(0, 12).map((s) => s.name).join(', ') : '';
    const flags: string[] = [];
    if (node?.inCycle) flags.push('CYCLE');
    if ((node?.ruleViolationCount ?? 0) > 0) flags.push(`${node?.ruleViolationCount} RULE VIOLATION`);
    if (diag && diag.errorCount > 0) flags.push(`${diag.errorCount} ERR`);
    lines.push(`- \`${p}\` (${role}${node ? `, ${node.file.lineCount}L` : ''})${flags.length ? ` [${flags.join(', ')}]` : ''}`);
    if (syms) {
      lines.push(`  - Symbols: ${syms}`);
    }
    if (note) {
      lines.push(`  - Note: ${note}`);
    }
  }
  const scopedRoutes = currentRoutes.filter((r) => pathSet.has(r.filePath));
  if (scopedRoutes.length > 0) {
    lines.push('', '### HTTP Route Contracts');
    for (const r of scopedRoutes) {
      lines.push(`- \`${r.method} ${r.rawPath}\` -> \`${r.filePath}:${r.line}\` (${r.handlerName}, ${r.framework})`);
    }
  }
  const scopedEdges = currentEdges.filter(
    (e) => pathSet.has(e.source) && pathSet.has(e.target) && e.kind !== 'cochange'
  );
  if (scopedEdges.length > 0) {
    lines.push('', '### Dependencies');
    for (const e of scopedEdges) {
      const warn = e.isRuleViolation
        ? ` [RULE: ${e.ruleViolation ?? 'violation'}]`
        : e.isCycleEdge
          ? ' [CYCLE]'
          : e.isBackwardsEdge
            ? ' [BACKWARDS]'
            : '';
      lines.push(`- \`${e.source}\` -> \`${e.target}\` (${e.kind})${warn}`);
    }
  }
  return lines.join('\n');
}

function generateStructurizrDslFromTrace(): string {
  const paths = lastTracePaths.length > 0
    ? lastTracePaths
    : currentNodes.slice(0, 30).map((n) => n.file.relativePath);
  if (paths.length === 0) {
    return '';
  }
  const idByPath = new Map<string, string>();
  const lines = [
    'workspace "Blackbox Export" {',
    '  model {',
    '    app = softwareSystem "Application" {',
    '      service = container "Service" {',
  ];
  paths.forEach((p, idx) => {
    const id = `c${idx}`;
    idByPath.set(p, id);
    const name = (p.split('/').pop() ?? p).replace(/"/g, "'");
    const node = currentNodes.find((n) => n.file.relativePath === p);
    const role = node?.file.category ?? 'component';
    lines.push(`        ${id} = component "${name}" "${p}" "${role}"`);
  });
  for (const e of currentEdges) {
    if (e.kind === 'cochange') continue;
    const s = idByPath.get(e.source);
    const t = idByPath.get(e.target);
    if (s && t) {
      lines.push(`        ${s} -> ${t} "${e.kind}"`);
    }
  }
  lines.push(
    '      }',
    '    }',
    '  }',
    '  views {',
    '    component service "Flow" {',
    '      include *',
    '      autoLayout lr',
    '    }',
    '  }',
    '}'
  );
  return lines.join('\n');
}

function generateSvgFromTrace(): string {
  const paths = lastTracePaths.length > 0
    ? lastTracePaths
    : currentNodes.slice(0, 16).map((n) => n.file.relativePath);
  if (paths.length === 0) {
    return '';
  }
  const boxW = 190;
  const boxH = 44;
  const gapX = 56;
  const pad = 24;
  const width = pad * 2 + paths.length * boxW + Math.max(0, paths.length - 1) * gapX;
  const height = pad * 2 + boxH;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const nodesSvg: string[] = [];
  const edgesSvg: string[] = [];
  paths.forEach((p, i) => {
    const x = pad + i * (boxW + gapX);
    const y = pad;
    const label = esc(p.split('/').pop() ?? p);
    nodesSvg.push(
      `<rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="8" fill="#17171b" stroke="#38bdf8" stroke-width="1.5"/>` +
      `<text x="${x + boxW / 2}" y="${y + boxH / 2 + 4}" text-anchor="middle" fill="#f4f4f5" font-family="ui-monospace,monospace" font-size="12">${label}</text>`
    );
    if (i < paths.length - 1) {
      const x1 = x + boxW;
      const x2 = x + boxW + gapX;
      const cy = y + boxH / 2;
      edgesSvg.push(`<line x1="${x1}" y1="${cy}" x2="${x2 - 4}" y2="${cy}" stroke="#94a3b8" stroke-width="1.5" marker-end="url(#arrow)"/>`);
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#94a3b8"/></marker></defs>` +
    `<rect width="100%" height="100%" fill="#0a0a0c"/>${edgesSvg.join('')}${nodesSvg.join('')}</svg>`;
}

function generatePrMarkdownSummary(): string {
  const counts = canvas.getHealthCounts();
  const ruleCount = currentNodes.reduce((acc, n) => acc + (n.ruleViolationCount ?? 0), 0);
  const cochangeCount = currentEdges.filter((e) => e.kind === 'cochange').length;
  const lines = [
    '### Architecture Summary (Blackbox Viewer)',
    `- **Health Score:** ${lastHealthScore ?? 100}/100`,
    `- **Files / Edges:** ${currentNodes.length} files, ${currentEdges.length} edges`,
    `- **Issues:** ${counts.cycles} cycles · ${counts.backwards} backwards · ${ruleCount} rule violations · ${counts.errors} errors`,
    `- **Temporal Co-Change Pairs (30d):** ${cochangeCount}`,
  ];
  const mermaid = generateMermaidFromTrace();
  if (mermaid) {
    lines.push('', '```mermaid', mermaid, '```');
  }
  return lines.join('\n');
}

function openControlFlowOverlay(filePath: string, previewLines: string[]): void {
  const modal = document.getElementById('explode-modal');
  if (!modal) {
    return;
  }
  interface CfgStep {
    kind: 'entry' | 'branch' | 'loop' | 'return' | 'exit';
    label: string;
    line: number;
  }
  const steps: CfgStep[] = [{ kind: 'entry', label: `Entry: ${filePath.split('/').pop() ?? filePath}`, line: 1 }];
  previewLines.forEach((raw, idx) => {
    if (steps.length >= 28) {
      return;
    }
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) {
      return;
    }
    const lineNo = idx + 1;
    if (/^(?:if|else\s+if|elif|switch|match)\b/.test(line)) {
      steps.push({ kind: 'branch', label: line.slice(0, 44), line: lineNo });
    } else if (/^(?:for|while|loop)\b/.test(line)) {
      steps.push({ kind: 'loop', label: line.slice(0, 44), line: lineNo });
    } else if (/^(?:return|throw|raise|break)\b/.test(line)) {
      steps.push({ kind: 'return', label: line.slice(0, 44), line: lineNo });
    }
  });
  steps.push({ kind: 'exit', label: 'Exit', line: previewLines.length || 1 });

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const boxW = 420;
  const boxH = 34;
  const gap = 18;
  const svgH = 24 + steps.length * (boxH + gap);
  const colorFor = (k: CfgStep['kind']) =>
    k === 'branch' ? '#e5a93b' : k === 'loop' ? '#38bdf8' : k === 'return' ? '#f43f5e' : '#4cc38a';

  const bodySvg = steps
    .map((s, i) => {
      const y = 12 + i * (boxH + gap);
      const col = colorFor(s.kind);
      const arrow =
        i < steps.length - 1
          ? `<line x1="${boxW / 2 + 12}" y1="${y + boxH}" x2="${boxW / 2 + 12}" y2="${y + boxH + gap - 2}" stroke="#6b6b76" stroke-width="1.5"/>`
          : '';
      return (
        `<rect x="12" y="${y}" width="${boxW}" height="${boxH}" rx="7" fill="#17171b" stroke="${col}" stroke-width="1.4"/>` +
        `<text x="24" y="${y + 21}" fill="#f4f4f5" font-family="ui-monospace,monospace" font-size="11.5">[L${s.line}] ${esc(s.label)}</text>` +
        arrow
      );
    })
    .join('');

  modal.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'popover-row-between';
  header.style.marginBottom = '10px';
  const title = document.createElement('strong');
  title.textContent = `Control Flow · ${filePath.split('/').pop() ?? filePath}`;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'insp-close';
  close.textContent = '×';
  close.addEventListener('click', () => modal.classList.add('hidden'));
  header.append(title, close);

  const wrap = document.createElement('div');
  wrap.style.overflow = 'auto';
  wrap.style.maxHeight = '68vh';
  wrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${boxW + 24}" height="${svgH}" viewBox="0 0 ${boxW + 24} ${svgH}">${bodySvg}</svg>`;

  modal.append(header, wrap);
  modal.classList.remove('hidden');
}

function startGuidedTour(paths: string[]): void {
  if (paths.length === 0) {
    showToast('Run a Trace or Blast Radius first to start a tour.', 'info', 2200);
    return;
  }
  let idx = 0;
  const renderStep = () => {
    const p = paths[idx];
    const node = currentNodes.find((n) => n.file.relativePath === p);
    const note = notesMap[p];
    const name = p.split('/').pop() ?? p;
    const notePart = note ? ` — "${note}"` : ' (no note saved)';
    traceBar.innerHTML = '';
    const badge = document.createElement('span');
    badge.className = 'trace-summary';
    badge.textContent = `Tour ${idx + 1}/${paths.length}`;
    const info = document.createElement('span');
    info.className = 'trace-step';
    info.textContent = `${name} [${node?.file.category ?? 'source'}]${notePart}`;
    info.title = p;
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'trace-close';
    prev.textContent = '‹';
    prev.title = 'Previous tour step';
    prev.addEventListener('click', () => {
      idx = (idx - 1 + paths.length) % paths.length;
      renderStep();
    });
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'trace-close';
    next.textContent = '›';
    next.title = 'Next tour step';
    next.addEventListener('click', () => {
      idx = (idx + 1) % paths.length;
      renderStep();
    });
    const exit = document.createElement('button');
    exit.type = 'button';
    exit.className = 'trace-close';
    exit.textContent = '×';
    exit.title = 'Exit tour';
    exit.addEventListener('click', () => {
      traceBar.classList.add('hidden');
      canvas.clearTrace();
    });
    traceBar.append(badge, info, prev, next, exit);
    traceBar.classList.remove('hidden');
    canvas.setSelectedPath(p);
    canvas.focusNode(p);
  };
  renderStep();
}

toastClose.addEventListener('click', clearToast);

const popoverPairs: { btn: HTMLElement; panel: HTMLElement }[] = [
  { btn: btnViewPopover, panel: viewPopover },
  { btn: btnLivePopover, panel: livePopover },
];

function closeAllPopovers(): void {
  for (const { btn, panel } of popoverPairs) {
    panel.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
  }
  hudTop.classList.remove('popover-open');
  dockBottomLeft.classList.remove('popover-open');
}

function togglePopover(btn: HTMLElement, panel: HTMLElement): void {
  const willOpen = panel.classList.contains('hidden');
  closeAllPopovers();
  if (willOpen) {
    panel.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
    if (hudTop.contains(btn)) {
      hudTop.classList.add('popover-open');
    } else if (dockBottomLeft.contains(btn)) {
      dockBottomLeft.classList.add('popover-open');
    }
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

let editorInstance: EditorPortal | null = null;
let editorLoadPromise: Promise<EditorPortal> | null = null;
let pendingEditorOrigin: ScreenRect | null = null;
let pendingEditorTheme: 'dark' | 'light' = 'dark';

function ensureEditorPortal(): Promise<EditorPortal> {
  if (editorInstance) {
    return Promise.resolve(editorInstance);
  }
  if (!editorLoadPromise) {
    editorLoadPromise = import('./editorPortal').then(({ EditorPortal: PortalClass }) => {
      const inst = new PortalClass(editorPortalRoot, {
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
          inst.close();
          vscode.postMessage({
            type: 'trace:request',
            fromPath: relativePath,
            includeHidden: toggleHidden.checked,
          });
        },
        onClose: () => {
          // Only close Quick Peek — keep the selected node and current camera zoom intact.
          // Pressing Escape again on the canvas will deselect the node and restore the previous zoom.
        },
      });
      inst.setTheme(pendingEditorTheme);
      editorInstance = inst;
      return inst;
    });
  }
  return editorLoadPromise;
}

const editors = {
  setTheme(mode: 'dark' | 'light'): void {
    pendingEditorTheme = mode;
    editorInstance?.setTheme(mode);
  },
  setNextOriginRect(rect: ScreenRect): void {
    pendingEditorOrigin = rect;
    editorInstance?.setNextOriginRect(rect);
  },
  isOpen(): boolean {
    return editorInstance?.isOpen() ?? false;
  },
  openExpanded(payload: Parameters<EditorPortal['openExpanded']>[0]): void {
    const origin = pendingEditorOrigin;
    pendingEditorOrigin = null;
    void ensureEditorPortal().then((inst) => {
      if (origin) {
        inst.setNextOriginRect(origin);
      }
      inst.openExpanded(payload);
    });
  },
  applyLiveEdit(payload: Parameters<EditorPortal['applyLiveEdit']>[0]): void {
    editorInstance?.applyLiveEdit(payload);
  },
  markSaved(relativePath: string): void {
    editorInstance?.markSaved(relativePath);
  },
  close(): void {
    editorInstance?.close();
  },
};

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
    const hudH = Math.round(hudTop.getBoundingClientRect().height + 12);
    const menuW = 190;
    const menuH = 290;
    const menuLeft = Math.max(12, Math.min(window.innerWidth - menuW - 12, clientX));
    const menuTop = Math.max(hudH, Math.min(window.innerHeight - menuH - 12, clientY));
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
      const hudH = Math.round(hudTop.getBoundingClientRect().height + 12);
      const btnLeft = Math.max(12, Math.min(window.innerWidth - 36, rect.left + rect.width - 30));
      const btnTop = Math.max(hudH, rect.top - 26);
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
    edgePill.classList.toggle('route-pill', pill.variant === 'route');
    edgePill.classList.toggle('warning-pill', pill.variant === 'warning');
    edgePill.classList.toggle('error-pill', pill.variant === 'error');
    edgePill.classList.remove('hidden');
  },
    onZoomChange: (zoom, tier: ZoomTier) => {
    const pct = zoom * 100;
    zoomLabel.textContent = pct < 10 ? `${Math.round(pct * 10) / 10}%` : `${Math.round(pct)}%`;
    lodBadge.textContent = tier.charAt(0) + tier.slice(1).toLowerCase();
    const crumb = tier === 'MICRO' ? canvas.getBreadcrumbForViewport() : null;
    if (crumb) {
      spatialBreadcrumb.textContent = crumb;
      spatialBreadcrumb.classList.remove('hidden');
    } else {
      spatialBreadcrumb.classList.add('hidden');
    }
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

let followAi = Boolean(persistedState.followAi);
let followEditor = Boolean(persistedState.followEditor);
let lastTracePaths: string[] = [];
let lastTraceMode: 'forward' | 'blast' = 'forward';
let lastTraceStepIdx = 0;
let lastCommitsContext: { relativePath: string | null; commits: GitCommitSummary[] } | null = null;
let showAllLanguages = false;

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

  const visible = showAllLanguages ? sorted : sorted.slice(0, 6);
  for (const [lang, count] of visible) {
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
  if (!showAllLanguages && sorted.length > 6) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'chip';
    more.textContent = `+${sorted.length - 6} more`;
    more.addEventListener('click', () => {
      showAllLanguages = true;
      renderLanguageChips(currentNodes);
    });
    languageFilterChips.appendChild(more);
  }
  languageFilterChips.classList.remove('hidden');
}

function renderHealthPills(): void {
  const counts = canvas.getHealthCounts();
  const ruleCount = currentNodes.reduce((acc, n) => acc + (n.ruleViolationCount ?? 0), 0);
  healthPills.innerHTML = '';

  if (currentNodes.length > 0) {
    const baseScore = lastHealthScore ?? 100;
    const diagPenalty = Math.min(20, counts.errors * 3);
    const liveScore = Math.max(0, Math.min(100, baseScore - diagPenalty));
    const scoreBtn = document.createElement('button');
    scoreBtn.type = 'button';
    scoreBtn.className = `health-pill ${liveScore >= 80 ? 'pill-mod' : liveScore >= 55 ? 'pill-backwards' : 'pill-error'}`;
    scoreBtn.textContent = `${liveScore}/100`;
    scoreBtn.title = `Architecture health score (${liveScore}/100, incl. live diagnostics)`;
    scoreBtn.addEventListener('click', () => {
      setFilterState(activeFilter === 'deadcode' ? 'none' : 'deadcode');
    });
    healthPills.appendChild(scoreBtn);
  }

  const defs: { count: number; label: string; cls: string; filter: QuickFilter }[] = [
    { count: counts.errors, label: counts.errors === 1 ? 'error' : 'errors', cls: 'pill-error', filter: 'errors' },
    { count: ruleCount, label: ruleCount === 1 ? 'rule' : 'rules', cls: 'pill-error', filter: 'rules' },
    { count: counts.cycles, label: counts.cycles === 1 ? 'cycle' : 'cycles', cls: 'pill-cycle', filter: 'cycles' },
    { count: counts.backwards, label: 'reverse', cls: 'pill-backwards', filter: 'backwards' },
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
      if (searchMatches.length > 1) {
        searchMatchIndex =
          (searchMatchIndex + (e.shiftKey ? -1 : 1) + searchMatches.length) %
          searchMatches.length;
      }
      canvas.focusMatchAt(searchMatchIndex);
      updateSearchUI();
    }
  }
});

searchPrev.addEventListener('click', () => stepSearch(-1));
searchNext.addEventListener('click', () => stepSearch(1));

function renderTraceBar(trace: TraceResult): void {
  traceBar.innerHTML = '';
  if (trace.steps.length <= 1) {
    lastTracePaths = [];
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
  lastTracePaths = paths;
  lastTraceMode = 'forward';
  lastTraceStepIdx = 0;
  canvas.setTracedPaths(paths, 'forward');
  canvas.fitPaths(paths);

  if (trace.matchedRoute) {
    const routeBadge = document.createElement('span');
    routeBadge.className = 'trace-summary trace-route-badge';
    routeBadge.textContent = `${trace.matchedRoute.method} ${trace.matchedRoute.rawPath}`;
    routeBadge.title = `${trace.matchedRoute.framework} · ${trace.matchedRoute.handlerName} (${trace.matchedRoute.filePath}:${trace.matchedRoute.line})`;
    traceBar.appendChild(routeBadge);
  }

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

  if (trace.truncated && trace.totalReachable) {
    const trunc = document.createElement('span');
    trunc.className = 'trace-trunc';
    trunc.textContent = `${trace.steps.length} of ${trace.totalReachable}`;
    trunc.title = 'Trace display capped; showing closest hops';
    traceBar.appendChild(trunc);
  }

  if (lastTracePaths.length > 1) {
    const prevStep = document.createElement('button');
    prevStep.type = 'button';
    prevStep.className = 'trace-close';
    prevStep.textContent = '‹';
    prevStep.title = 'Previous step ([)';
    prevStep.addEventListener('click', () => {
      lastTraceStepIdx = (lastTraceStepIdx - 1 + lastTracePaths.length) % lastTracePaths.length;
      const p = lastTracePaths[lastTraceStepIdx];
      canvas.setSelectedPath(p);
      canvas.focusNode(p);
    });
    const nextStep = document.createElement('button');
    nextStep.type = 'button';
    nextStep.className = 'trace-close';
    nextStep.textContent = '›';
    nextStep.title = 'Next step (])';
    nextStep.addEventListener('click', () => {
      lastTraceStepIdx = (lastTraceStepIdx + 1) % lastTracePaths.length;
      const p = lastTracePaths[lastTraceStepIdx];
      canvas.setSelectedPath(p);
      canvas.focusNode(p);
    });
    traceBar.append(prevStep, nextStep);
  }

  const contextBtn = document.createElement('button');
  contextBtn.type = 'button';
  contextBtn.className = 'trace-save';
  contextBtn.textContent = 'Context';
  contextBtn.title = 'Copy scoped Markdown context bundle for AI';
  contextBtn.addEventListener('click', () => {
    const md = generateScopedContextMarkdown();
    if (md) {
      copyTextWithToast(md, 'Scoped AI context');
    }
  });
  traceBar.appendChild(contextBtn);

  const tourBtn = document.createElement('button');
  tourBtn.type = 'button';
  tourBtn.className = 'trace-save';
  tourBtn.textContent = 'Tour';
  tourBtn.title = 'Start guided onboarding tour with saved notes';
  tourBtn.addEventListener('click', () => startGuidedTour([...lastTracePaths]));
  traceBar.appendChild(tourBtn);

  const mermaidBtn = document.createElement('button');
  mermaidBtn.type = 'button';
  mermaidBtn.className = 'trace-save';
  mermaidBtn.textContent = 'Mermaid';
  mermaidBtn.title = 'Copy trace as Mermaid flowchart';
  mermaidBtn.addEventListener('click', () => {
    const md = generateMermaidFromTrace();
    if (md) {
      copyTextWithToast(md, 'Mermaid diagram');
    }
  });
  traceBar.appendChild(mermaidBtn);

  const c4Btn = document.createElement('button');
  c4Btn.type = 'button';
  c4Btn.className = 'trace-save';
  c4Btn.textContent = 'C4';
  c4Btn.title = 'Copy Structurizr DSL (C4) diagram';
  c4Btn.addEventListener('click', () => {
    const dsl = generateStructurizrDslFromTrace();
    if (dsl) {
      copyTextWithToast(dsl, 'Structurizr DSL (C4)');
    }
  });
  traceBar.appendChild(c4Btn);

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
    lastTracePaths = [];
    traceBar.classList.add('hidden');
    canvas.clearTrace();
  });
  traceBar.appendChild(closeBtn);
  traceBar.classList.remove('hidden');
}

function renderBlastBar(blast: BlastRadiusResult): void {
  traceBar.innerHTML = '';
  if (blast.steps.length <= 1) {
    lastTracePaths = [];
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
  lastTracePaths = paths;
  lastTraceMode = 'blast';
  lastTraceStepIdx = 0;
  canvas.setTracedPaths(paths, 'blast');
  canvas.fitPaths(paths);

  const summary = document.createElement('span');
  summary.className = 'trace-summary';
  const shownCallers = Math.max(0, blast.steps.length - 1);
  summary.textContent = blast.truncated && blast.totalReachable
    ? `Impact: ${blast.summary.totalFiles} files (${shownCallers} shown) · ${blast.summary.routes} routes · ${blast.summary.uiComponents} UI`
    : `Impact: ${blast.summary.totalFiles} files · ${blast.summary.routes} routes · ${blast.summary.uiComponents} UI`;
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

  if (lastTracePaths.length > 1) {
    const prevStep = document.createElement('button');
    prevStep.type = 'button';
    prevStep.className = 'trace-close';
    prevStep.textContent = '‹';
    prevStep.title = 'Previous step ([)';
    prevStep.addEventListener('click', () => {
      lastTraceStepIdx = (lastTraceStepIdx - 1 + lastTracePaths.length) % lastTracePaths.length;
      const p = lastTracePaths[lastTraceStepIdx];
      canvas.setSelectedPath(p);
      canvas.focusNode(p);
    });
    const nextStep = document.createElement('button');
    nextStep.type = 'button';
    nextStep.className = 'trace-close';
    nextStep.textContent = '›';
    nextStep.title = 'Next step (])';
    nextStep.addEventListener('click', () => {
      lastTraceStepIdx = (lastTraceStepIdx + 1) % lastTracePaths.length;
      const p = lastTracePaths[lastTraceStepIdx];
      canvas.setSelectedPath(p);
      canvas.focusNode(p);
    });
    traceBar.append(prevStep, nextStep);
  }

  const contextBtn = document.createElement('button');
  contextBtn.type = 'button';
  contextBtn.className = 'trace-save';
  contextBtn.textContent = 'Context';
  contextBtn.title = 'Copy scoped Markdown context bundle for AI';
  contextBtn.addEventListener('click', () => {
    const md = generateScopedContextMarkdown();
    if (md) {
      copyTextWithToast(md, 'Scoped AI context');
    }
  });
  traceBar.appendChild(contextBtn);

  const mermaidBtn = document.createElement('button');
  mermaidBtn.type = 'button';
  mermaidBtn.className = 'trace-save';
  mermaidBtn.textContent = 'Mermaid';
  mermaidBtn.title = 'Copy blast radius as Mermaid flowchart';
  mermaidBtn.addEventListener('click', () => {
    const md = generateMermaidFromTrace();
    if (md) {
      copyTextWithToast(md, 'Mermaid diagram');
    }
  });
  traceBar.appendChild(mermaidBtn);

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
    lastTracePaths = [];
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
  title.textContent = `${res.filePath} · ${res.symbols.length} symbols · ${res.edges.length} internal calls`;

  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close ×';
  closeBtn.addEventListener('click', () => explodeModal.classList.add('hidden'));
  header.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'ex-body';

  if (res.symbols.length === 0) {
    const empty = document.createElement('div');
    empty.style.color = 'var(--text-muted)';
    empty.style.fontSize = '12.5px';
    empty.textContent = 'No exports extracted for this file.';
    body.appendChild(empty);
  } else {
    for (const sym of res.symbols) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'ex-sym-card';
      card.style.textAlign = 'left';
      const callsOut = res.edges
        .filter((e) =>
          e.fromLine && e.fromLine > 0
            ? e.fromLine === sym.startLine
            : e.fromSymbol === sym.name
        )
        .map((e) => e.toSymbol);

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
      const removed = { ...flow };
      vscode.postMessage({ type: 'flow:delete', name: flow.name });
      showToastWithAction(`Deleted "${removed.name}"`, 'Undo', () => {
        vscode.postMessage({
          type: 'flow:save',
          name: removed.name,
          fromPath: removed.fromPath,
          mode: removed.mode,
        });
      });
    });

    row.append(runBtn, delBtn);
    savedFlowsList.appendChild(row);
  }
}

function renderCommitsModal(relativePath: string | null, commits: GitCommitSummary[]): void {
  lastCommitsContext = { relativePath, commits };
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
  const left = document.createElement('div');
  left.style.display = 'flex';
  left.style.alignItems = 'center';
  left.style.gap = '8px';
  if (lastCommitsContext) {
    const backBtn = document.createElement('button');
    backBtn.textContent = '← Commits';
    backBtn.addEventListener('click', () => {
      if (lastCommitsContext) {
        renderCommitsModal(lastCommitsContext.relativePath, lastCommitsContext.commits);
      }
    });
    left.appendChild(backBtn);
  }
  const title = document.createElement('span');
  title.className = 'ex-title';
  title.textContent = res.truncated
    ? `${res.label} · ${res.files.length} files (truncated at 1200/${res.totalLines ?? 0} lines)`
    : `${res.label} · ${res.files.length} files`;
  left.appendChild(title);

  const actions = document.createElement('div');
  actions.style.display = 'flex';
  actions.style.gap = '6px';
  if (res.files.length > 0) {
    const spotBtn = document.createElement('button');
    spotBtn.textContent = 'Highlight on Canvas';
    spotBtn.addEventListener('click', () => {
      diffModal.classList.add('hidden');
      const existing = res.files.filter((f) => Boolean(canvas.getNodeData(f)));
      if (existing.length > 0) {
        canvas.setTracedPaths(existing, 'forward');
        canvas.fitPaths(existing);
      } else {
        showToast('None of the diff files are currently visible on the canvas', 'info', 2600);
      }
    });
    actions.appendChild(spotBtn);
  }
  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => diffModal.classList.add('hidden'));
  actions.appendChild(closeBtn);
  header.append(left, actions);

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
      const wasInitialLoad = isInitialGraphLoad;
      const preserveCamera = !isInitialGraphLoad && isPendingRescan;
      isInitialGraphLoad = false;
      isPendingRescan = false;
      currentNodes = nodes;
      currentRoutes = routes;
      currentEdges = edges;
      lastHealthScore = typeof stats.healthScore === 'number' ? stats.healthScore : null;
      if (wasInitialLoad && nodes.length > 35 && !preserveCamera) {
        layoutButtons.forEach((b) => b.classList.toggle('active', b.dataset.layout === 'groups'));
        canvas.collapseTopLevelFolders(nodes);
        canvas.setLayoutMode('groups');
        showToast(
          `${nodes.length} files: opened in Groups view (click Auto for full graph).`,
          'info',
          4200
        );
      }
      engineDot.title = `${stats.totalNodes} files · ${stats.totalEdges} edges · ${stats.totalSymbols} symbols · ${stats.scanDurationMs + stats.parseDurationMs}ms`;
      hiddenToggleLabel.textContent =
        stats.hiddenFiles > 0 ? `Configs & Tests (+${stats.hiddenFiles})` : 'Configs & Tests';
      canvas.setGraph(nodes, edges, routes, { preserveCamera });
      renderLanguageChips(nodes);
      renderHealthPills();
      updateSearchUI();
      if (selectedInspectPath) {
        renderInspector(selectedInspectPath);
      }
      break;
    }
    case 'file:content': {
      editors.openExpanded(msg.payload);
      break;
    }
    case 'live:edit': {
      const { relativePath, addedLines, removedLines, source, content, changedLines } = msg.payload;
      pushReplayEntry({ label: `${source === 'disk' ? 'AI edit' : 'Edit'} ${relativePath.split('/').pop() ?? relativePath}`, filePath: relativePath });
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
      if (followAi && source === 'disk' && canvas.getNodeData(relativePath)) {
        canvas.setSelectedPath(relativePath);
        canvas.focusNode(relativePath);
      }
      if (selectedInspectPath === relativePath && document.activeElement?.className !== 'insp-note-box') {
        renderInspector(selectedInspectPath);
      }
      break;
    }
    case 'diagnostics:update': {
      canvas.setDiagnostics(msg.payload);
      renderHealthPills();
      if (selectedInspectPath && document.activeElement?.className !== 'insp-note-box') {
        renderInspector(selectedInspectPath);
      }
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
      if (selectedInspectPath && document.activeElement?.className !== 'insp-note-box') {
        renderInspector(selectedInspectPath);
      }
      break;
    }
    case 'runtime:status': {
      runtimeRunning = msg.payload.running;
      runtimePort = msg.payload.port;
      updateServerButtonStatus();
      btnLiveTrace.textContent = runtimeRunning ? 'Stop' : 'Start';
      liveStatusDesc.innerHTML = runtimeRunning
        ? `Listening on <code>127.0.0.1:${runtimePort}</code> for <code>POST /event</code> or OTLP <code>POST /v1/traces</code>.`
        : `Listen on <code>127.0.0.1:${runtimePort}</code> for dev events (<code>POST /event</code>) or OTLP/HTTP JSON (<code>POST /v1/traces</code>).`;
      break;
    }
    case 'runtime:request': {
      const ev = msg.payload as { method: string; path: string; status: number };
      pushReplayEntry({ label: `${ev.method} ${ev.path} (${ev.status})` });
      handleRuntimeRequest(msg.payload);
      break;
    }
    case 'agent:activity': {
      const aev = msg.payload as { filePath: string; action: 'read' | 'edit' | 'retry'; isRuleFile: boolean };
      canvas.recordAgentActivity(aev);
      pushReplayEntry({ label: `agent:${aev.action} ${aev.filePath.split('/').pop() ?? aev.filePath}`, filePath: aev.filePath });
      break;
    }
    case 'pr:overlayResult': {
      const pr = msg.payload as { baseRef: string; files: string[] };
      canvas.setPrOverlay(pr.files);
      showToast(
        pr.files.length > 0
          ? `PR Overlay vs ${pr.baseRef}: ${pr.files.length} changed file(s) highlighted.`
          : `No changed files vs ${pr.baseRef}.`,
        'info',
        3200
      );
      break;
    }
    case 'mcp:status': {
      mcpRunning = msg.payload.running;
      mcpPort = msg.payload.port;
      if (msg.payload.token) {
        mcpToken = msg.payload.token;
      }
      updateServerButtonStatus();
      btnMcpToggle.textContent = mcpRunning ? 'Stop' : 'Start';
      mcpStatusDesc.innerHTML = mcpRunning
        ? `MCP listening on <code>http://127.0.0.1:${mcpPort}/mcp</code>.`
        : `Expose graph, trace, blast radius, and notes to AI agents on <code>127.0.0.1:${mcpPort}/mcp</code>.`;
      break;
    }
    case 'mcp:activity': {
      const { tool, detail } = msg.payload;
      const short = tool.replace(/^blackbox_/, '');
      livePill.textContent = detail ? `MCP: ${short} · ${detail.split('/').pop()}` : `MCP: ${short}`;
      livePillTargetPath = detail && canvas.getNodeData(detail) ? detail : null;
      livePillWrap.classList.remove('hidden');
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
      if (followEditor && canvas.getNodeData(msg.payload.relativePath)) {
        canvas.setSelectedPath(msg.payload.relativePath);
        canvas.focusNode(msg.payload.relativePath);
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
      if (isTransitioningToEditor || canvas.hasSavedCamera()) {
        clearTransitionState();
        requestAnimationFrame(() => {
          canvas.restoreCamera();
        });
      }
      break;
    }
    case 'engine:error': {
      loadingOverlay.classList.add('hidden');
      if (isPendingRescan) {
        isPendingRescan = false;
        btnRescan.classList.remove('spinning');
        btnRescan.textContent = 'Rescan';
        btnRescan.title = 'Rescan workspace';
      }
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
    { label: 'Toggle symbol outlines (lenses)', meta: 'Overlay', run: () => toggleCheckbox(settingLenses) },
    { label: 'Reset card positions', meta: 'Layout', run: () => canvas.resetCardPositions() },
    {
      label: 'Isolate connected island (selected file)',
      meta: 'Focus',
      run: () => {
        if (selectedInspectPath) {
          const island = canvas.isolateConnectedIsland(selectedInspectPath);
          showToast(`Isolated ${island.length} connected files`, 'info', 2200);
        } else {
          showToast('Select a file first to isolate its connected island', 'info', 2200);
        }
      },
    },
    {
      label: 'Export canvas snapshot as PNG',
      meta: 'Export',
      run: () => {
        const dataUrl = canvas.exportCanvasAsPng();
        if (!dataUrl) {
          showToast('Could not export canvas PNG', 'error', 2600);
          return;
        }
        vscode.postMessage({ type: 'canvas:exportPng', dataUrl });
      },
    },
    {
      label: 'Copy active trace as Mermaid',
      meta: 'Export',
      run: () => {
        const md = generateMermaidFromTrace();
        if (md) {
          copyTextWithToast(md, 'Mermaid diagram');
        } else {
          showToast('Run a Trace or Blast Radius first', 'info', 2200);
        }
      },
    },
    {
      label: 'Copy scoped AI context bundle (Markdown)',
      meta: 'Export',
      run: () => {
        const md = generateScopedContextMarkdown();
        if (md) {
          copyTextWithToast(md, 'Scoped AI context');
        } else {
          showToast('Select a file or run a Trace first', 'info', 2200);
        }
      },
    },
    {
      label: 'Copy Structurizr DSL (C4)',
      meta: 'Export',
      run: () => {
        const dsl = generateStructurizrDslFromTrace();
        if (dsl) {
          copyTextWithToast(dsl, 'Structurizr DSL (C4)');
        }
      },
    },
    {
      label: 'Copy SVG diagram',
      meta: 'Export',
      run: () => {
        const svg = generateSvgFromTrace();
        if (svg) {
          copyTextWithToast(svg, 'SVG diagram');
        }
      },
    },
    {
      label: 'Copy PR Markdown summary',
      meta: 'Export',
      run: () => {
        copyTextWithToast(generatePrMarkdownSummary(), 'PR Markdown summary');
      },
    },
    {
      label: 'Start guided onboarding tour',
      meta: 'Tour',
      run: () => startGuidedTour([...lastTracePaths]),
    },
    {
      label: 'Open execution replay scrubber',
      meta: 'Replay',
      run: () => {
        if (!replayBar) return;
        replayBar.classList.remove('hidden');
        showReplayAt(Math.max(0, replayEntries.length - 1));
      },
    },
    {
      label: 'Inspect function control flow (selected file)',
      meta: 'CFG',
      run: () => {
        const path = selectedInspectPath;
        if (!path) {
          showToast('Select a file first to view its control-flow diagram.', 'info', 2200);
          return;
        }
        const node = currentNodes.find((n) => n.file.relativePath === path);
        if (!node) {
          return;
        }
        openControlFlowOverlay(path, node.previewLines);
      },
    },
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
  for (const r of currentRoutes) {
    base.push({
      label: `${r.method} ${r.rawPath}`,
      meta: r.framework || 'Route',
      run: () => {
        canvas.setSelectedPath(r.filePath);
        canvas.focusNode(r.filePath);
      },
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
  const scored: { item: PaletteItem; rank: number }[] = [];
  for (const item of base) {
    const lbl = item.label.toLowerCase();
    const meta = item.meta.toLowerCase();
    const baseName = lbl.split('/').pop() ?? lbl;
    let rank = -1;
    if (baseName === q) {
      rank = 0;
    } else if (baseName.startsWith(q)) {
      rank = 1;
    } else if (baseName.includes(q)) {
      rank = 2;
    } else if (lbl.includes(q)) {
      rank = 3;
    } else if (meta.includes(q)) {
      rank = 4;
    }
    if (rank >= 0) {
      scored.push({ item, rank });
    }
  }
  scored.sort((a, b) => a.rank - b.rank || a.item.label.localeCompare(b.item.label));
  return scored.slice(0, 40).map((s) => s.item);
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
    btn.id = `palette-opt-${idx}`;
    btn.className = idx === paletteIndex ? 'palette-item active' : 'palette-item';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', idx === paletteIndex ? 'true' : 'false');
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
    if (idx === paletteIndex) {
      btn.scrollIntoView({ block: 'nearest' });
    }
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

function openHelp(): void {
  closeAllPopovers();
  closeNodeMenu(true);
  helpBackdrop.classList.remove('hidden');
}

function closeHelp(): void {
  helpBackdrop.classList.add('hidden');
}

btnHelp.addEventListener('click', (e) => {
  e.stopPropagation();
  if (helpBackdrop.classList.contains('hidden')) {
    openHelp();
  } else {
    closeHelp();
  }
});
helpClose.addEventListener('click', closeHelp);
helpBackdrop.addEventListener('click', (e) => {
  if (e.target === helpBackdrop) {
    closeHelp();
  }
});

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
    target?.tagName === 'SELECT' ||
    target?.isContentEditable;

  // Use Cmd/Ctrl+Shift+K so we don't swallow VS Code's global Cmd/Ctrl+K chord prefix
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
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
    } else if (!helpBackdrop.classList.contains('hidden')) {
      closeHelp();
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
    } else if (canvas.hasTrace() || !traceBar.classList.contains('hidden')) {
      lastTracePaths = [];
      traceBar.classList.add('hidden');
      canvas.clearTrace();
    } else if (canvas.hasFocusedNeighbors()) {
      canvas.clearFocusedNeighbors();
    } else if (searchInput.value) {
      searchInput.value = '';
      canvas.setSearchQuery('');
      updateSearchUI();
    } else if (selectedInspectPath) {
      canvas.setSelectedPath(null);
      canvas.restoreCamera();
    } else if (canvas.hasSavedCamera()) {
      canvas.restoreCamera();
    }
    return;
  }

  const anyModalOpen =
    !paletteBackdrop.classList.contains('hidden') ||
    !helpBackdrop.classList.contains('hidden') ||
    !settingsBackdrop.classList.contains('hidden') ||
    !promptBackdrop.classList.contains('hidden') ||
    !diffModal.classList.contains('hidden') ||
    !explodeModal.classList.contains('hidden');

  if (isTyping || editors.isOpen() || anyModalOpen) {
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

  const focusInChrome =
    target !== null &&
    (target.closest('#hud-top') !== null ||
      target.closest('#inspector') !== null ||
      target.closest('#dock-bottom-left') !== null ||
      target.closest('#trace-bar') !== null ||
      target.closest('#minimap-wrap') !== null);

  if (e.key === 'Tab' && !modalOrPopoverOpen && !focusInChrome) {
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

  if ((e.key === '[' || e.key === ']') && lastTracePaths.length > 0 && !traceBar.classList.contains('hidden')) {
    e.preventDefault();
    const delta = e.key === ']' ? 1 : -1;
    lastTraceStepIdx = (lastTraceStepIdx + delta + lastTracePaths.length) % lastTracePaths.length;
    const stepPath = lastTracePaths[lastTraceStepIdx];
    canvas.setSelectedPath(stepPath);
    canvas.focusNode(stepPath);
    return;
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

const toggleHotspots = document.getElementById('toggle-hotspots') as HTMLInputElement | null;
toggleHotspots?.addEventListener('change', () => {
  canvas.setHotspotMode(toggleHotspots.checked);
});

const toggleAgentHeatmap = document.getElementById('toggle-agent-heatmap') as HTMLInputElement | null;
toggleAgentHeatmap?.addEventListener('change', () => {
  canvas.setAgentHeatmapMode(toggleAgentHeatmap.checked);
});

const prBaseSelect = document.getElementById('pr-base-select') as HTMLSelectElement | null;
prBaseSelect?.addEventListener('change', () => {
  const baseRef = prBaseSelect.value;
  if (!baseRef) {
    canvas.setPrOverlay([]);
    return;
  }
  vscode.postMessage({ type: 'pr:overlay', baseRef });
});

interface ReplayEntry {
  label: string;
  filePath?: string;
}
const MAX_REPLAY_ENTRIES = 120;
const replayEntries: ReplayEntry[] = [];
const replayBar = document.getElementById('replay-bar') as HTMLElement | null;
const replaySlider = document.getElementById('replay-slider') as HTMLInputElement | null;
const replayLabel = document.getElementById('replay-label') as HTMLElement | null;
const replayPrev = document.getElementById('replay-prev') as HTMLButtonElement | null;
const replayNext = document.getElementById('replay-next') as HTMLButtonElement | null;
const replayClose = document.getElementById('replay-close') as HTMLButtonElement | null;

function pushReplayEntry(entry: ReplayEntry): void {
  replayEntries.push(entry);
  if (replayEntries.length > MAX_REPLAY_ENTRIES) {
    replayEntries.shift();
  }
  if (replaySlider) {
    replaySlider.max = String(Math.max(0, replayEntries.length - 1));
  }
}

function showReplayAt(index: number): void {
  if (!replayLabel || !replaySlider) {
    return;
  }
  if (replayEntries.length === 0) {
    replayLabel.textContent = '0 events';
    return;
  }
  const clamped = Math.max(0, Math.min(replayEntries.length - 1, index));
  replaySlider.value = String(clamped);
  const item = replayEntries[clamped];
  replayLabel.textContent = `${clamped + 1}/${replayEntries.length}: ${item.label}`;
  if (item.filePath) {
    canvas.setSelectedPath(item.filePath);
    canvas.focusNode(item.filePath);
  }
}

replaySlider?.addEventListener('input', () => showReplayAt(Number(replaySlider.value)));
replayPrev?.addEventListener('click', () => showReplayAt(Number(replaySlider?.value ?? 0) - 1));
replayNext?.addEventListener('click', () => showReplayAt(Number(replaySlider?.value ?? 0) + 1));
replayClose?.addEventListener('click', () => replayBar?.classList.add('hidden'));

toggleFold.addEventListener('change', () => {
  canvas.setGlobalFold(toggleFold.checked);
});

toggleEdges.addEventListener('change', () => {
  const nextMode: EdgeMode = toggleEdges.checked ? 'always' : 'off';
  edgeModeSwitch.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.edgeMode === nextMode);
  });
  canvas.setEdgeMode(nextMode);
  saveUiState({ edgeMode: nextMode });
});

edgeModeSwitch.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = (btn.dataset.edgeMode as EdgeMode) ?? 'always';
    edgeModeSwitch.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    canvas.setEdgeMode(mode);
    toggleEdges.checked = mode !== 'off';
    saveUiState({ edgeMode: mode });
  });
});

function resolveThemeMode(theme: string): 'dark' | 'light' {
  if (theme === 'light') {
    return 'light';
  }
  if (theme === 'vscode') {
    const isLight =
      document.body.classList.contains('vscode-light') ||
      document.body.classList.contains('vscode-high-contrast-light');
    return isLight ? 'light' : 'dark';
  }
  return 'dark';
}

function applyTheme(theme: string): void {
  const mode = resolveThemeMode(theme);
  document.documentElement.setAttribute('data-theme', mode);
  canvas.setTheme(mode);
  editors.setTheme(mode);
}

const themeObserver = new MutationObserver(() => {
  if (settingTheme.value === 'vscode') {
    applyTheme('vscode');
  }
});
themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

function openSettingsModal(): void {
  closeAllPopovers();
  settingFollowAi.checked = followAi;
  settingFollowEditor.checked = followEditor;
  closeHelp();
  settingsBackdrop.classList.remove('hidden');
}

btnOpenSettings.addEventListener('click', openSettingsModal);
btnSettingsDock.addEventListener('click', openSettingsModal);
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
  saveUiState({ maxZoom: val });
});

settingNavMode.addEventListener('change', () => {
  const mode = settingNavMode.value as NavMode;
  canvas.setNavMode(mode);
  saveUiState({ navMode: mode });
});

settingTheme.addEventListener('change', () => {
  applyTheme(settingTheme.value);
  saveUiState({ theme: settingTheme.value });
});

settingLenses.addEventListener('change', () => {
  canvas.setShowLenses(settingLenses.checked);
  saveUiState({ showLenses: settingLenses.checked });
});

const PRESET_LINE_LIMITS = new Set([30, 60, 100, 150, 250]);

function syncLineLimitUi(limit: number | null, preferCustom = false): void {
  if (limit === null) {
    settingLineLimit.value = 'all';
    settingLineLimitCustomRow.classList.add('hidden');
    settingLineLimitHint.classList.add('hidden');
    return;
  }
  const clamped = Math.max(10, Math.min(5000, Math.round(limit)));
  if (!preferCustom && PRESET_LINE_LIMITS.has(clamped)) {
    settingLineLimit.value = String(clamped);
    settingLineLimitCustomRow.classList.add('hidden');
  } else {
    settingLineLimit.value = 'custom';
    settingLineLimitCustom.value = String(clamped);
    settingLineLimitCustomRow.classList.remove('hidden');
  }
  settingLineLimitHint.classList.remove('hidden');
}

settingLineLimit.addEventListener('change', () => {
  const raw = settingLineLimit.value;
  if (raw === 'all') {
    syncLineLimitUi(null);
    canvas.setMaxCardLines(null);
    saveUiState({ maxCardLines: null });
    return;
  }
  if (raw === 'custom') {
    const val = Math.max(10, Math.min(5000, Math.round(Number(settingLineLimitCustom.value) || 60)));
    syncLineLimitUi(val, true);
    canvas.setMaxCardLines(val);
    saveUiState({ maxCardLines: val });
    settingLineLimitCustom.focus();
    settingLineLimitCustom.select();
    return;
  }
  const val = Math.max(10, Math.min(5000, Math.round(Number(raw) || 60)));
  syncLineLimitUi(val);
  canvas.setMaxCardLines(val);
  saveUiState({ maxCardLines: val });
});

settingLineLimitCustom.addEventListener('change', () => {
  const val = Math.max(10, Math.min(5000, Math.round(Number(settingLineLimitCustom.value) || 60)));
  settingLineLimitCustom.value = String(val);
  canvas.setMaxCardLines(val);
  saveUiState({ maxCardLines: val });
});

settingCardScroll.addEventListener('change', () => {
  canvas.setScrollCardWithoutShift(settingCardScroll.checked);
  saveUiState({ scrollCardWithoutShift: settingCardScroll.checked });
});

settingFollowAi.addEventListener('change', () => {
  followAi = settingFollowAi.checked;
  saveUiState({ followAi });
});

settingFollowEditor.addEventListener('change', () => {
  followEditor = settingFollowEditor.checked;
  saveUiState({ followEditor });
});

rootSelect.addEventListener('change', () => {
  // Cleanly clear all stale state & overlays from previous workspace root
  isPendingRescan = false;
  isInitialGraphLoad = true;
  selectedInspectPath = null;
  lastTracePaths = [];
  lastCommitsContext = null;
  livePillTargetPath = null;
  editors.close();
  explodeModal.classList.add('hidden');
  diffModal.classList.add('hidden');
  inspector.classList.add('hidden');
  traceBar.classList.add('hidden');
  setFilterState('none', null);
  canvas.resetWorkspaceState();
  canvas.setSelectedPath(null);
  livePillWrap.classList.add('hidden');
  loadingText.textContent = 'Scanning workspace folder…';
  loadingOverlay.classList.remove('hidden');
  vscode.postMessage({ type: 'workspace:selectRoot', rootPath: rootSelect.value });
});

// Interactive Guide: clicking a guide item opens/highlights the real control
document.querySelectorAll<HTMLButtonElement>('[data-guide-target]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.guideTarget;
    closeAllPopovers();
    closeHelp();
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
  isPendingRescan = true;
  btnRescan.classList.add('spinning');
  btnRescan.textContent = 'Scanning…';
  loadingText.textContent = 'Scanning repository…';
  vscode.postMessage({ type: 'repo:rescan', includeHidden: toggleHidden.checked });
}

toggleHidden.addEventListener('change', triggerRescan);
btnRescan.addEventListener('click', triggerRescan);

function matchNormalizedRoute(routePattern: string, runtimePath: string): boolean {
  if (routePattern === runtimePath) {
    return true;
  }
  const pSegs = routePattern.split('/').filter(Boolean);
  const rSegs = runtimePath.split('/').filter(Boolean);
  if (pSegs.length !== rSegs.length) {
    return false;
  }
  for (let i = 0; i < pSegs.length; i++) {
    if (pSegs[i] !== ':param' && pSegs[i] !== rSegs[i]) {
      return false;
    }
  }
  return true;
}

function handleRuntimeRequest(ev: RuntimeRequestEvent): void {
  const matchedRoutes = currentRoutes.filter(
    (r) =>
      matchNormalizedRoute(r.normalizedPath, ev.normalizedPath) &&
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
    // Also walk downstream edges from matched route files (controller -> service -> data)
    const queue = matchedRoutes.map((r) => r.filePath);
    const seen = new Set(queue);
    while (queue.length > 0 && pathSet.size < 20) {
      const curr = queue.shift()!;
      for (const e of currentEdges) {
        if (e.source === curr && !seen.has(e.target)) {
          seen.add(e.target);
          pathSet.add(e.target);
          queue.push(e.target);
        }
      }
    }
    livePillTargetPath = matchedRoutes[0]?.filePath ?? null;
    // Avoid clobbering an explicit static trace; only animate runtime pulse + highlight if idle
    if (traceBar.classList.contains('hidden')) {
      canvas.setTracedPaths(Array.from(pathSet), ev.status >= 400 ? 'blast' : 'forward');
    }
    for (const p of pathSet) {
      canvas.markRuntimeHit(p, ev.status, ev.durationMs);
    }
  } else {
    livePillTargetPath = null;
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
        blackbox: {
          url: `http://127.0.0.1:${mcpPort}/mcp`,
          headers: mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {},
        },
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
  document.body.classList.toggle('minimap-collapsed', collapsed);
  btnMinimapToggle.textContent = collapsed ? 'Map' : '×';
  btnMinimapToggle.title = collapsed ? 'Show minimap' : 'Collapse minimap';
  saveUiState({ minimapCollapsed: collapsed });
});

// Keep overlays cleanly positioned below wrapped top HUD at any split-pane width
const hudResizeObserver = new ResizeObserver(() => {
  const h = Math.round(hudTop.getBoundingClientRect().height + 12);
  document.documentElement.style.setProperty('--hud-height', `${h}px`);
});
hudResizeObserver.observe(hudTop);

// Apply persisted UI preferences
if (typeof persistedState.theme === 'string') {
  settingTheme.value = persistedState.theme;
  applyTheme(persistedState.theme);
}
if (typeof persistedState.navMode === 'string') {
  settingNavMode.value = persistedState.navMode;
  canvas.setNavMode(persistedState.navMode as NavMode);
}
if (typeof persistedState.maxZoom === 'number') {
  settingMaxZoom.value = String(persistedState.maxZoom);
  maxZoomVal.textContent = `${persistedState.maxZoom.toFixed(1)}x`;
  canvas.setMaxZoom(persistedState.maxZoom);
}
if (typeof persistedState.showLenses === 'boolean') {
  settingLenses.checked = persistedState.showLenses;
  canvas.setShowLenses(persistedState.showLenses);
}
if (typeof persistedState.scrollCardWithoutShift === 'boolean') {
  settingCardScroll.checked = persistedState.scrollCardWithoutShift;
  canvas.setScrollCardWithoutShift(persistedState.scrollCardWithoutShift);
}
if (typeof persistedState.maxCardLines === 'number' && persistedState.maxCardLines > 0) {
  syncLineLimitUi(persistedState.maxCardLines);
  canvas.setMaxCardLines(persistedState.maxCardLines);
} else {
  syncLineLimitUi(null);
}
if (typeof persistedState.edgeMode === 'string') {
  const em = persistedState.edgeMode as EdgeMode;
  edgeModeSwitch.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.edgeMode === em);
  });
  toggleEdges.checked = em !== 'off';
  canvas.setEdgeMode(em);
}
if (persistedState.minimapCollapsed === true) {
  minimapWrap.classList.add('collapsed');
  document.body.classList.add('minimap-collapsed');
  btnMinimapToggle.textContent = 'Map';
  btnMinimapToggle.title = 'Show minimap';
}

const layoutButtons = document.querySelectorAll<HTMLButtonElement>('.layout-switch button');
layoutButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.layout as LayoutMode;
    layoutButtons.forEach((b) => b.classList.toggle('active', b === btn));
    canvas.setLayoutMode(mode);
  });
});

canvas
  .init()
  .then(() => {
    vscode.postMessage({ type: 'webview:ready' });
  })
  .catch((err) => {
    loadingOverlay.classList.add('hidden');
    const msg = err instanceof Error ? err.message : String(err);
    showToast(`Failed to initialize WebGL canvas: ${msg}`, 'error');
  });
