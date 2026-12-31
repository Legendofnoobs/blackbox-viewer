import './styles.css';
import { BlackboxCanvas, type EdgeMode, type NavMode, type QuickFilter, type ZoomTier } from './canvas';
import { CustomSelect, CustomSlider, CustomStepper, CustomSwitch } from './controls';
import type { EditorPortal } from './editorPortal';
import type { ScreenRect } from './canvas';
import { CanvasMinimap } from './minimap';
import { createFrameworkIcon } from './frameworkIcons';
import { ErdView } from './erdView';
import { ApiView } from './apiView';
import type { LayoutMode } from './layout';
import type {
  BlastRadiusResult,
  DetectedFramework,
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
const naOpen = document.getElementById('na-open')!;
const naHistory = document.getElementById('na-history')!;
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
const inspMore = document.getElementById('insp-more')!;
const inspClose = document.getElementById('insp-close')!;
const inspBody = document.getElementById('insp-body')!;

const engineDot = document.getElementById('engine-dot')!;
const rootSelect = new CustomSelect({
  id: 'root-select',
  className: 'hidden',
  ariaLabel: 'Workspace root',
  title: 'Switch workspace folder',
  mount: document.getElementById('root-select'),
});
const healthPills = document.getElementById('health-pills')!;
const codeHealthAnchor = document.getElementById('code-health-anchor')!;
const btnModePopover = document.getElementById('btn-mode-popover')!;
const modePopover = document.getElementById('mode-popover')!;
const modeLabel = document.getElementById('mode-label')!;
const dbViewContainer = document.getElementById('db-view')!;
const apiViewContainer = document.getElementById('api-view')!;
const stackAnchor = document.getElementById('stack-anchor')!;
const btnStackPopover = document.getElementById('btn-stack-popover')!;
const stackPopover = document.getElementById('stack-popover')!;
const stackIcons = document.getElementById('stack-icons')!;
const stackPopoverList = document.getElementById('stack-popover-list')!;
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
let edgesEnabled = true;
const toggleFold = new CustomSwitch({
  id: 'toggle-fold',
  ariaLabel: 'Fold All Cards',
  mount: document.getElementById('toggle-fold'),
});
const toggleHeatmap = new CustomSwitch({
  id: 'toggle-heatmap',
  ariaLabel: 'Churn Heatmap',
  mount: document.getElementById('toggle-heatmap'),
});
const heatmapLegend = document.getElementById('heatmap-legend')!;
const toggleHidden = new CustomSwitch({
  id: 'toggle-hidden',
  ariaLabel: 'Configs & Tests',
  mount: document.getElementById('toggle-hidden'),
});
const hudTop = document.getElementById('hud-top')!;
const dockBottomLeft = document.getElementById('dock-bottom-left')!;
const edgeModeSwitch = document.getElementById('edge-mode-switch')!;
const btnSettingsDock = document.getElementById('btn-settings-dock')!;
const spatialBreadcrumb = document.getElementById('spatial-breadcrumb')!;
const settingNavMode = new CustomSelect({
  id: 'setting-nav-mode',
  ariaLabel: 'Navigation mode',
  value: 'auto',
  options: [
    { value: 'auto', label: 'Auto' },
    { value: 'trackpad', label: 'Trackpad' },
    { value: 'mouse', label: 'Mouse' },
  ],
  mount: document.getElementById('setting-nav-mode'),
});
const settingTheme = new CustomSelect({
  id: 'setting-theme',
  ariaLabel: 'Theme',
  value: 'dark',
  options: [
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
    { value: 'vscode', label: 'Match VS Code' },
  ],
  mount: document.getElementById('setting-theme'),
});
const settingFollowAi = new CustomSwitch({
  id: 'setting-follow-ai',
  ariaLabel: 'Follow AI edits',
  mount: document.getElementById('setting-follow-ai'),
});
const settingFollowEditor = new CustomSwitch({
  id: 'setting-follow-editor',
  ariaLabel: 'Follow active editor',
  mount: document.getElementById('setting-follow-editor'),
});
const settingPerfHud = new CustomSwitch({
  id: 'setting-perf-hud',
  ariaLabel: 'Show performance HUD',
  mount: document.getElementById('setting-perf-hud'),
});
const perfHud = document.getElementById('perf-hud')!;
const settingsBackdrop = document.getElementById('settings-backdrop')!;
const settingsClose = document.getElementById('settings-close')!;
const btnOpenSettings = document.getElementById('btn-open-settings')!;
const settingMaxZoom = new CustomSlider({
  id: 'setting-max-zoom',
  min: 1.5,
  max: 5,
  step: 0.5,
  value: 3.5,
  ariaLabel: 'Max zoom',
  mount: document.getElementById('setting-max-zoom'),
});
const maxZoomVal = document.getElementById('max-zoom-val')!;
const settingLenses = new CustomSwitch({
  id: 'setting-lenses',
  ariaLabel: 'Symbol outlines (lenses)',
  mount: document.getElementById('setting-lenses'),
});
const settingLineLimit = new CustomSelect({
  id: 'setting-line-limit',
  ariaLabel: 'Lines per node',
  value: 'all',
  options: [
    { value: 'all', label: 'All lines' },
    { value: '30', label: '30 lines' },
    { value: '60', label: '60 lines' },
    { value: '100', label: '100 lines' },
    { value: '150', label: '150 lines' },
    { value: '250', label: '250 lines' },
    { value: 'custom', label: 'Custom…' },
  ],
  mount: document.getElementById('setting-line-limit'),
});
const settingLineLimitCustomRow = document.getElementById('setting-line-limit-custom-row')!;
const settingLineLimitCustom = new CustomStepper({
  id: 'setting-line-limit-custom',
  min: 10,
  max: 5000,
  step: 10,
  value: 60,
  ariaLabel: 'Custom line count',
  mount: document.getElementById('setting-line-limit-custom'),
});
const settingLineLimitHint = document.getElementById('setting-line-limit-hint')!;
const settingCardScroll = new CustomSwitch({
  id: 'setting-card-scroll',
  ariaLabel: 'Scroll card without Shift',
  mount: document.getElementById('setting-card-scroll'),
});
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
let currentNodesByPath = new Map<string, GraphNode>();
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

function showTracePanel(): void {
  inspector.classList.add('hidden');
  traceBar.classList.remove('hidden');
}

function hideTracePanel(): void {
  historyKeyController = null;
  traceBar.classList.add('hidden');
  if (selectedInspectPath) {
    renderInspector(selectedInspectPath);
  }
}

function renderInspector(relativePath: string | null): void {
  selectedInspectPath = relativePath;
  if (!traceBar.classList.contains('hidden')) {
    return;
  }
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
  const sizeLabel =
    node.file.sizeBytes >= 1024
      ? `${(node.file.sizeBytes / 1024).toFixed(1)} KB`
      : `${node.file.sizeBytes} B`;
  const metaLine = document.createElement('div');
  metaLine.className = 'insp-meta-line';
  metaLine.textContent = `${node.file.language} · ${node.file.category} · ${node.file.lineCount}L · ${sizeLabel} · ${node.symbols.length} symbols`;
  metaSec.appendChild(metaLine);

  const signalBadges: { text: string; cls?: string }[] = [];
  if (node.churnCount > 0) {
    signalBadges.push({ text: `${node.churnCount} commits (30d)` });
  }
  if (node.gitStatus) {
    signalBadges.push({ text: `git: ${node.gitStatus}` });
  }
  if (node.inCycle) {
    signalBadges.push({ text: 'Cycle', cls: 'insp-badge-cycle' });
  }
  if ((node.backwardsCount ?? 0) > 0) {
    signalBadges.push({ text: `${node.backwardsCount} reverse`, cls: 'insp-badge-backwards' });
  }
  if (node.isHub) {
    signalBadges.push({ text: 'Hub' });
  }
  if (node.isUnreferenced) {
    signalBadges.push({ text: 'Unused' });
  }
  if (signalBadges.length > 0) {
    const metaGrid = document.createElement('div');
    metaGrid.className = 'insp-meta-grid';
    for (const b of signalBadges) {
      const span = document.createElement('span');
      span.className = b.cls ? `insp-badge ${b.cls}` : 'insp-badge';
      span.textContent = b.text;
      metaGrid.appendChild(span);
    }
    metaSec.appendChild(metaGrid);
  }
  inspBody.appendChild(metaSec);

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

  // Diagnostics section (pinned near top)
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

  // Routes / Endpoints section (pinned near top)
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

  // Note section (compact when empty; expands on demand)
  const noteSec = document.createElement('div');
  noteSec.className = 'insp-section';
  const existingNote = (notesMap[relativePath] ?? '').trim();
  const openNoteEditor = (initial: string) => {
    noteSec.innerHTML = '';
    const noteTitle = document.createElement('div');
    noteTitle.className = 'insp-sec-title';
    noteTitle.textContent = 'Note';
    const noteArea = document.createElement('textarea');
    noteArea.className = 'insp-note-box';
    noteArea.placeholder = 'Add an architectural note for this file…';
    noteArea.value = initial;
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
      notesMap[relativePath] = noteArea.value;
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
    noteArea.focus();
  };
  if (existingNote) {
    const noteTitle = document.createElement('div');
    noteTitle.className = 'insp-sec-title';
    noteTitle.textContent = 'Note';
    const noteDisplay = document.createElement('button');
    noteDisplay.type = 'button';
    noteDisplay.className = 'insp-row-btn insp-note-preview';
    noteDisplay.textContent = existingNote;
    noteDisplay.title = 'Click to edit note';
    noteDisplay.addEventListener('click', () => openNoteEditor(notesMap[relativePath] ?? ''));
    noteSec.append(noteTitle, noteDisplay);
  } else {
    const addNoteBtn = document.createElement('button');
    addNoteBtn.type = 'button';
    addNoteBtn.className = 'insp-more-btn';
    addNoteBtn.textContent = '+ Add note';
    addNoteBtn.addEventListener('click', () => openNoteEditor(''));
    noteSec.appendChild(addNoteBtn);
  }
  inspBody.appendChild(noteSec);

  // Symbols section (collapsible + explicit Refs affordance)
  if (node.symbols.length > 0) {
    const sSec = document.createElement('details');
    sSec.className = 'insp-section insp-details';
    if (node.symbols.length <= 8) {
      sSec.open = true;
    }
    const t = document.createElement('summary');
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

  // Connected callers / callees (collapsible)
  const conn = canvas.getConnectedFiles(relativePath);
  if (conn.incoming.length > 0 || conn.outgoing.length > 0) {
    const dSec = document.createElement('details');
    dSec.className = 'insp-section insp-details';
    if (conn.incoming.length + conn.outgoing.length <= 8) {
      dSec.open = true;
    }
    const t = document.createElement('summary');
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
inspMore.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!selectedInspectPath) {
    return;
  }
  closeAllPopovers();
  hoveredActionPath = selectedInspectPath;
  naFocus.classList.toggle('active', canvas.isFileFocused(selectedInspectPath));
  naFold.querySelector('span')!.textContent = canvas.isFileFolded(selectedInspectPath)
    ? 'Unfold Card'
    : 'Fold Card';
  const rect = inspMore.getBoundingClientRect();
  const menuW = 192;
  const menuLeft = Math.max(12, Math.min(window.innerWidth - menuW - 12, rect.right - menuW));
  const menuTop = Math.min(window.innerHeight - 340, rect.bottom + 6);
  nodeActions.style.left = `${menuLeft}px`;
  nodeActions.style.top = `${menuTop}px`;
  nodeActions.classList.remove('hidden');
  menuOpen = true;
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
    const node = currentNodesByPath.get(p);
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
    const node = currentNodesByPath.get(p);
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
    const node = currentNodesByPath.get(p);
    const note = notesMap[p];
    const name = p.split('/').pop() ?? p;
    const notePart = note ? ` — "${note}"` : ' (no note saved)';
    traceBar.innerHTML = '';
    const header = document.createElement('div');
    header.className = 'insp-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'insp-title-wrap';
    const title = document.createElement('div');
    title.className = 'insp-filename';
    title.textContent = `Guided Tour · ${idx + 1}/${paths.length}`;
    const sub = document.createElement('div');
    sub.className = 'insp-path';
    sub.textContent = p;
    titleWrap.append(title, sub);
    const exit = document.createElement('button');
    exit.type = 'button';
    exit.className = 'insp-close';
    exit.textContent = '×';
    exit.title = 'Exit tour (Esc)';
    exit.setAttribute('aria-label', 'Exit tour');
    exit.addEventListener('click', () => {
      canvas.clearTrace();
      hideTracePanel();
    });
    header.append(titleWrap, exit);

    const actions = document.createElement('div');
    actions.className = 'insp-actions';
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.textContent = '‹ Prev';
    prev.title = 'Previous tour step';
    prev.addEventListener('click', () => {
      idx = (idx - 1 + paths.length) % paths.length;
      renderStep();
    });
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = 'Next ›';
    next.title = 'Next tour step';
    next.addEventListener('click', () => {
      idx = (idx + 1) % paths.length;
      renderStep();
    });
    actions.append(prev, next);

    const body = document.createElement('div');
    body.className = 'insp-body';
    const info = document.createElement('div');
    info.className = 'insp-summary';
    info.textContent = `${name} [${node?.file.category ?? 'source'}]${notePart}`;
    body.appendChild(info);

    traceBar.append(header, actions, body);
    showTracePanel();
    canvas.setSelectedPath(p);
    canvas.focusNode(p);
  };
  renderStep();
}

toastClose.addEventListener('click', clearToast);

const popoverPairs: { btn: HTMLElement; panel: HTMLElement }[] = [
  { btn: btnModePopover, panel: modePopover },
  { btn: btnStackPopover, panel: stackPopover },
  { btn: btnViewPopover, panel: viewPopover },
  { btn: btnLivePopover, panel: livePopover },
];

const folderActionsMenu = document.createElement('div');
folderActionsMenu.className = 'node-actions hidden';
folderActionsMenu.setAttribute('role', 'menu');
folderActionsMenu.setAttribute('aria-label', 'Folder actions');
document.body.appendChild(folderActionsMenu);

function closeFolderMenu(): void {
  folderActionsMenu.classList.add('hidden');
}

document.addEventListener('pointerdown', (e) => {
  if (!folderActionsMenu.contains(e.target as Node)) {
    closeFolderMenu();
  }
});

function openFolderMenu(folderPath: string, clientX: number, clientY: number): void {
  folderActionsMenu.innerHTML = '';
  const items: Array<{ label: string; run: () => void }> = [
    { label: 'Expand folder', run: () => canvas.toggleFolderCollapse(folderPath) },
    { label: 'Expand recursively', run: () => canvas.expandFolderRecursive(folderPath) },
    { label: 'Collapse siblings', run: () => canvas.collapseSiblingFolders(folderPath) },
    { label: 'Focus folder', run: () => canvas.focusFolder(folderPath) },
    { label: 'Expand all folders', run: () => canvas.expandAllFolders() },
    { label: 'Collapse all folders', run: () => canvas.collapseAllFolders() },
  ];
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'na-item';
    btn.setAttribute('role', 'menuitem');
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      closeFolderMenu();
      item.run();
    });
    folderActionsMenu.appendChild(btn);
  }
  const hudH = Math.round(hudTop.getBoundingClientRect().height + 12);
  const menuW = 190;
  const menuH = 220;
  folderActionsMenu.style.left = `${Math.max(12, Math.min(window.innerWidth - menuW - 12, clientX))}px`;
  folderActionsMenu.style.top = `${Math.max(hudH, Math.min(window.innerHeight - menuH - 12, clientY))}px`;
  folderActionsMenu.classList.remove('hidden');
}

function closeAllPopovers(): void {
  for (const { btn, panel } of popoverPairs) {
    panel.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
  }
  closeFolderMenu();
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
  onFolderContextMenu: (folderPath, clientX, clientY) => {
    closeAllPopovers();
    openFolderMenu(folderPath, clientX, clientY);
  },
  onCollapsedFoldersChange: (folders) => {
    saveUiState({ collapsedFolders: folders });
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
    const nextLabel = pct < 10 ? `${Math.round(pct * 10) / 10}%` : `${Math.round(pct)}%`;
    if (zoomLabel.textContent !== nextLabel) {
      zoomLabel.textContent = nextLabel;
    }
    const nextTier = tier.charAt(0) + tier.slice(1).toLowerCase();
    if (lodBadge.textContent !== nextTier) {
      lodBadge.textContent = nextTier;
    }
    if (tier === 'MICRO') {
      scheduleBreadcrumbUpdate();
    } else if (!spatialBreadcrumb.classList.contains('hidden')) {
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
  if (menuOpen && !nodeActions.contains(target) && !nodeMenuTrigger.contains(target) && !inspMore.contains(target)) {
    closeNodeMenu(true);
  }
  const insidePopover = popoverPairs.some(
    ({ btn, panel }) => btn.contains(target) || panel.contains(target)
  );
  if (!insidePopover) {
    closeAllPopovers();
  }
});

naOpen.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  const targetPath = hoveredActionPath;
  closeNodeMenu(true);
  openNodeInNativeEditor(targetPath);
});

naHistory.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!hoveredActionPath) {
    return;
  }
  vscode.postMessage({ type: 'git:commits', relativePath: hoveredActionPath });
  closeNodeMenu(true);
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

function renderFrameworkBadges(frameworks: DetectedFramework[]): void {
  stackIcons.innerHTML = '';
  stackPopoverList.innerHTML = '';

  if (frameworks.length === 0) {
    stackAnchor.classList.add('hidden');
    stackPopover.classList.add('hidden');
    btnStackPopover.setAttribute('aria-expanded', 'false');
    return;
  }

  const maxInline = 5;
  const formatKind = (kind: DetectedFramework['kind']): string =>
    kind === 'buildTool' ? 'build tool' : kind;
  const formatTitle = (fw: DetectedFramework): string => {
    const parts = [fw.name];
    if (fw.version) {
      parts.push(fw.version);
    }
    parts.push(`${formatKind(fw.kind)} · ${fw.ecosystem}`);
    if (fw.source) {
      parts.push(`from ${fw.source}`);
    }
    return parts.join(' — ');
  };

  for (const fw of frameworks.slice(0, maxInline)) {
    const icon = createFrameworkIcon(fw, 14);
    icon.title = formatTitle(fw);
    stackIcons.appendChild(icon);
  }
  if (frameworks.length > maxInline) {
    const more = document.createElement('span');
    more.className = 'stack-more';
    more.textContent = `+${frameworks.length - maxInline}`;
    stackIcons.appendChild(more);
  }
  btnStackPopover.title = `Tech stack: ${frameworks.map((f) => f.name).join(', ')}`;
  stackAnchor.classList.remove('hidden');

  for (const fw of frameworks) {
    const row = document.createElement('div');
    row.className = 'stack-item';
    row.title = formatTitle(fw);

    const main = document.createElement('div');
    main.className = 'stack-item-main';
    main.appendChild(createFrameworkIcon(fw, 15));

    const name = document.createElement('span');
    name.className = 'stack-item-name';
    name.textContent = fw.name;
    main.appendChild(name);

    if (fw.version) {
      const ver = document.createElement('span');
      ver.className = 'stack-item-version';
      ver.textContent = fw.version;
      main.appendChild(ver);
    }

    const meta = document.createElement('span');
    meta.className = 'stack-item-meta';
    meta.textContent = formatKind(fw.kind);

    row.append(main, meta);
    stackPopoverList.appendChild(row);
  }
}

const codeHealthModalBackdrop = document.createElement('div');
codeHealthModalBackdrop.className = 'prompt-backdrop hidden';
codeHealthModalBackdrop.addEventListener('click', (e) => {
  if (e.target === codeHealthModalBackdrop) codeHealthModalBackdrop.classList.add('hidden');
});
document.body.appendChild(codeHealthModalBackdrop);

function openCodeHealthBreakdownModal(): void {
  const counts = canvas.getHealthCounts();
  const ruleNodes = currentNodes.filter((n) => (n.ruleViolationCount ?? 0) > 0);
  const ruleCount = currentNodes.reduce((acc, n) => acc + (n.ruleViolationCount ?? 0), 0);
  const cycleNodes = currentNodes.filter((n) => n.inCycle);
  const backwardsNodes = currentNodes.filter((n) => (n.backwardsCount ?? 0) > 0);
  const unusedNodes = currentNodes.filter((n) => n.isUnreferenced);
  const totalNodes = currentNodes.length;

  const cyclePenalty = Math.min(30, counts.cycles * 4);
  const backwardsPenalty = Math.min(20, counts.backwards * 3);
  const rulePenalty = Math.min(30, ruleCount * 6);
  const unusedPenalty = totalNodes > 0 ? Math.min(20, Math.round((unusedNodes.length / totalNodes) * 25)) : 0;
  const diagPenalty = Math.min(20, counts.errors * 3);

  const baseScore = lastHealthScore ?? 100;
  const score = Math.max(0, Math.min(100, baseScore - diagPenalty));

  const breakdown = [
    { label: 'Rule violations', count: ruleCount, penalty: rulePenalty, cap: 30, filter: 'rules' as QuickFilter },
    { label: 'Cycle files', count: counts.cycles, penalty: cyclePenalty, cap: 30, filter: 'cycles' as QuickFilter },
    { label: 'Backwards edges', count: counts.backwards, penalty: backwardsPenalty, cap: 20, filter: 'backwards' as QuickFilter },
    { label: 'Unreferenced files', count: unusedNodes.length, penalty: unusedPenalty, cap: 20, filter: 'unused' as QuickFilter },
    { label: 'Live errors', count: counts.errors, penalty: diagPenalty, cap: 20, filter: 'errors' as QuickFilter },
  ].filter((i) => i.count > 0 && i.penalty > 0);

  const totalPenalty = breakdown.reduce((s, b) => s + b.penalty, 0);

  const container = document.createElement('div');
  container.className = 'erd-health-modal-body';

  const formula = document.createElement('div');
  formula.className = 'erd-health-formula';
  formula.textContent =
    totalPenalty === 0
      ? '100 / 100 — No architecture or live error deductions.'
      : `100 − ${totalPenalty} pts = ${score} / 100`;
  container.appendChild(formula);

  if (breakdown.length > 0) {
    const list = document.createElement('div');
    list.className = 'erd-health-list';
    for (const item of breakdown) {
      const row = document.createElement('div');
      row.className = 'erd-health-row';

      const left = document.createElement('div');
      left.className = 'erd-health-row-label';
      left.textContent = `${item.label} (${item.count})`;

      const rightWrap = document.createElement('div');
      rightWrap.style.cssText = 'display:flex;align-items:center;gap:8px;';
      const right = document.createElement('div');
      right.className = 'erd-health-row-pts';
      right.textContent = item.penalty >= item.cap ? `-${item.penalty} pts (cap)` : `-${item.penalty} pts`;

      const filterBtn = document.createElement('button');
      filterBtn.type = 'button';
      filterBtn.className = 'erd-mini-action';
      filterBtn.textContent = 'Filter';
      filterBtn.addEventListener('click', () => {
        codeHealthModalBackdrop.classList.add('hidden');
        setFilterState(item.filter);
      });

      rightWrap.append(right, filterBtn);
      row.append(left, rightWrap);
      list.appendChild(row);
    }
    container.appendChild(list);
  }

  const findingsList: Array<{ severity: 'error' | 'warning' | 'info'; message: string; path: string }> = [];
  for (const n of ruleNodes) {
    findingsList.push({
      severity: 'error',
      message: `${n.ruleViolationCount} architecture rule violation(s) in ${n.file.relativePath}`,
      path: n.file.relativePath,
    });
  }
  for (const n of cycleNodes) {
    findingsList.push({
      severity: 'warning',
      message: `Part of circular dependency cycle: ${n.file.relativePath}`,
      path: n.file.relativePath,
    });
  }
  for (const n of backwardsNodes) {
    findingsList.push({
      severity: 'warning',
      message: `${n.backwardsCount} backwards layering edge(s) from ${n.file.relativePath}`,
      path: n.file.relativePath,
    });
  }
  for (const n of unusedNodes.slice(0, 15)) {
    findingsList.push({
      severity: 'info',
      message: `Unreferenced file (no incoming imports): ${n.file.relativePath}`,
      path: n.file.relativePath,
    });
  }

  if (findingsList.length > 0) {
    const heading = document.createElement('div');
    heading.className = 'insp-sec-title';
    heading.textContent = `Findings (${findingsList.length}${findingsList.length > 40 ? ', showing first 40' : ''})`;
    container.appendChild(heading);

    const findings = document.createElement('div');
    findings.className = 'erd-health-findings';
    for (const f of findingsList.slice(0, 40)) {
      const item = document.createElement('div');
      item.className = `erd-diag-item sev-${f.severity}`;
      const msg = document.createElement('div');
      msg.textContent = f.message;
      item.appendChild(msg);

      const actions = document.createElement('div');
      actions.className = 'erd-health-actions';
      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'erd-mini-action';
      focusBtn.textContent = 'Focus file';
      focusBtn.addEventListener('click', () => {
        codeHealthModalBackdrop.classList.add('hidden');
        canvas.setSelectedPath(f.path);
        canvas.focusNode(f.path);
      });
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'erd-mini-action';
      openBtn.textContent = f.path.split('/').pop() ?? f.path;
      openBtn.addEventListener('click', () => openNodeInNativeEditor(f.path, 1));
      actions.append(focusBtn, openBtn);
      item.appendChild(actions);
      findings.appendChild(item);
    }
    container.appendChild(findings);
  }

  codeHealthModalBackdrop.innerHTML = '';
  const dialog = document.createElement('div');
  dialog.className = 'prompt-dialog erd-modal';
  const header = document.createElement('div');
  header.className = 'popover-row-between';
  const title = document.createElement('div');
  title.className = 'prompt-title';
  title.textContent = `Code Health (${score}/100)`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'insp-close';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => codeHealthModalBackdrop.classList.add('hidden'));
  header.append(title, closeBtn);
  const footer = document.createElement('div');
  footer.className = 'prompt-actions';
  const footerClose = document.createElement('button');
  footerClose.type = 'button';
  footerClose.textContent = 'Close';
  footerClose.addEventListener('click', () => codeHealthModalBackdrop.classList.add('hidden'));
  footer.appendChild(footerClose);
  dialog.append(header, container, footer);
  codeHealthModalBackdrop.appendChild(dialog);
  codeHealthModalBackdrop.classList.remove('hidden');
}

function renderHealthPills(): void {
  const counts = canvas.getHealthCounts();
  const ruleCount = currentNodes.reduce((acc, n) => acc + (n.ruleViolationCount ?? 0), 0);
  const totalNodes = currentNodes.length;
  healthPills.innerHTML = '';
  codeHealthAnchor.innerHTML = '';

  const diagPenalty = Math.min(20, counts.errors * 3);
  const baseScore = lastHealthScore ?? 100;
  const liveScore = Math.max(0, Math.min(100, baseScore - diagPenalty));

  // Render standalone Health pill directly on #code-toolbar (opens DB-style modal)
  if (totalNodes > 0) {
    const scoreBtn = document.createElement('button');
    scoreBtn.type = 'button';
    scoreBtn.className = `erd-health-pill ${liveScore >= 80 ? 'good' : liveScore >= 55 ? 'warn' : 'bad'}`;
    scoreBtn.textContent = `Health ${liveScore}`;
    scoreBtn.title = `${counts.errors} error(s) · ${ruleCount} rule violation(s) · ${counts.cycles} cycle(s) · ${counts.backwards} reverse — click for breakdown`;
    scoreBtn.addEventListener('click', () => openCodeHealthBreakdownModal());
    codeHealthAnchor.appendChild(scoreBtn);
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

let searchDebounceTimer: number | null = null;
let breadcrumbTimer: number | null = null;
let perfHudTimer: number | null = null;

function scheduleBreadcrumbUpdate(): void {
  if (breadcrumbTimer !== null) {
    return;
  }
  breadcrumbTimer = window.setTimeout(() => {
    breadcrumbTimer = null;
    const crumb = canvas.getBreadcrumbForViewport();
    if (crumb) {
      if (spatialBreadcrumb.textContent !== crumb) {
        spatialBreadcrumb.textContent = crumb;
      }
      spatialBreadcrumb.classList.remove('hidden');
    } else {
      spatialBreadcrumb.classList.add('hidden');
    }
  }, 120);
}

function updatePerfHudState(enabled: boolean): void {
  if (perfHudTimer !== null) {
    window.clearInterval(perfHudTimer);
    perfHudTimer = null;
  }
  perfHud.classList.toggle('hidden', !enabled);
  if (!enabled) {
    return;
  }
  const tick = () => {
    const s = canvas.getPerfStats();
    perfHud.textContent = `${s.fps} fps · ${s.frameMs}ms · ${s.visibleCards}/${s.totalCards} cards · ${s.detailTextures} tex (~${s.estimatedVramMb} MB)`;
  };
  tick();
  perfHudTimer = window.setInterval(tick, 500);
}

function closeExplodeModal(): void {
  explodeModal.classList.add('hidden');
  explodeModal.innerHTML = '';
  explodeKeyController = null;
}

function closeDiffModal(): void {
  diffModal.classList.add('hidden');
  diffModal.innerHTML = '';
  diffKeyController = null;
}

type VisualizerMode = 'code' | 'db' | 'api';
let currentMode: VisualizerMode = 'code';
let dbLoadedOnce = false;
let hasDbSchema = false;
let apiLoadedOnce = false;
let hasApiCatalog = false;

function updateModeSwitcherVisibility(): void {
  const show = hasDbSchema || hasApiCatalog || currentMode === 'db' || currentMode === 'api';
  btnModePopover.classList.toggle('hidden', !show);
  if (!show) {
    modePopover.classList.add('hidden');
    btnModePopover.setAttribute('aria-expanded', 'false');
  }
}

updateModeSwitcherVisibility();
const erdView = new ErdView(dbViewContainer, {
  onOpenSource: (relativePath, line) => {
    vscode.postMessage({ type: 'file:open', relativePath, line });
  },
  onQuickPeek: (relativePath, line) => {
    vscode.postMessage({ type: 'file:read', relativePath });
    void line;
  },
  onJumpToCode: (relativePath) => {
    setVisualizerMode('code');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        canvas.focusNode(relativePath);
        canvas.setSelectedPath(relativePath);
      });
    });
  },
  onRescan: () => {
    vscode.postMessage({ type: 'db:scan' });
  },
  onRequestTimeline: () => {
    vscode.postMessage({ type: 'db:timeline' });
  },
  onRequestDiff: (baseRef) => {
    vscode.postMessage({ type: 'db:diff', baseRef });
  },
  onRequestCodeUsages: (table) => {
    vscode.postMessage({ type: 'db:codeUsages', table });
  },
  onRequestBlastRadius: (table, column) => {
    vscode.postMessage({ type: 'db:blastRadius', table, column });
  },
  onSaveNote: (table, note) => {
    vscode.postMessage({ type: 'db:noteSet', table, note });
  },
  onSaveView: (name, tables, positions) => {
    vscode.postMessage({ type: 'db:viewSave', name, tables, positions });
  },
  onDeleteView: (name) => {
    vscode.postMessage({ type: 'db:viewDelete', name });
  },
  onExportFile: (defaultName, content, isBase64) => {
    vscode.postMessage({ type: 'db:exportFile', defaultName, content, isBase64 });
  },
  onCreateMigration: (fileName, sql) => {
    vscode.postMessage({ type: 'db:createMigration', fileName, sql });
  },
  onLiveConnect: (prompt) => {
    vscode.postMessage({ type: 'db:liveConnect', prompt });
  },
  onLiveDisconnect: () => {
    vscode.postMessage({ type: 'db:liveDisconnect' });
  },
  onLivePreview: (table) => {
    vscode.postMessage({ type: 'db:livePreview', table });
  },
  onCopyText: (text, label) => {
    void navigator.clipboard.writeText(text).then(
      () => showToast(`Copied ${label} to clipboard`, 'info', 2200),
      () => showToast(`Could not copy ${label}`, 'error')
    );
  },
});

const apiView = new ApiView(apiViewContainer, {
  onOpenSource: (relativePath, line) => {
    vscode.postMessage({ type: 'file:open', relativePath, line });
  },
  onQuickPeek: (relativePath, _line) => {
    vscode.postMessage({ type: 'file:read', relativePath });
  },
  onJumpToCode: (relativePath) => {
    setVisualizerMode('code');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        canvas.focusNode(relativePath);
        canvas.setSelectedPath(relativePath);
      });
    });
  },
  onJumpToDbTable: (table) => {
    setVisualizerMode('db');
    requestAnimationFrame(() => erdView.focusTableByName(table));
  },
  onRescan: () => {
    vscode.postMessage({ type: 'api:scan' });
  },
  onRequestBlastRadius: (endpointId) => {
    vscode.postMessage({ type: 'api:blastRadius', endpointId });
  },
  onRequestDiff: (baseRef) => {
    vscode.postMessage({ type: 'pr:overlay', baseRef });
  },
  onSaveNote: (endpointId, note) => {
    vscode.postMessage({ type: 'api:noteSet', endpointId, note });
  },
  onSaveView: (name, endpointIds, positions) => {
    vscode.postMessage({ type: 'api:saveView', name, endpointIds, positions });
  },
  onDeleteView: (name) => {
    vscode.postMessage({ type: 'api:deleteView', name });
  },
  onRunRequest: (req) => {
    vscode.postMessage({ type: 'api:runRequest', ...req });
  },
  onSaveSnapshot: (snap) => {
    vscode.postMessage({ type: 'api:saveSnapshot', ...snap });
  },
  onDiffSnapshot: (req) => {
    vscode.postMessage({ type: 'api:diffSnapshot', ...req });
  },
  onExport: (format, endpointId) => {
    vscode.postMessage({ type: 'api:export', format, endpointId });
  },
  onExportFile: (defaultName, content) => {
    vscode.postMessage({ type: 'db:exportFile', defaultName, content });
  },
  onCopyText: (text, label) => {
    void navigator.clipboard.writeText(text).then(
      () => showToast(`Copied ${label} to clipboard`, 'info', 2200),
      () => showToast(`Could not copy ${label}`, 'error')
    );
  },
});

function setVisualizerMode(mode: VisualizerMode): void {
  currentMode = mode;
  document.body.classList.toggle('mode-db', mode === 'db');
  document.body.classList.toggle('mode-api', mode === 'api');
  dbViewContainer.classList.toggle('hidden', mode !== 'db');
  apiViewContainer.classList.toggle('hidden', mode !== 'api');
  modeLabel.textContent = mode === 'db' ? 'DB' : mode === 'api' ? 'API' : 'Code';
  modePopover.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  searchInput.placeholder =
    mode === 'db' ? 'Search tables' : mode === 'api' ? 'Search endpoints' : 'Search';
  closeAllPopovers();
  if (mode === 'db' && !dbLoadedOnce) {
    dbLoadedOnce = true;
    vscode.postMessage({ type: 'db:scan' });
  }
  if (mode === 'api' && !apiLoadedOnce) {
    apiLoadedOnce = true;
    vscode.postMessage({ type: 'api:scan' });
  }
  updateModeSwitcherVisibility();
  if (mode === 'db') {
    erdView.setSearchQuery(searchInput.value);
    requestAnimationFrame(() => erdView.fitToView());
  } else if (mode === 'api') {
    apiView.setSearchQuery(searchInput.value);
  }
  refreshLegendAndHelp();
}

modePopover.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const raw = btn.dataset.mode;
    const next: VisualizerMode = raw === 'db' ? 'db' : raw === 'api' ? 'api' : 'code';
    setVisualizerMode(next);
  });
});

searchInput.addEventListener('input', () => {
  searchMatchIndex = 0;
  if (searchDebounceTimer !== null) {
    window.clearTimeout(searchDebounceTimer);
  }
  searchDebounceTimer = window.setTimeout(() => {
    searchDebounceTimer = null;
    if (currentMode === 'db') {
      erdView.setSearchQuery(searchInput.value);
      return;
    }
    if (currentMode === 'api') {
      apiView.setSearchQuery(searchInput.value);
      return;
    }
    canvas.setSearchQuery(searchInput.value);
    updateSearchUI();
  }, 120);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (currentMode === 'db') {
      erdView.focusFirstMatch();
      return;
    }
    if (currentMode === 'api') {
      apiView.focusFirstMatch();
      return;
    }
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
    canvas.clearTrace();
    hideTracePanel();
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

  const header = document.createElement('div');
  header.className = 'insp-header';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'insp-title-wrap';
  const title = document.createElement('div');
  title.className = 'insp-filename';
  title.textContent = `Trace Flow · ${trace.steps.length} files`;
  const sub = document.createElement('div');
  sub.className = 'insp-path';
  sub.textContent = trace.truncated && trace.totalReachable
    ? `${trace.originPath} (${trace.steps.length} of ${trace.totalReachable})`
    : trace.originPath;
  titleWrap.append(title, sub);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'insp-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Clear trace (Esc)';
  closeBtn.setAttribute('aria-label', 'Clear trace');
  closeBtn.addEventListener('click', () => {
    lastTracePaths = [];
    canvas.clearTrace();
    hideTracePanel();
  });
  header.append(titleWrap, closeBtn);

  const actions = document.createElement('div');
  actions.className = 'insp-actions trace-actions-wrap';
  const contextBtn = document.createElement('button');
  contextBtn.type = 'button';
  contextBtn.textContent = 'Context';
  contextBtn.title = 'Copy scoped Markdown context bundle for AI';
  contextBtn.addEventListener('click', () => {
    const md = generateScopedContextMarkdown();
    if (md) {
      copyTextWithToast(md, 'Scoped AI context');
    }
  });
  const tourBtn = document.createElement('button');
  tourBtn.type = 'button';
  tourBtn.textContent = 'Tour';
  tourBtn.title = 'Start guided onboarding tour with saved notes';
  tourBtn.addEventListener('click', () => startGuidedTour([...lastTracePaths]));
  const mermaidBtn = document.createElement('button');
  mermaidBtn.type = 'button';
  mermaidBtn.textContent = 'Mermaid';
  mermaidBtn.title = 'Copy trace as Mermaid flowchart';
  mermaidBtn.addEventListener('click', () => {
    const md = generateMermaidFromTrace();
    if (md) {
      copyTextWithToast(md, 'Mermaid diagram');
    }
  });
  const c4Btn = document.createElement('button');
  c4Btn.type = 'button';
  c4Btn.textContent = 'C4';
  c4Btn.title = 'Copy Structurizr DSL (C4) diagram';
  c4Btn.addEventListener('click', () => {
    const dsl = generateStructurizrDslFromTrace();
    if (dsl) {
      copyTextWithToast(dsl, 'Structurizr DSL (C4)');
    }
  });
  const saveFlowBtn = document.createElement('button');
  saveFlowBtn.type = 'button';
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
  actions.append(contextBtn, tourBtn, mermaidBtn, c4Btn, saveFlowBtn);

  const navActions = document.createElement('div');
  navActions.className = 'insp-actions';
  const prevStep = document.createElement('button');
  prevStep.type = 'button';
  prevStep.textContent = '‹ Prev';
  prevStep.title = 'Previous step ([)';
  const nextStep = document.createElement('button');
  nextStep.type = 'button';
  nextStep.textContent = 'Next ›';
  nextStep.title = 'Next step (])';
  const fitBtn = document.createElement('button');
  fitBtn.type = 'button';
  fitBtn.textContent = 'Fit';
  fitBtn.title = 'Fit trace in view';
  fitBtn.addEventListener('click', () => canvas.fitPaths(paths));
  navActions.append(prevStep, nextStep, fitBtn);

  const body = document.createElement('div');
  body.className = 'insp-body trace-steps';

  if (trace.matchedRoute) {
    const routeBadge = document.createElement('div');
    routeBadge.className = 'trace-summary trace-route-badge';
    routeBadge.textContent = `${trace.matchedRoute.method} ${trace.matchedRoute.rawPath}`;
    routeBadge.title = `${trace.matchedRoute.framework} · ${trace.matchedRoute.handlerName} (${trace.matchedRoute.filePath}:${trace.matchedRoute.line})`;
    body.appendChild(routeBadge);
  }

  const stepButtons: HTMLButtonElement[] = [];
  const selectStep = (idx: number) => {
    lastTraceStepIdx = idx;
    stepButtons.forEach((b, i) => b.classList.toggle('active', i === idx));
    const p = lastTracePaths[idx];
    canvas.setSelectedPath(p);
    canvas.focusNode(p);
  };
  prevStep.addEventListener('click', () => {
    selectStep((lastTraceStepIdx - 1 + lastTracePaths.length) % lastTracePaths.length);
  });
  nextStep.addEventListener('click', () => {
    selectStep((lastTraceStepIdx + 1) % lastTracePaths.length);
  });

  trace.steps.forEach((step, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      step.edgeKind === 'routeCall' ? 'trace-step-row route-step' : 'trace-step-row';
    if (idx === 0) {
      btn.classList.add('active');
    }
    const idxEl = document.createElement('span');
    idxEl.className = 'trace-step-index';
    idxEl.textContent = String(idx + 1);
    const mainEl = document.createElement('span');
    mainEl.className = 'trace-step-main';
    const nameEl = document.createElement('span');
    nameEl.className = 'trace-step-name';
    nameEl.textContent = shortDisambiguatedLabel(step.filePath, paths);
    const metaEl = document.createElement('span');
    metaEl.className = 'trace-step-meta';
    metaEl.textContent =
      step.edgeKind === 'routeCall' && step.detail
        ? `${step.role} · ${step.detail}`
        : step.role;
    mainEl.append(nameEl, metaEl);
    btn.append(idxEl, mainEl);
    btn.title = `${step.filePath} (${step.role}) — click to focus, double-click to open`;
    btn.addEventListener('click', () => selectStep(idx));
    btn.addEventListener('dblclick', () => openNodeInNativeEditor(step.filePath, step.line));
    stepButtons.push(btn);
    body.appendChild(btn);
  });

  traceBar.append(header, actions, navActions, body);
  showTracePanel();
}

function renderBlastBar(blast: BlastRadiusResult): void {
  traceBar.innerHTML = '';
  if (blast.steps.length <= 1) {
    lastTracePaths = [];
    canvas.clearTrace();
    hideTracePanel();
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

  const header = document.createElement('div');
  header.className = 'insp-header';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'insp-title-wrap';
  const title = document.createElement('div');
  title.className = 'insp-filename';
  title.textContent = `Blast Radius · ${blast.summary.totalFiles} files`;
  const sub = document.createElement('div');
  sub.className = 'insp-path';
  const shownCallers = Math.max(0, blast.steps.length - 1);
  sub.textContent =
    blast.truncated && blast.totalReachable
      ? `${shownCallers} shown · ${blast.summary.routes} routes · ${blast.summary.uiComponents} UI`
      : `${blast.summary.routes} routes · ${blast.summary.uiComponents} UI`;
  titleWrap.append(title, sub);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'insp-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Clear blast radius (Esc)';
  closeBtn.setAttribute('aria-label', 'Clear blast radius');
  closeBtn.addEventListener('click', () => {
    lastTracePaths = [];
    canvas.clearTrace();
    hideTracePanel();
  });
  header.append(titleWrap, closeBtn);

  const actions = document.createElement('div');
  actions.className = 'insp-actions trace-actions-wrap';
  const contextBtn = document.createElement('button');
  contextBtn.type = 'button';
  contextBtn.textContent = 'Context';
  contextBtn.title = 'Copy scoped Markdown context bundle for AI';
  contextBtn.addEventListener('click', () => {
    const md = generateScopedContextMarkdown();
    if (md) {
      copyTextWithToast(md, 'Scoped AI context');
    }
  });
  const mermaidBtn = document.createElement('button');
  mermaidBtn.type = 'button';
  mermaidBtn.textContent = 'Mermaid';
  mermaidBtn.title = 'Copy blast radius as Mermaid flowchart';
  mermaidBtn.addEventListener('click', () => {
    const md = generateMermaidFromTrace();
    if (md) {
      copyTextWithToast(md, 'Mermaid diagram');
    }
  });
  const saveBlastBtn = document.createElement('button');
  saveBlastBtn.type = 'button';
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
  actions.append(contextBtn, mermaidBtn, saveBlastBtn);

  const navActions = document.createElement('div');
  navActions.className = 'insp-actions';
  const prevStep = document.createElement('button');
  prevStep.type = 'button';
  prevStep.textContent = '‹ Prev';
  prevStep.title = 'Previous step ([)';
  const nextStep = document.createElement('button');
  nextStep.type = 'button';
  nextStep.textContent = 'Next ›';
  nextStep.title = 'Next step (])';
  const fitBtn = document.createElement('button');
  fitBtn.type = 'button';
  fitBtn.textContent = 'Fit';
  fitBtn.title = 'Fit blast radius in view';
  fitBtn.addEventListener('click', () => canvas.fitPaths(paths));
  navActions.append(prevStep, nextStep, fitBtn);

  const body = document.createElement('div');
  body.className = 'insp-body trace-steps';
  const stepButtons: HTMLButtonElement[] = [];
  const selectStep = (idx: number) => {
    lastTraceStepIdx = idx;
    stepButtons.forEach((b, i) => b.classList.toggle('active', i === idx));
    const p = lastTracePaths[idx];
    canvas.setSelectedPath(p);
    canvas.focusNode(p);
  };
  prevStep.addEventListener('click', () => {
    selectStep((lastTraceStepIdx - 1 + lastTracePaths.length) % lastTracePaths.length);
  });
  nextStep.addEventListener('click', () => {
    selectStep((lastTraceStepIdx + 1) % lastTracePaths.length);
  });

  blast.steps.forEach((step, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'trace-step-row impact-step';
    if (idx === 0) {
      btn.classList.add('active');
    }
    const idxEl = document.createElement('span');
    idxEl.className = 'trace-step-index';
    idxEl.textContent = String(idx + 1);
    const mainEl = document.createElement('span');
    mainEl.className = 'trace-step-main';
    const nameEl = document.createElement('span');
    nameEl.className = 'trace-step-name';
    nameEl.textContent = shortDisambiguatedLabel(step.filePath, paths);
    const metaEl = document.createElement('span');
    metaEl.className = 'trace-step-meta';
    metaEl.textContent = step.role;
    mainEl.append(nameEl, metaEl);
    btn.append(idxEl, mainEl);
    btn.title = `${step.filePath} (${step.role}) — click to focus, double-click to open`;
    btn.addEventListener('click', () => selectStep(idx));
    btn.addEventListener('dblclick', () => openNodeInNativeEditor(step.filePath, step.line));
    stepButtons.push(btn);
    body.appendChild(btn);
  });

  traceBar.append(header, actions, navActions, body);
  showTracePanel();
}

let explodeKeyController: ((e: KeyboardEvent) => void) | null = null;

function renderExplodeModal(res: ExplodeResult): void {
  explodeModal.innerHTML = '';

  const outgoingByKey = new Map<string, string[]>();
  const incomingByName = new Map<string, string[]>();
  const symKey = (s: { name: string; startLine: number }) => `${s.name}:${s.startLine}`;

  for (const sym of res.symbols) {
    const outs = Array.from(
      new Set(
        res.edges
          .filter((e) =>
            e.fromLine && e.fromLine > 0
              ? e.fromLine === sym.startLine
              : e.fromSymbol === sym.name
          )
          .map((e) => e.toSymbol)
          .filter((name) => name !== sym.name)
      )
    );
    outgoingByKey.set(symKey(sym), outs);
    for (const callee of outs) {
      const list = incomingByName.get(callee);
      if (list) {
        if (!list.includes(sym.name)) {
          list.push(sym.name);
        }
      } else {
        incomingByName.set(callee, [sym.name]);
      }
    }
  }

  const getCallsOut = (sym: (typeof res.symbols)[number]) => outgoingByKey.get(symKey(sym)) ?? [];
  const getCallersIn = (sym: (typeof res.symbols)[number]) => incomingByName.get(sym.name) ?? [];
  const degree = (sym: (typeof res.symbols)[number]) =>
    getCallsOut(sym).length + getCallersIn(sym).length;

  const groupBucket = (kind: string): string => {
    const k = kind.toLowerCase();
    if (k === 'function' || k === 'method' || k === 'arrow' || k === 'fn') {
      return 'Functions';
    }
    if (k === 'interface' || k === 'type' || k === 'enum' || k === 'struct' || k === 'trait') {
      return 'Types & Interfaces';
    }
    if (k === 'class') {
      return 'Classes';
    }
    if (k === 'const' || k === 'variable' || k === 'let' || k === 'var' || k === 'static') {
      return 'Values & Constants';
    }
    return 'Other';
  };

  const bucketOrder = [
    'Functions',
    'Classes',
    'Types & Interfaces',
    'Values & Constants',
    'Other',
  ];

  // Modal state
  let query = '';
  let activeBucket = 'All';
  let exportedOnly = false;
  let viewMode: 'list' | 'calls' = 'list';
  let sortMode: 'line' | 'name' | 'degree' = 'line';
  let activeRowIdx = -1;
  const expandedCallers = new Set<string>();
  let rowElements: HTMLButtonElement[] = [];

  // Header
  const header = document.createElement('div');
  header.className = 'ex-header';

  const title = document.createElement('span');
  title.className = 'ex-title';
  const fileBase = res.filePath.split('/').pop() ?? res.filePath;
  title.textContent = `${fileBase} · ${res.symbols.length} symbols · ${res.edges.length} internal calls`;
  title.title = res.filePath;

  const headerActions = document.createElement('div');
  headerActions.className = 'ex-header-actions';

  const exportedNames = res.symbols.filter((s) => s.exported).map((s) => s.name);
  if (exportedNames.length > 0) {
    const copyExportsBtn = document.createElement('button');
    copyExportsBtn.type = 'button';
    copyExportsBtn.className = 'ex-btn';
    copyExportsBtn.textContent = `Copy exports (${exportedNames.length})`;
    copyExportsBtn.title = 'Copy all exported symbol names';
    copyExportsBtn.addEventListener('click', () => {
      copyTextWithToast(exportedNames.join('\n'), `${exportedNames.length} exports`);
    });
    headerActions.appendChild(copyExportsBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ex-btn';
  closeBtn.textContent = 'Close ×';
  const closeModal = () => {
    closeExplodeModal();
  };
  closeBtn.addEventListener('click', closeModal);
  headerActions.appendChild(closeBtn);
  header.append(title, headerActions);

  // Toolbar: Search, view toggle, sort, exported toggle, kind chips
  const toolbar = document.createElement('div');
  toolbar.className = 'ex-toolbar';

  const topRow = document.createElement('div');
  topRow.className = 'ex-toolbar-row';

  const searchInputEx = document.createElement('input');
  searchInputEx.type = 'search';
  searchInputEx.className = 'ex-search';
  searchInputEx.placeholder = 'Search symbols (/)';
  searchInputEx.autocomplete = 'off';
  searchInputEx.addEventListener('input', () => {
    query = searchInputEx.value.trim().toLowerCase();
    activeRowIdx = -1;
    renderRows();
  });

  const viewToggle = document.createElement('div');
  viewToggle.className = 'ex-seg';
  const listBtn = document.createElement('button');
  listBtn.type = 'button';
  listBtn.className = 'active';
  listBtn.textContent = 'List';
  const callsBtn = document.createElement('button');
  callsBtn.type = 'button';
  callsBtn.textContent = 'Calls';
  const setView = (mode: 'list' | 'calls') => {
    viewMode = mode;
    listBtn.classList.toggle('active', mode === 'list');
    callsBtn.classList.toggle('active', mode === 'calls');
    activeRowIdx = -1;
    renderRows();
  };
  listBtn.addEventListener('click', () => setView('list'));
  callsBtn.addEventListener('click', () => setView('calls'));
  viewToggle.append(listBtn, callsBtn);

  const sortSelect = new CustomSelect({
    className: 'ex-sort',
    ariaLabel: 'Sort symbols',
    value: sortMode,
    options: [
      { value: 'line', label: 'Sort: Line' },
      { value: 'name', label: 'Sort: Name' },
      { value: 'degree', label: 'Sort: Most connected' },
    ],
  }).onChange((v) => {
    sortMode = v as 'line' | 'name' | 'degree';
    activeRowIdx = -1;
    renderRows();
  });

  const exportedToggle = document.createElement('button');
  exportedToggle.type = 'button';
  exportedToggle.className = 'ex-chip';
  exportedToggle.textContent = 'Exported only';
  exportedToggle.addEventListener('click', () => {
    exportedOnly = !exportedOnly;
    exportedToggle.classList.toggle('active', exportedOnly);
    activeRowIdx = -1;
    renderRows();
  });

  topRow.append(searchInputEx, viewToggle, sortSelect.el, exportedToggle);

  const chipsRow = document.createElement('div');
  chipsRow.className = 'ex-chips';
  const bucketCounts = new Map<string, number>();
  for (const sym of res.symbols) {
    const b = groupBucket(sym.kind);
    bucketCounts.set(b, (bucketCounts.get(b) ?? 0) + 1);
  }
  const availableBuckets = ['All', ...bucketOrder.filter((b) => (bucketCounts.get(b) ?? 0) > 0)];
  const chipBtns: HTMLButtonElement[] = [];
  for (const bucket of availableBuckets) {
    const count = bucket === 'All' ? res.symbols.length : (bucketCounts.get(bucket) ?? 0);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = bucket === 'All' ? 'ex-chip active' : 'ex-chip';
    chip.textContent = `${bucket} ${count}`;
    chip.addEventListener('click', () => {
      activeBucket = bucket;
      chipBtns.forEach((b) => b.classList.remove('active'));
      chip.classList.add('active');
      activeRowIdx = -1;
      renderRows();
    });
    chipBtns.push(chip);
    chipsRow.appendChild(chip);
  }

  toolbar.append(topRow, chipsRow);

  // Body
  const body = document.createElement('div');
  body.className = 'ex-body';

  const jumpToSymbol = (name: string) => {
    const targetRow = rowElements.find((r) => r.dataset.symName === name);
    if (!targetRow) {
      // Clear restrictive filters so the target becomes visible
      query = '';
      searchInputEx.value = '';
      activeBucket = 'All';
      exportedOnly = false;
      viewMode = 'list';
      listBtn.classList.add('active');
      callsBtn.classList.remove('active');
      exportedToggle.classList.remove('active');
      chipBtns.forEach((b, i) => b.classList.toggle('active', i === 0));
      renderRows();
    }
    const found = rowElements.find((r) => r.dataset.symName === name);
    if (found) {
      found.scrollIntoView({ behavior: 'smooth', block: 'center' });
      found.classList.remove('ex-flash');
      void found.offsetWidth;
      found.classList.add('ex-flash');
      activeRowIdx = rowElements.indexOf(found);
      rowElements.forEach((r, i) => r.classList.toggle('active', i === activeRowIdx));
    }
  };

  const sortSymbols = (list: typeof res.symbols) => {
    const copy = [...list];
    if (sortMode === 'name') {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sortMode === 'degree') {
      copy.sort((a, b) => degree(b) - degree(a) || a.startLine - b.startLine);
    } else {
      copy.sort((a, b) => a.startLine - b.startLine);
    }
    return copy;
  };

  const renderRows = () => {
    body.innerHTML = '';
    rowElements = [];

    const filtered = res.symbols.filter((sym) => {
      if (exportedOnly && !sym.exported) {
        return false;
      }
      if (activeBucket !== 'All' && groupBucket(sym.kind) !== activeBucket) {
        return false;
      }
      if (viewMode === 'calls' && degree(sym) === 0) {
        return false;
      }
      if (query) {
        const hay = `${sym.name} ${sym.kind} ${getCallsOut(sym).join(' ')} ${getCallersIn(sym).join(' ')}`.toLowerCase();
        if (!hay.includes(query)) {
          return false;
        }
      }
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ex-empty';
      empty.textContent =
        res.symbols.length === 0
          ? 'No exports extracted for this file.'
          : viewMode === 'calls'
            ? 'No internal call relationships match the current filter.'
            : 'No symbols match the current filter.';
      body.appendChild(empty);
      return;
    }

    const groups: Array<{ label: string; items: typeof res.symbols }> = [];
    if (sortMode === 'degree' || activeBucket !== 'All') {
      groups.push({
        label: activeBucket !== 'All' ? activeBucket : 'Most connected',
        items: sortSymbols(filtered),
      });
    } else {
      for (const bucket of bucketOrder) {
        const items = filtered.filter((s) => groupBucket(s.kind) === bucket);
        if (items.length > 0) {
          groups.push({ label: bucket, items: sortSymbols(items) });
        }
      }
    }

    for (const grp of groups) {
      const sec = document.createElement('div');
      sec.className = 'ex-group';

      const secHeader = document.createElement('div');
      secHeader.className = 'ex-group-title';
      secHeader.textContent = `${grp.label} (${grp.items.length})`;
      sec.appendChild(secHeader);

      for (const sym of grp.items) {
        const key = symKey(sym);
        const outs = getCallsOut(sym);
        const ins = getCallersIn(sym);

        const rowWrap = document.createElement('div');
        rowWrap.className = 'ex-row-wrap';

        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'ex-row';
        row.dataset.symName = sym.name;
        row.dataset.line = String(sym.startLine);

        const vis = document.createElement('span');
        vis.className = sym.exported ? 'ex-vis is-export' : 'ex-vis';
        vis.textContent = sym.exported ? 'export' : '';

        const nameEl = document.createElement('span');
        nameEl.className = 'ex-name';
        nameEl.textContent = sym.name;
        nameEl.title = `${sym.kind} ${sym.name} (L${sym.startLine})`;

        const lineEl = document.createElement('span');
        lineEl.className = 'ex-line';
        lineEl.textContent = `L${sym.startLine}`;

        const callsEl = document.createElement('span');
        callsEl.className = 'ex-calls';

        if (ins.length > 0) {
          const inBtn = document.createElement('button');
          inBtn.type = 'button';
          inBtn.className = expandedCallers.has(key)
            ? 'ex-call-chip is-in active'
            : 'ex-call-chip is-in';
          inBtn.textContent = `← ${ins.length} ${ins.length === 1 ? 'caller' : 'callers'}`;
          inBtn.title = `Click to ${expandedCallers.has(key) ? 'hide' : 'show'} callers`;
          inBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (expandedCallers.has(key)) {
              expandedCallers.delete(key);
            } else {
              expandedCallers.add(key);
            }
            renderRows();
          });
          callsEl.appendChild(inBtn);
        }

        for (const callee of outs.slice(0, 3)) {
          const outBtn = document.createElement('button');
          outBtn.type = 'button';
          outBtn.className = 'ex-call-chip is-out';
          outBtn.textContent = `→ ${callee}`;
          outBtn.title = `Jump to ${callee}`;
          outBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            jumpToSymbol(callee);
          });
          callsEl.appendChild(outBtn);
        }
        if (outs.length > 3) {
          const more = document.createElement('span');
          more.className = 'ex-call-more';
          more.textContent = `+${outs.length - 3}`;
          more.title = outs.join(', ');
          callsEl.appendChild(more);
        }

        const refsBtn = document.createElement('button');
        refsBtn.type = 'button';
        refsBtn.className = 'ex-refs-btn';
        refsBtn.textContent = 'Refs';
        refsBtn.title = 'Show cross-file LSP references on canvas';
        refsBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeModal();
          vscode.postMessage({
            type: 'lsp:symbolLinks',
            relativePath: res.filePath,
            line: sym.startLine,
            symbolName: sym.name,
          });
        });

        row.append(vis, nameEl, lineEl, callsEl, refsBtn);
        row.addEventListener('click', () => {
          closeModal();
          openNodeInNativeEditor(res.filePath, sym.startLine);
        });

        const rowIndex = rowElements.length;
        rowElements.push(row);
        if (rowIndex === activeRowIdx) {
          row.classList.add('active');
        }
        rowWrap.appendChild(row);

        // Expandable callers drawer
        if (expandedCallers.has(key) && ins.length > 0) {
          const drawer = document.createElement('div');
          drawer.className = 'ex-callers-drawer';
          const lbl = document.createElement('span');
          lbl.className = 'ex-callers-lbl';
          lbl.textContent = 'Called by:';
          drawer.appendChild(lbl);
          for (const caller of ins) {
            const cBtn = document.createElement('button');
            cBtn.type = 'button';
            cBtn.className = 'ex-call-chip is-in';
            cBtn.textContent = caller;
            cBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              jumpToSymbol(caller);
            });
            drawer.appendChild(cBtn);
          }
          rowWrap.appendChild(drawer);
        }

        sec.appendChild(rowWrap);
      }

      body.appendChild(sec);
    }
  };

  explodeKeyController = (e: KeyboardEvent) => {
    if (explodeModal.classList.contains('hidden')) {
      return;
    }
    if (e.key === '/' && document.activeElement !== searchInputEx) {
      e.preventDefault();
      searchInputEx.focus();
      searchInputEx.select();
      return;
    }
    if (e.key === 'ArrowDown' && rowElements.length > 0) {
      e.preventDefault();
      activeRowIdx = (activeRowIdx + 1) % rowElements.length;
      rowElements.forEach((r, i) => r.classList.toggle('active', i === activeRowIdx));
      rowElements[activeRowIdx].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'ArrowUp' && rowElements.length > 0) {
      e.preventDefault();
      activeRowIdx = (activeRowIdx - 1 + rowElements.length) % rowElements.length;
      rowElements.forEach((r, i) => r.classList.toggle('active', i === activeRowIdx));
      rowElements[activeRowIdx].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Enter' && activeRowIdx >= 0 && rowElements[activeRowIdx]) {
      e.preventDefault();
      const line = Number(rowElements[activeRowIdx].dataset.line || '1');
      closeModal();
      openNodeInNativeEditor(res.filePath, line);
    }
  };

  renderRows();
  explodeModal.append(header, toolbar, body);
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

let diffKeyController: ((e: KeyboardEvent) => void) | null = null;
let historyKeyController: ((e: KeyboardEvent) => void) | null = null;

function parseCommitType(subject: string): { type: string; scope: string; rest: string } | null {
  const m = subject.match(/^([a-zA-Z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/);
  if (!m) {
    return null;
  }
  return { type: m[1].toLowerCase(), scope: m[2] ?? '', rest: m[3] };
}

function relativeDateBucket(rel: string): string {
  const s = rel.toLowerCase();
  if (
    s.includes('second') ||
    s.includes('minute') ||
    s.includes('hour') ||
    s.includes('today') ||
    s === '1 day ago' ||
    s.includes('yesterday')
  ) {
    return 'Recent';
  }
  if (s.includes('day')) {
    return 'This week';
  }
  if (s.includes('week')) {
    return 'Earlier this month';
  }
  if (s.includes('month')) {
    return 'Last months';
  }
  return 'Older';
}

function renderCommitsModal(relativePath: string | null, commits: GitCommitSummary[]): void {
  lastCommitsContext = { relativePath, commits };
  // Ensure the full diff modal is closed when viewing the commits list in the right-side panel
  closeDiffModal();
  traceBar.innerHTML = '';

  const authors = Array.from(new Set(commits.map((c) => c.author))).sort();
  const typeCounts = new Map<string, number>();
  for (const c of commits) {
    const parsed = parseCommitType(c.subject);
    const key = parsed ? parsed.type : 'other';
    typeCounts.set(key, (typeCounts.get(key) ?? 0) + 1);
  }
  const availableTypes = ['all', ...Array.from(typeCounts.keys()).sort()];

  let query = '';
  let activeType = 'all';
  let activeAuthor = 'all';
  let activeRowIdx = -1;
  let visibleCommits: GitCommitSummary[] = [];
  let rowElements: HTMLButtonElement[] = [];

  // Panel Header (matches Trace / Blast / Inspector styling)
  const header = document.createElement('div');
  header.className = 'insp-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'insp-title-wrap';
  const title = document.createElement('div');
  title.className = 'insp-filename';
  const baseName = relativePath ? (relativePath.split('/').pop() ?? relativePath) : 'Recent commits';
  title.textContent = `History · ${commits.length}`;
  const sub = document.createElement('div');
  sub.className = 'insp-path';
  sub.textContent = relativePath ?? baseName;
  titleWrap.append(title, sub);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'insp-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Close History (Esc)';
  closeBtn.setAttribute('aria-label', 'Close History');
  closeBtn.addEventListener('click', () => {
    historyKeyController = null;
    hideTracePanel();
  });
  header.append(titleWrap, closeBtn);

  // Actions row
  const actions = document.createElement('div');
  actions.className = 'insp-actions trace-actions-wrap';
  if (commits.length > 0) {
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy changelog';
    copyBtn.title = 'Copy visible commits as Markdown bullet list';
    copyBtn.addEventListener('click', () => {
      const md = visibleCommits
        .map((c) => `- \`${c.shortHash}\` ${c.subject} (${c.author}, ${c.relativeDate})`)
        .join('\n');
      if (md) {
        copyTextWithToast(md, `${visibleCommits.length} commits`);
      }
    });
    actions.appendChild(copyBtn);
  }

  // Compact toolbar for 320px side panel
  const toolbar = document.createElement('div');
  toolbar.className = 'hist-toolbar';

  const searchInputHist = document.createElement('input');
  searchInputHist.type = 'search';
  searchInputHist.className = 'ex-search hist-search';
  searchInputHist.placeholder = 'Search commits (/)';
  searchInputHist.autocomplete = 'off';
  searchInputHist.addEventListener('input', () => {
    query = searchInputHist.value.trim().toLowerCase();
    activeRowIdx = -1;
    renderList();
  });
  toolbar.appendChild(searchInputHist);

  if (authors.length > 1) {
    const authorSel = new CustomSelect({
      className: 'ex-sort hist-author',
      ariaLabel: 'Filter by author',
      value: 'all',
      options: [
        { value: 'all', label: `All authors (${authors.length})` },
        ...authors.map((a) => ({ value: a, label: a })),
      ],
    }).onChange((v) => {
      activeAuthor = v;
      activeRowIdx = -1;
      renderList();
    });
    toolbar.appendChild(authorSel.el);
  }

  if (availableTypes.length > 2) {
    const chipsRow = document.createElement('div');
    chipsRow.className = 'ex-chips';
    const chipBtns: HTMLButtonElement[] = [];
    for (const t of availableTypes) {
      const count = t === 'all' ? commits.length : (typeCounts.get(t) ?? 0);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = t === 'all' ? 'ex-chip active' : 'ex-chip';
      chip.textContent = t === 'all' ? `All ${count}` : `${t} ${count}`;
      chip.addEventListener('click', () => {
        activeType = t;
        chipBtns.forEach((b) => b.classList.remove('active'));
        chip.classList.add('active');
        activeRowIdx = -1;
        renderList();
      });
      chipBtns.push(chip);
      chipsRow.appendChild(chip);
    }
    toolbar.appendChild(chipsRow);
  }

  // Body
  const list = document.createElement('div');
  list.className = 'insp-body trace-steps hist-body';

  const openDiff = (hash: string, scopeToFile: boolean) => {
    vscode.postMessage({
      type: 'git:diff',
      ref: hash,
      relativePath: scopeToFile ? (relativePath ?? undefined) : undefined,
    });
  };

  const bucketOrder = ['Recent', 'This week', 'Earlier this month', 'Last months', 'Older'];

  const renderList = () => {
    list.innerHTML = '';
    rowElements = [];

    visibleCommits = commits.filter((c) => {
      if (activeAuthor !== 'all' && c.author !== activeAuthor) {
        return false;
      }
      if (activeType !== 'all') {
        const parsed = parseCommitType(c.subject);
        const key = parsed ? parsed.type : 'other';
        if (key !== activeType) {
          return false;
        }
      }
      if (query) {
        const hay = `${c.subject} ${c.author} ${c.shortHash} ${c.hash}`.toLowerCase();
        if (!hay.includes(query)) {
          return false;
        }
      }
      return true;
    });

    if (visibleCommits.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ex-empty';
      empty.textContent =
        commits.length === 0
          ? 'No git commits found.'
          : 'No commits match the current filter.';
      list.appendChild(empty);
      return;
    }

    const grouped = new Map<string, GitCommitSummary[]>();
    for (const c of visibleCommits) {
      const b = relativeDateBucket(c.relativeDate);
      const arr = grouped.get(b);
      if (arr) {
        arr.push(c);
      } else {
        grouped.set(b, [c]);
      }
    }

    for (const bucket of bucketOrder) {
      const items = grouped.get(bucket);
      if (!items || items.length === 0) {
        continue;
      }

      const sec = document.createElement('div');
      sec.className = 'ex-group';
      const secTitle = document.createElement('div');
      secTitle.className = 'ex-group-title';
      secTitle.textContent = `${bucket} (${items.length})`;
      sec.appendChild(secTitle);

      for (const c of items) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'commit-row hist-commit-row';
        row.dataset.hash = c.hash;

        const top = document.createElement('div');
        top.className = 'hist-commit-top';

        const parsed = parseCommitType(c.subject);
        if (parsed) {
          const badge = document.createElement('span');
          badge.className = `commit-type-badge type-${parsed.type}`;
          badge.textContent = parsed.scope ? `${parsed.type}(${parsed.scope})` : parsed.type;
          top.appendChild(badge);
          const subj = document.createElement('span');
          subj.className = 'commit-subject hist-commit-subject';
          subj.textContent = parsed.rest;
          subj.title = c.subject;
          top.appendChild(subj);
        } else {
          const subj = document.createElement('span');
          subj.className = 'commit-subject hist-commit-subject';
          subj.textContent = c.subject;
          subj.title = c.subject;
          top.appendChild(subj);
        }

        const bottom = document.createElement('div');
        bottom.className = 'hist-commit-bottom';

        const meta = document.createElement('span');
        meta.className = 'commit-meta hist-commit-meta';
        meta.textContent = `${c.shortHash} · ${c.author} · ${c.relativeDate}`;

        const rowActions = document.createElement('span');
        rowActions.className = 'commit-hover-actions';

        if (relativePath) {
          const fullBtn = document.createElement('button');
          fullBtn.type = 'button';
          fullBtn.className = 'ex-call-chip';
          fullBtn.textContent = 'Full';
          fullBtn.title = 'View all files changed in this commit';
          fullBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openDiff(c.hash, false);
          });
          rowActions.appendChild(fullBtn);
        }

        const copyHashBtn = document.createElement('button');
        copyHashBtn.type = 'button';
        copyHashBtn.className = 'ex-call-chip';
        copyHashBtn.textContent = 'Copy';
        copyHashBtn.title = `Copy hash ${c.shortHash}`;
        copyHashBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          copyTextWithToast(c.shortHash, 'commit hash');
        });
        rowActions.appendChild(copyHashBtn);

        bottom.append(meta, rowActions);
        row.append(top, bottom);
        row.addEventListener('click', () => openDiff(c.hash, true));

        rowElements.push(row);
        sec.appendChild(row);
      }

      list.appendChild(sec);
    }
  };

  historyKeyController = (e: KeyboardEvent) => {
    if (traceBar.classList.contains('hidden') || !diffModal.classList.contains('hidden')) {
      return;
    }
    if (e.key === '/' && document.activeElement !== searchInputHist) {
      e.preventDefault();
      searchInputHist.focus();
      searchInputHist.select();
      return;
    }
    if (e.key === 'ArrowDown' && rowElements.length > 0) {
      e.preventDefault();
      activeRowIdx = (activeRowIdx + 1) % rowElements.length;
      rowElements.forEach((r, i) => r.classList.toggle('active', i === activeRowIdx));
      rowElements[activeRowIdx].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'ArrowUp' && rowElements.length > 0) {
      e.preventDefault();
      activeRowIdx = (activeRowIdx - 1 + rowElements.length) % rowElements.length;
      rowElements.forEach((r, i) => r.classList.toggle('active', i === activeRowIdx));
      rowElements[activeRowIdx].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Enter' && activeRowIdx >= 0 && rowElements[activeRowIdx]) {
      e.preventDefault();
      const hash = rowElements[activeRowIdx].dataset.hash;
      if (hash) {
        openDiff(hash, true);
      }
    }
  };

  renderList();
  traceBar.append(header);
  if (actions.childElementCount > 0) {
    traceBar.append(actions);
  }
  traceBar.append(toolbar, list);
  showTracePanel();
}

function renderDiffModal(res: GitDiffResult): void {
  diffKeyController = null;
  diffModal.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'ex-header';
  const left = document.createElement('div');
  left.className = 'ex-header-actions';
  if (lastCommitsContext) {
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'ex-btn';
    backBtn.textContent = '← Commits';
    backBtn.addEventListener('click', () => {
      if (lastCommitsContext) {
        renderCommitsModal(lastCommitsContext.relativePath, lastCommitsContext.commits);
      }
    });
    left.appendChild(backBtn);
  }

  let adds = 0;
  let dels = 0;
  const diffLines = res.diffText ? res.diffText.split('\n').slice(0, 1200) : [];
  for (const line of diffLines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      adds++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      dels++;
    }
  }

  const title = document.createElement('span');
  title.className = 'ex-title';
  const statText = adds > 0 || dels > 0 ? ` · +${adds} / -${dels}` : '';
  title.textContent = res.truncated
    ? `${res.label} · ${res.files.length} files${statText} (truncated at 1200/${res.totalLines ?? 0} lines)`
    : `${res.label} · ${res.files.length} files${statText}`;
  left.appendChild(title);

  const actions = document.createElement('div');
  actions.className = 'ex-header-actions';
  if (res.files.length > 0) {
    const spotBtn = document.createElement('button');
    spotBtn.type = 'button';
    spotBtn.className = 'ex-btn';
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
  closeBtn.type = 'button';
  closeBtn.className = 'ex-btn';
  closeBtn.textContent = 'Close ×';
  closeBtn.addEventListener('click', () => closeDiffModal());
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
      const preserveCamera = !wasInitialLoad;
      isInitialGraphLoad = false;
      isPendingRescan = false;
      currentNodes = nodes;
      currentNodesByPath = new Map(nodes.map((n) => [n.file.relativePath, n]));
      currentRoutes = routes;
      currentEdges = edges;
      lastHealthScore = typeof stats.healthScore === 'number' ? stats.healthScore : null;
      const savedCollapsed = Array.isArray(persistedState.collapsedFolders)
        ? (persistedState.collapsedFolders as string[]).filter((s) => typeof s === 'string')
        : null;
      if (wasInitialLoad && savedCollapsed) {
        canvas.setCollapsedFolders(savedCollapsed);
      }
      if (wasInitialLoad && nodes.length > 35 && !preserveCamera) {
        layoutButtons.forEach((b) => b.classList.toggle('active', b.dataset.layout === 'groups'));
        if (!savedCollapsed) {
          canvas.collapseTopLevelFolders(nodes);
        }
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
      renderFrameworkBadges(msg.payload.frameworks ?? []);
      renderLanguageChips(nodes);
      renderHealthPills();
      updateSearchUI();
      if (selectedInspectPath) {
        renderInspector(selectedInspectPath);
      }
      if (wasInitialLoad && !dbLoadedOnce) {
        dbLoadedOnce = true;
        vscode.postMessage({ type: 'db:scan' });
      }
      break;
    }
    case 'db:schemaResult': {
      dbLoadedOnce = true;
      hasDbSchema = (msg.payload.tables?.length ?? 0) > 0;
      updateModeSwitcherVisibility();
      btnRescan.classList.remove('spinning');
      btnRescan.textContent = 'Rescan';
      btnRescan.title = 'Rescan workspace';
      erdView.setSchema(msg.payload);
      break;
    }
    case 'api:catalogResult': {
      hasApiCatalog = (msg.payload.endpoints?.length ?? 0) > 0 || (msg.payload.unmatchedCalls?.length ?? 0) > 0;
      updateModeSwitcherVisibility();
      btnRescan.classList.remove('spinning');
      btnRescan.textContent = 'Rescan';
      btnRescan.title = 'Rescan workspace';
      apiView.setCatalog(msg.payload);
      break;
    }
    case 'api:blastRadiusResult': {
      apiView.setBlastRadius(msg.payload);
      break;
    }
    case 'api:runResponse': {
      apiView.setRunResponse(msg.payload);
      break;
    }
    case 'api:snapshotSaved': {
      apiView.markSnapshotSaved(msg.payload.endpointId);
      showToast('Saved golden API snapshot', 'info', 2200);
      break;
    }
    case 'api:snapshotDiffResult': {
      apiView.setSnapshotDiff(msg.payload);
      break;
    }
    case 'db:timelineResult': {
      erdView.setTimeline(msg.payload);
      break;
    }
    case 'db:diffResult': {
      erdView.setSchemaDiff(msg.payload);
      break;
    }
    case 'db:codeUsagesResult': {
      erdView.setCodeUsages(msg.payload.table, msg.payload.usages);
      break;
    }
    case 'db:blastRadiusResult': {
      erdView.setBlastRadius(msg.payload);
      break;
    }
    case 'db:queryEvent': {
      erdView.recordQueryEvent(msg.payload);
      break;
    }
    case 'db:nPlusOneAlert': {
      erdView.recordNPlusOne(msg.payload);
      showToast(`N+1 detected on ${msg.payload.table} (${msg.payload.count}x SELECTs)`, 'info', 4000);
      break;
    }
    case 'db:focusTable': {
      setVisualizerMode('db');
      requestAnimationFrame(() => erdView.focusTableByName(msg.payload.table));
      break;
    }
    case 'db:liveResult': {
      erdView.setLiveResult(msg.payload);
      if (msg.payload?.error) {
        showToast(msg.payload.error, 'error');
      } else if (msg.payload) {
        if (msg.payload.tables.length > 0) {
          hasDbSchema = true;
          updateModeSwitcherVisibility();
        }
        showToast(`Connected live ${msg.payload.dialect} (${msg.payload.tables.length} tables, ${msg.payload.drift.length} drift)`, 'info', 3600);
      }
      break;
    }
    case 'db:livePreviewResult': {
      erdView.showLivePreview(msg.payload);
      break;
    }
    case 'file:content': {
      editors.openExpanded(msg.payload);
      break;
    }
    case 'live:diffs': {
      canvas.setChangedLinesBatch(msg.payload);
      break;
    }
    case 'live:edit': {
      const { relativePath, addedLines, removedLines, source, content, changedLines, diffRows } = msg.payload;
      pushReplayEntry({ label: `${source === 'disk' ? 'AI edit' : 'Edit'} ${relativePath.split('/').pop() ?? relativePath}`, filePath: relativePath });
      livePillTargetPath = relativePath;
      canvas.markLiveEdit(relativePath, addedLines, removedLines, content, changedLines, diffRows);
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
      erdView.setMetadata(msg.payload.dbNotes ?? {}, msg.payload.dbViews ?? []);
      apiView.setMetadata(msg.payload.apiNotes ?? {}, msg.payload.apiViews ?? []);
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
      apiView.setDiffOverlay(pr.baseRef, pr.files);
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
      rootSelect.setOptions(roots.map((r) => ({ value: r.path, label: r.name })));
      rootSelect.setValue(activeRoot, true);
      rootSelect.el.classList.toggle('hidden', roots.length <= 1);
      break;
    }
    case 'config:sync': {
      toggleHidden.checked = msg.payload.includeHidden;
      break;
    }
    case 'file:saved': {
      editors.markSaved(msg.payload.relativePath);
      apiView.markStale(`saved ${msg.payload.relativePath.split('/').pop()}`);
      break;
    }
    case 'graph:stale': {
      btnRescan.classList.add('stale');
      btnRescan.title = `Workspace changed (${msg.payload.reason}: ${msg.payload.relativePath}) — click to Rescan`;
      apiView.markStale(msg.payload.reason);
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
    case 'canvas:visibility': {
      canvas.setHostVisible(msg.payload.visible);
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

function rankPaletteItems(base: PaletteItem[], q: string): PaletteItem[] {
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

function buildPaletteItems(query: string): PaletteItem[] {
  const q = query.trim().toLowerCase();
  if (currentMode === 'api') {
    const apiBase: PaletteItem[] = [
      { label: 'Switch to Code view', meta: 'Mode', run: () => setVisualizerMode('code') },
      { label: 'Switch to DB view', meta: 'Mode', run: () => setVisualizerMode('db') },
      ...apiView.getPaletteItems().map((it) => ({ label: it.label, meta: it.detail, run: it.action })),
      { label: 'Open settings', meta: 'Prefs', run: () => openSettingsModal() },
    ];
    return q
      ? apiBase.filter((it) => `${it.label} ${it.meta}`.toLowerCase().includes(q))
      : apiBase;
  }
  if (currentMode === 'db') {
    const dbBase: PaletteItem[] = [
      { label: 'Switch to Code view', meta: 'Mode', run: () => setVisualizerMode('code') },
      { label: 'Switch to API view', meta: 'Mode', run: () => setVisualizerMode('api') },
      ...erdView.getPaletteItems(),
      { label: 'Open settings', meta: 'Prefs', run: () => openSettingsModal() },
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
    return rankPaletteItems(dbBase, q);
  }
  const base: PaletteItem[] = [
    { label: 'Switch to DB view', meta: 'Mode', run: () => setVisualizerMode('db') },
    { label: 'Fit all files in view', meta: '0', run: () => canvas.fitToView() },
    { label: 'Rescan workspace', meta: 'Action', run: () => triggerRescan() },
    { label: 'Layout: Flow layers', meta: 'Layout', run: () => switchLayout('flow') },
    { label: 'Layout: Groups by folder', meta: 'Layout', run: () => switchLayout('groups') },
    {
      label: 'Groups: Collapse all folders',
      meta: 'Groups',
      run: () => {
        switchLayout('groups');
        canvas.collapseAllFolders();
      },
    },
    {
      label: 'Groups: Expand all folders',
      meta: 'Groups',
      run: () => {
        switchLayout('groups');
        canvas.expandAllFolders();
      },
    },
    { label: 'Layout: Auto islands', meta: 'Layout', run: () => switchLayout('auto') },
    { label: 'Layout: Tree map (by size)', meta: 'Layout', run: () => switchLayout('treemap') },
    { label: 'View working tree diff', meta: 'Git', run: () => vscode.postMessage({ type: 'git:diff' }) },
    { label: 'View branch diff vs main', meta: 'Git', run: () => vscode.postMessage({ type: 'git:diff', ref: 'branch' }) },
    { label: 'Browse recent commits', meta: 'Git', run: () => vscode.postMessage({ type: 'git:commits' }) },
    { label: 'Toggle dependency edges', meta: 'Overlay', run: () => setEdgesEnabled(!edgesEnabled) },
    { label: 'Toggle churn heatmap', meta: 'Overlay', run: () => toggleHeatmap.toggle() },
    { label: 'Toggle fold all cards', meta: 'Overlay', run: () => toggleFold.toggle() },
    { label: 'Toggle symbol outlines (lenses)', meta: 'Overlay', run: () => settingLenses.toggle() },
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
    { label: 'Toggle configs & tests', meta: 'Filter', run: () => toggleHidden.toggle() },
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
  return rankPaletteItems(base, q);
}

function setEdgesEnabled(enabled: boolean): void {
  edgesEnabled = enabled;
  const nextMode: EdgeMode = enabled ? 'always' : 'off';
  edgeModeSwitch.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.edgeMode === nextMode);
  });
  canvas.setEdgeMode(nextMode);
  saveUiState({ edgeMode: nextMode });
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
    empty.textContent = currentMode === 'db' ? 'No matching commands or tables' : 'No matching commands or files';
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
  paletteInput.placeholder =
    currentMode === 'db' ? 'Type a command or table name' : 'Type a command or file name';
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

const btnLegend = document.getElementById('btn-legend')!;
const canvasLegend = document.getElementById('canvas-legend')!;
const canvasLegendTitle = document.getElementById('canvas-legend-title')!;
const canvasLegendBody = document.getElementById('canvas-legend-body')!;
const canvasLegendClose = document.getElementById('canvas-legend-close')!;
const helpLegendDynamic = document.getElementById('help-legend-dynamic')!;
const helpShortcutsDynamic = document.getElementById('help-shortcuts-dynamic')!;
const helpTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-help-tab]'));
const helpPanels = Array.from(document.querySelectorAll<HTMLElement>('[data-help-panel]'));
const isMacPlatform = /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD_KEY = isMacPlatform ? '⌘' : 'Ctrl';
const ALT_KEY = isMacPlatform ? '⌥' : 'Alt';
const SHIFT_KEY = isMacPlatform ? '⇧' : 'Shift';

function svgLineSwatch(color: string, dashed = false): string {
  const dashAttr = dashed ? ' stroke-dasharray="4 3"' : '';
  return `<svg class="leg-line" viewBox="0 0 24 10" aria-hidden="true"><line x1="1" y1="5" x2="19" y2="5" stroke="${color}" stroke-width="2"${dashAttr}/><polygon points="18,2 23,5 18,8" fill="${color}"/></svg>`;
}

function renderLegendHtml(mode: VisualizerMode, compact: boolean): string {
  if (mode === 'db') {
    return `
      <div class="popover-section">
        <div class="${compact ? 'canvas-legend-section-title' : 'popover-title'}">Schema Badges</div>
        <div class="legend-list">
          <span><i class="leg-dot" style="background:var(--warning, #e5a93b)"></i>PK · Primary key</span>
          <span><i class="leg-dot" style="background:var(--accent, #38bdf8)"></i>FK · Foreign key</span>
          <span><i class="leg-dot" style="background:var(--positive, #4cc38a)"></i>UQ · Unique</span>
          <span><i class="leg-dot" style="background:#a78bfa"></i>IX · Indexed</span>
        </div>
      </div>
      <div class="popover-sep"></div>
      <div class="popover-section">
        <div class="${compact ? 'canvas-legend-section-title' : 'popover-title'}">Cardinality</div>
        <div class="legend-list">
          <span>${svgLineSwatch('#38bdf8', false)}One (1)</span>
          <span>${svgLineSwatch('#a78bfa', false)}Many (N)</span>
        </div>
        <div class="legend-note" style="margin-top:6px;">Crow's-foot forks point to the many side of a relationship.</div>
      </div>
    `;
  }
  if (mode === 'api') {
    return `
      <div class="popover-section">
        <div class="${compact ? 'canvas-legend-section-title' : 'popover-title'}">HTTP Methods</div>
        <div class="legend-list">
          <span><i class="leg-dot" style="background:#4cc38a"></i>GET</span>
          <span><i class="leg-dot" style="background:#38bdf8"></i>POST</span>
          <span><i class="leg-dot" style="background:#e5a93b"></i>PUT / PATCH</span>
          <span><i class="leg-dot" style="background:#e5484d"></i>DELETE</span>
        </div>
      </div>
      <div class="popover-sep"></div>
      <div class="popover-section">
        <div class="${compact ? 'canvas-legend-section-title' : 'popover-title'}">Edge Flows</div>
        <div class="legend-list">
          <span>${svgLineSwatch('#38bdf8', false)}Client → Endpoint</span>
          <span>${svgLineSwatch('#a78bfa', false)}Endpoint → DB</span>
          <span>${svgLineSwatch('#e5a93b', true)}External / Async</span>
          <span>${svgLineSwatch('#e5484d', false)}Error (4xx / 5xx)</span>
        </div>
      </div>
    `;
  }
  const showHeat = toggleHeatmap.checked;
  const heatmapSection = showHeat
    ? `
      <div class="popover-sep"></div>
      <div class="popover-section">
        <div class="${compact ? 'canvas-legend-section-title' : 'popover-title'}">Churn Heatmap (30d)</div>
        <div class="legend-list">
          <span><i class="leg-dot" style="background:#38bdf8"></i>1–2 commits</span>
          <span><i class="leg-dot" style="background:#e5a93b"></i>3–5 commits</span>
          <span><i class="leg-dot" style="background:#e5484d"></i>6+ commits</span>
        </div>
      </div>
    `
    : '';
  const layoutSection = compact
    ? ''
    : `
      <div class="popover-sep"></div>
      <div class="popover-section">
        <div class="popover-title">Zones &amp; Layouts</div>
        <div class="legend-list">
          <span><i class="leg-zone" style="border:1.5px solid rgba(56,189,248,0.65);background:rgba(56,189,248,0.12)"></i>Auto flow island</span>
          <span><i class="leg-zone" style="border:1px dashed rgba(148,148,156,0.55);background:transparent"></i>Standalone shelf</span>
          <span><i class="leg-zone" style="border:1.5px solid rgba(148,148,156,0.55);background:rgba(148,148,156,0.14)"></i>Groups folder zone</span>
          <span><i class="leg-zone" style="border:1px solid #38bdf8;background:rgba(56,189,248,0.16)"></i>Collapsed folder card</span>
        </div>
        <div class="legend-note" style="margin-top:6px;">Origin dot → arrowhead shows caller → callee direction. Click any signal above to filter the canvas.</div>
      </div>
    `;
  return `
    <div class="popover-section">
      <div class="${compact ? 'canvas-legend-section-title' : 'popover-title'}">Edge Styles &amp; Signals</div>
      <div class="legend-list">
        <button type="button" class="legend-item-btn" data-legend-filter="none" title="Show all files">${svgLineSwatch('#38bdf8', false)}Forward import</button>
        <button type="button" class="legend-item-btn" data-legend-filter="routes" title="Filter HTTP routes">${svgLineSwatch('#f59e0b', false)}HTTP route</button>
        <button type="button" class="legend-item-btn" data-legend-filter="none" title="Incoming caller">${svgLineSwatch('#a78bfa', false)}Incoming / DB</button>
        <button type="button" class="legend-item-btn" data-legend-filter="cycles" title="Filter cycles">${svgLineSwatch('#f43f5e', true)}Cycle</button>
        <button type="button" class="legend-item-btn" data-legend-filter="backwards" title="Filter backwards edges">${svgLineSwatch('#d97706', true)}Backwards edge</button>
        <button type="button" class="legend-item-btn" data-legend-filter="rules" title="Filter rule violations">${svgLineSwatch('#e5484d', true)}Rule violation</button>
        <button type="button" class="legend-item-btn" data-legend-filter="errors" title="Filter errors"><i class="leg-dot" style="background:#e5484d"></i>Error</button>
        <button type="button" class="legend-item-btn" data-legend-filter="changed" title="Filter modified files"><i class="leg-dot" style="background:#4cc38a"></i>Modified / Live</button>
        ${compact ? '' : `
          <button type="button" class="legend-item-btn" data-legend-filter="none" title="Blast radius">${svgLineSwatch('#e07a47', false)}Blast / reverse</button>
          <button type="button" class="legend-item-btn" data-legend-filter="none" title="Async event">${svgLineSwatch('#38bdf8', true)}Async event</button>
          <button type="button" class="legend-item-btn" data-legend-filter="none" title="Co-change">${svgLineSwatch('#e5a93b', true)}Co-change (git)</button>
          <button type="button" class="legend-item-btn" data-legend-filter="unused" title="Filter unused files"><i class="leg-dot" style="background:#8f8f99"></i>Unreferenced</button>
        `}
      </div>
    </div>
    ${heatmapSection}
    ${layoutSection}
  `;
}

function renderShortcutsHtml(mode: VisualizerMode): string {
  const k = (...keys: string[]) => keys.map((x) => `<kbd>${x}</kbd>`).join(' ');
  const viewSwitchRows = `
    <span>Code / DB / API view</span><span class="help-keys">${k(`${ALT_KEY}+1`)} ${k(`${ALT_KEY}+2`)} ${k(`${ALT_KEY}+3`)}</span>
    <span>Command palette</span><span class="help-keys">${k(`${MOD_KEY}+K`)}</span>
    <span>Guide, legend &amp; shortcuts</span><span class="help-keys">${k('?')}</span>
    <span>Search</span><span class="help-keys">${k(`${MOD_KEY}+F`)} or ${k('/')}</span>
    <span>Close / clear</span><span class="help-keys">${k('Esc')}</span>
  `;
  const navRows = `
    <span>Pan canvas</span><span class="help-keys">${k('Arrows')} or ${k('Drag')}</span>
    <span>Pan over cards</span><span class="help-keys">${k('Space+Drag')}</span>
    <span>Pan faster</span><span class="help-keys">${k(`${SHIFT_KEY}+Arrows`)}</span>
    <span>Fit to view</span><span class="help-keys">${k('0')}</span>
    <span>Zoom in / out</span><span class="help-keys">${k('+')} / ${k('−')}</span>
    <span>Return to canvas</span><span class="help-keys">${k(`${MOD_KEY}+${ALT_KEY}+B`)}</span>
  `;
  if (mode !== 'code') {
    return `
      <div class="popover-section">
        <div class="popover-title">Navigation</div>
        <div class="help-grid">${navRows}</div>
      </div>
      <div class="popover-sep"></div>
      <div class="popover-section">
        <div class="popover-title">Views &amp; Search</div>
        <div class="help-grid">${viewSwitchRows}</div>
      </div>
    `;
  }
  return `
    <div class="popover-section">
      <div class="popover-title">Navigation</div>
      <div class="help-grid">${navRows}</div>
    </div>
    <div class="popover-sep"></div>
    <div class="popover-section">
      <div class="popover-title">Inspect &amp; Trace</div>
      <div class="help-grid">
        <span>Next / previous file</span><span class="help-keys">${k('Tab')} / ${k(`${SHIFT_KEY}+Tab`)}</span>
        <span>Open file / expand folder</span><span class="help-keys">${k('Enter')}</span>
        <span>Quick peek</span><span class="help-keys">${k('Space')}</span>
        <span>Trace / Blast / Exports</span><span class="help-keys">${k('T')} / ${k('B')} / ${k('E')}</span>
        <span>Fold / Focus neighbors</span><span class="help-keys">${k('F')} / ${k('N')}</span>
        <span>Scroll card</span><span class="help-keys">${k(`${SHIFT_KEY}+Wheel`)}</span>
        <span>Context menu</span><span class="help-keys">${k('Right-click')}</span>
      </div>
    </div>
    <div class="popover-sep"></div>
    <div class="popover-section">
      <div class="popover-title">Views &amp; Search</div>
      <div class="help-grid">${viewSwitchRows}</div>
    </div>
  `;
}

function bindLegendFilterClicks(root: HTMLElement, closeHelpOnClick: boolean): void {
  root.querySelectorAll<HTMLButtonElement>('[data-legend-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.legendFilter as QuickFilter | undefined;
      if (!f) return;
      if (closeHelpOnClick) closeHelp();
      const chip = document.querySelector<HTMLButtonElement>(
        `#quick-filter-chips .chip[data-filter="${f}"]`
      );
      if (chip) {
        chip.click();
      } else {
        canvas.setActiveFilter(f);
      }
    });
  });
}

function refreshLegendAndHelp(): void {
  const title =
    currentMode === 'db' ? 'DB Legend' : currentMode === 'api' ? 'API Legend' : 'Code Legend';
  canvasLegendTitle.textContent = title;
  canvasLegendBody.innerHTML = renderLegendHtml(currentMode, true);
  bindLegendFilterClicks(canvasLegendBody, false);
  helpLegendDynamic.innerHTML = renderLegendHtml(currentMode, false);
  bindLegendFilterClicks(helpLegendDynamic, true);
  helpShortcutsDynamic.innerHTML = renderShortcutsHtml(currentMode);
}

function setFloatingLegendOpen(open: boolean): void {
  canvasLegend.classList.toggle('hidden', !open);
  btnLegend.setAttribute('aria-pressed', open ? 'true' : 'false');
  btnLegend.classList.toggle('active', open);
  saveUiState({ legendOpen: open });
  if (open) {
    refreshLegendAndHelp();
  }
}

function selectHelpTab(tab: string): void {
  for (const t of helpTabs) {
    const active = t.dataset.helpTab === tab;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const p of helpPanels) {
    p.classList.toggle('hidden', p.dataset.helpPanel !== tab);
  }
}

for (const t of helpTabs) {
  t.addEventListener('click', () => {
    if (t.dataset.helpTab) {
      selectHelpTab(t.dataset.helpTab);
    }
  });
}

btnLegend.addEventListener('click', (e) => {
  e.stopPropagation();
  setFloatingLegendOpen(canvasLegend.classList.contains('hidden'));
});
canvasLegendClose.addEventListener('click', () => setFloatingLegendOpen(false));

function openHelp(initialTab?: string): void {
  closeAllPopovers();
  closeNodeMenu(true);
  refreshLegendAndHelp();
  if (initialTab) {
    selectHelpTab(initialTab);
  }
  helpBackdrop.classList.remove('hidden');
  helpClose.focus();
}

function closeHelp(): void {
  if (helpBackdrop.classList.contains('hidden')) {
    return;
  }
  helpBackdrop.classList.add('hidden');
  btnHelp.focus();
}

refreshLegendAndHelp();
if (persistedState.legendOpen === true) {
  setFloatingLegendOpen(true);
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
    } else if (!codeHealthModalBackdrop.classList.contains('hidden')) {
      codeHealthModalBackdrop.classList.add('hidden');
    } else if (currentMode === 'db' && erdView.handleEscape()) {
      return;
    } else if (currentMode === 'api' && apiView.handleEscape()) {
      return;
    } else if (!diffModal.classList.contains('hidden')) {
      closeDiffModal();
    } else if (!explodeModal.classList.contains('hidden')) {
      closeExplodeModal();
    } else if (editors.isOpen()) {
      editors.close();
    } else if (canvas.hasLspLinks()) {
      canvas.clearLspLinks();
    } else if (canvas.hasTrace() || !traceBar.classList.contains('hidden')) {
      lastTracePaths = [];
      canvas.clearTrace();
      hideTracePanel();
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

  if (
    !diffModal.classList.contains('hidden') &&
    diffKeyController &&
    paletteBackdrop.classList.contains('hidden') &&
    helpBackdrop.classList.contains('hidden') &&
    settingsBackdrop.classList.contains('hidden') &&
    promptBackdrop.classList.contains('hidden')
  ) {
    diffKeyController(e);
    if (e.defaultPrevented) {
      return;
    }
  }

  if (
    !explodeModal.classList.contains('hidden') &&
    explodeKeyController &&
    paletteBackdrop.classList.contains('hidden') &&
    helpBackdrop.classList.contains('hidden') &&
    settingsBackdrop.classList.contains('hidden') &&
    promptBackdrop.classList.contains('hidden')
  ) {
    explodeKeyController(e);
    if (e.defaultPrevented) {
      return;
    }
  }

  if (
    !traceBar.classList.contains('hidden') &&
    diffModal.classList.contains('hidden') &&
    historyKeyController &&
    !anyModalOpen
  ) {
    historyKeyController(e);
    if (e.defaultPrevented) {
      return;
    }
  }

  if (isTyping || editors.isOpen() || anyModalOpen) {
    return;
  }

  if (e.key === ' ' && currentMode === 'db' && erdView.handleSpaceQuickPeek()) {
    e.preventDefault();
    return;
  }
  if (e.key === ' ' && currentMode === 'api' && apiView.handleSpaceQuickPeek()) {
    e.preventDefault();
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
      if (currentMode === 'db' && erdView.triggerBlastForSelected()) {
        return;
      }
      if (currentMode === 'api' && apiView.triggerBlastForSelected()) {
        return;
      }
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

  // Direct view-switch shortcuts: Alt+1 Code, Alt+2 DB, Alt+3 API (#13)
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    if (e.key === '1') { e.preventDefault(); setVisualizerMode('code'); return; }
    if (e.key === '2') { e.preventDefault(); setVisualizerMode('db'); return; }
    if (e.key === '3') { e.preventDefault(); setVisualizerMode('api'); return; }
  }
  // Jump focus directly into API Workbench (#18)
  if ((e.metaKey || e.ctrlKey) && e.key === '.' && currentMode === 'api') {
    if (apiView.handleFocusWorkbench()) { e.preventDefault(); return; }
  }

  // Guard single-key shortcuts when inside modals, menus, or workbench tablist (#15)
  const targetEl = e.target as HTMLElement | null;
  if (
    currentMode === 'api' &&
    (apiView.isModalOpen() || apiView.isMenuOpen() || targetEl?.closest('.api-wb-tabs, .bb-select-menu, .api-filters-pop'))
  ) {
    return;
  }

  if (e.key === '?') {
    e.preventDefault();
    if (helpBackdrop.classList.contains('hidden')) openHelp('legend');
    else closeHelp();
  } else if (e.key === '/') {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  } else if (e.key === '0') {
    if (currentMode === 'api') apiView.handleFitToView();
    else canvas.fitToView();
  } else if (e.key === '=' || e.key === '+') {
    if (currentMode === 'api') apiView.handleZoomBy(1.18);
    else canvas.zoomBy(1.18);
  } else if (e.key === '-') {
    if (currentMode === 'api') apiView.handleZoomBy(0.85);
    else canvas.zoomBy(0.85);
  } else if (e.key === 'ArrowDown' && currentMode === 'api' && !e.altKey) {
    e.preventDefault();
    apiView.handleArrowNav(1);
  } else if (e.key === 'ArrowUp' && currentMode === 'api' && !e.altKey) {
    e.preventDefault();
    apiView.handleArrowNav(-1);
  }
});

toggleHeatmap.onChange((checked) => {
  canvas.setHeatmapMode(checked);
  heatmapLegend.classList.toggle('hidden', !checked);
  refreshLegendAndHelp();
  if (checked && canvasLegend.classList.contains('hidden')) {
    setFloatingLegendOpen(true);
  }
});

const toggleHotspotsMount = document.getElementById('toggle-hotspots');
if (toggleHotspotsMount) {
  new CustomSwitch({
    id: 'toggle-hotspots',
    ariaLabel: 'Hotspots Score',
    mount: toggleHotspotsMount,
  }).onChange((checked) => {
    canvas.setHotspotMode(checked);
  });
}

const toggleAgentHeatmapMount = document.getElementById('toggle-agent-heatmap');
if (toggleAgentHeatmapMount) {
  new CustomSwitch({
    id: 'toggle-agent-heatmap',
    ariaLabel: 'Agent Heatmap',
    mount: toggleAgentHeatmapMount,
  }).onChange((checked) => {
    canvas.setAgentHeatmapMode(checked);
  });
}

const prBaseSelectMount = document.getElementById('pr-base-select');
if (prBaseSelectMount) {
  new CustomSelect({
    id: 'pr-base-select',
    ariaLabel: 'PR / Diff Overlay',
    value: '',
    options: [
      { value: '', label: 'Off' },
      { value: 'main', label: 'vs main' },
      { value: 'HEAD', label: 'vs HEAD' },
    ],
    mount: prBaseSelectMount,
  }).onChange((baseRef) => {
    if (!baseRef) {
      canvas.setPrOverlay([]);
      return;
    }
    vscode.postMessage({ type: 'pr:overlay', baseRef });
  });
}

interface ReplayEntry {
  label: string;
  filePath?: string;
}
const MAX_REPLAY_ENTRIES = 120;
const replayEntries: ReplayEntry[] = [];
const replayBar = document.getElementById('replay-bar') as HTMLElement | null;
const replaySliderMount = document.getElementById('replay-slider');
const replaySlider = replaySliderMount
  ? new CustomSlider({
      id: 'replay-slider',
      className: 'bb-slider-replay',
      min: 0,
      max: 0,
      step: 1,
      value: 0,
      ariaLabel: 'Execution replay timeline',
      mount: replaySliderMount,
    })
  : null;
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
    replaySlider.max = Math.max(0, replayEntries.length - 1);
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
  replaySlider.value = clamped;
  const item = replayEntries[clamped];
  replayLabel.textContent = `${clamped + 1}/${replayEntries.length}: ${item.label}`;
  if (item.filePath) {
    canvas.setSelectedPath(item.filePath);
    canvas.focusNode(item.filePath);
  }
}

replaySlider?.onInput((val) => showReplayAt(val));
replayPrev?.addEventListener('click', () => showReplayAt((replaySlider?.value ?? 0) - 1));
replayNext?.addEventListener('click', () => showReplayAt((replaySlider?.value ?? 0) + 1));
replayClose?.addEventListener('click', () => replayBar?.classList.add('hidden'));

toggleFold.onChange((checked) => {
  canvas.setGlobalFold(checked);
});

edgeModeSwitch.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = (btn.dataset.edgeMode as EdgeMode) ?? 'always';
    edgeModeSwitch.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    canvas.setEdgeMode(mode);
    edgesEnabled = mode !== 'off';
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

settingMaxZoom.onInput((val) => {
  maxZoomVal.textContent = `${val.toFixed(1)}x`;
  canvas.setMaxZoom(val);
  saveUiState({ maxZoom: val });
});

settingNavMode.onChange((val) => {
  const mode = val as NavMode;
  canvas.setNavMode(mode);
  erdView.setNavMode(mode);
  apiView.setNavMode(mode);
  saveUiState({ navMode: mode });
});

settingTheme.onChange((val) => {
  applyTheme(val);
  saveUiState({ theme: val });
});

settingLenses.onChange((checked) => {
  canvas.setShowLenses(checked);
  saveUiState({ showLenses: checked });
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
    settingLineLimitCustom.value = clamped;
    settingLineLimitCustomRow.classList.remove('hidden');
  }
  settingLineLimitHint.classList.remove('hidden');
}

settingLineLimit.onChange((raw) => {
  if (raw === 'all') {
    syncLineLimitUi(null);
    canvas.setMaxCardLines(null);
    saveUiState({ maxCardLines: null });
    return;
  }
  if (raw === 'custom') {
    const val = Math.max(10, Math.min(5000, Math.round(settingLineLimitCustom.value || 60)));
    syncLineLimitUi(val, true);
    canvas.setMaxCardLines(val);
    saveUiState({ maxCardLines: val });
    settingLineLimitCustom.focusAndSelect();
    return;
  }
  const val = Math.max(10, Math.min(5000, Math.round(Number(raw) || 60)));
  syncLineLimitUi(val);
  canvas.setMaxCardLines(val);
  saveUiState({ maxCardLines: val });
});

settingLineLimitCustom.onChange((rawVal) => {
  const val = Math.max(10, Math.min(5000, Math.round(rawVal || 60)));
  settingLineLimitCustom.value = val;
  canvas.setMaxCardLines(val);
  saveUiState({ maxCardLines: val });
});

settingCardScroll.onChange((checked) => {
  canvas.setScrollCardWithoutShift(checked);
  saveUiState({ scrollCardWithoutShift: checked });
});

settingFollowAi.onChange((checked) => {
  followAi = checked;
  saveUiState({ followAi });
});

settingFollowEditor.onChange((checked) => {
  followEditor = checked;
  saveUiState({ followEditor });
});

settingPerfHud.onChange((checked) => {
  updatePerfHudState(checked);
  saveUiState({ showPerfHud: checked });
});

rootSelect.onChange(() => {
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
  dbLoadedOnce = false;
  hasDbSchema = false;
  updateModeSwitcherVisibility();
  vscode.postMessage({ type: 'workspace:selectRoot', rootPath: rootSelect.value });
  vscode.postMessage({ type: 'db:scan' });
});

// Interactive Guide: clicking a guide item opens/highlights the real control
document.querySelectorAll<HTMLButtonElement>('[data-guide-target]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.guideTarget;
    const shouldOpen = btn.dataset.guideOpen === 'true';
    closeAllPopovers();
    closeHelp();
    if (!id) {
      return;
    }
    const target = document.getElementById(id);
    if (!target) {
      return;
    }
    if (shouldOpen) {
      target.click();
    } else {
      target.focus();
    }
    target.classList.add('guide-highlight');
    window.setTimeout(() => target.classList.remove('guide-highlight'), 1800);
  });
});

function triggerRescan(): void {
  if (currentMode === 'db') {
    btnRescan.classList.add('spinning');
    btnRescan.textContent = 'Scanning…';
    vscode.postMessage({ type: 'db:scan' });
    return;
  }
  if (currentMode === 'api') {
    btnRescan.classList.add('spinning');
    btnRescan.textContent = 'Scanning…';
    vscode.postMessage({ type: 'api:scan' });
    return;
  }
  isPendingRescan = true;
  dbLoadedOnce = false;
  apiLoadedOnce = false;
  btnRescan.classList.add('spinning');
  btnRescan.textContent = 'Scanning…';
  loadingText.textContent = 'Scanning repository…';
  vscode.postMessage({ type: 'repo:rescan', includeHidden: toggleHidden.checked });
  vscode.postMessage({ type: 'db:scan' });
  vscode.postMessage({ type: 'api:scan' });
}

toggleHidden.onChange(triggerRescan);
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
  apiView.recordRuntimeEvent(ev);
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
  const h = Math.round(hudTop.getBoundingClientRect().height);
  document.documentElement.style.setProperty('--hud-height', `${h}px`);
});
hudResizeObserver.observe(hudTop);

// Apply persisted UI preferences
if (typeof persistedState.theme === 'string') {
  settingTheme.value = persistedState.theme;
  applyTheme(persistedState.theme);
}
if (typeof persistedState.navMode === 'string') {
  const mode = persistedState.navMode as NavMode;
  settingNavMode.value = persistedState.navMode;
  canvas.setNavMode(mode);
  erdView.setNavMode(mode);
  apiView.setNavMode(mode);
}
if (typeof persistedState.maxZoom === 'number') {
  settingMaxZoom.value = persistedState.maxZoom;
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
  edgesEnabled = em !== 'off';
  canvas.setEdgeMode(em);
}
if (persistedState.showPerfHud === true) {
  settingPerfHud.checked = true;
  updatePerfHudState(true);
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
