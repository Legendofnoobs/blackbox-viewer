import './styles.css';
import { BlackboxCanvas, type ZoomTier } from './canvas';
import { EditorPortal } from './editorPortal';
import { CanvasMinimap } from './minimap';
import type { LayoutMode } from './layout';
import type {
  BlastRadiusResult,
  ExplodeResult,
  GraphEdge,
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
const nodeMenuTrigger = document.getElementById('node-menu-trigger')!;
const nodeActions = document.getElementById('node-actions')!;
const naTrace = document.getElementById('na-trace')!;
const naImpact = document.getElementById('na-impact')!;
const naExplode = document.getElementById('na-explode')!;
const naNote = document.getElementById('na-note')!;
const naFold = document.getElementById('na-fold')!;
const naFocus = document.getElementById('na-focus')!;
const naSplit = document.getElementById('na-split')!;
const flowsSelect = document.getElementById('flows-select') as HTMLSelectElement;
const explodeModal = document.getElementById('explode-modal')!;
const minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement;
const toggleChanged = document.getElementById('toggle-changed') as HTMLInputElement;
const toggleHeatmap = document.getElementById('toggle-heatmap') as HTMLInputElement;
const toggleFold = document.getElementById('toggle-fold') as HTMLInputElement;
const editorPortalRoot = document.getElementById('editor-portal')!;
const engineBadge = document.getElementById('engine-badge')!;
const statsLabel = document.getElementById('stats-label')!;
const livePill = document.getElementById('live-pill')!;
const edgePill = document.getElementById('edge-pill')!;
const traceBar = document.getElementById('trace-bar')!;
const zoomLabel = document.getElementById('zoom-label')!;
const lodBadge = document.getElementById('lod-badge')!;
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const toggleEdges = document.getElementById('toggle-edges') as HTMLInputElement;
const toggleHidden = document.getElementById('toggle-hidden') as HTMLInputElement;
const btnLiveTrace = document.getElementById('btn-live-trace')!;
const btnFit = document.getElementById('btn-fit')!;
const btnRescan = document.getElementById('btn-rescan')!;
const toast = document.getElementById('toast')!;
const promptBackdrop = document.getElementById('prompt-backdrop')!;
const promptTitle = document.getElementById('prompt-title')!;
const promptInput = document.getElementById('prompt-input') as HTMLInputElement;
const promptOk = document.getElementById('prompt-ok')!;
const promptCancel = document.getElementById('prompt-cancel')!;

let livePillTargetPath: string | null = null;
let savedFlows: SavedFlow[] = [];
let notesMap: Record<string, string> = {};
let runtimeRunning = false;
let currentRoutes: HttpEndpoint[] = [];
let currentEdges: GraphEdge[] = [];
let activePromptResolve: ((value: string | null) => void) | null = null;
let toastTimer: number | null = null;

function askInlinePrompt(title: string, initialValue = ''): Promise<string | null> {
  if (activePromptResolve) {
    activePromptResolve(null);
    activePromptResolve = null;
  }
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

let transitionTimer: number | null = null;
let transitionSafetyTimer: number | null = null;
let isTransitioningToEditor = false;
let hoveredActionPath: string | null = null;
let menuOpen = false;
let hideActionsTimer: number | null = null;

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
  isTransitioningToEditor = true;
  canvas.expandToNode(relativePath);
  document.body.classList.add('transitioning-to-editor');
  transitionTimer = window.setTimeout(() => {
    vscode.postMessage({ type: 'file:openInPlace', relativePath, line });
    transitionTimer = null;
  }, 60);
  // Safety fallback so a failed or side-by-side open never leaves the canvas blank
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
  onHoverFile: (relativePath, rect) => {
    if (hideActionsTimer !== null) {
      window.clearTimeout(hideActionsTimer);
      hideActionsTimer = null;
    }
    if (!menuOpen || hoveredActionPath === relativePath) {
      hoveredActionPath = relativePath;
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
    lodBadge.textContent = tier;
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
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menuOpen) {
    closeNodeMenu(true);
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

function showInfoToast(message: string): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toast.textContent = message;
  toast.classList.remove('hidden');
  toastTimer = window.setTimeout(() => {
    toast.classList.add('hidden');
    toastTimer = null;
  }, 3200);
}

function showError(message: string): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  engineBadge.textContent = 'Error';
  engineBadge.className = 'badge badge-error';
  toast.textContent = message;
  toast.classList.remove('hidden');
}

function clearError(): void {
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.classList.add('hidden');
}

function renderTraceBar(trace: TraceResult): void {
  traceBar.innerHTML = '';
  if (trace.steps.length === 0) {
    traceBar.classList.add('hidden');
    canvas.clearTrace();
    showInfoToast(`No outgoing flow found from ${trace.originPath.split('/').pop() ?? trace.originPath}.`);
    return;
  }

  canvas.setTracedPaths(trace.steps.map((s) => s.filePath));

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
    btn.textContent = step.filePath.split('/').pop() ?? step.filePath;
    btn.title = `${step.filePath} (${step.role})`;
    btn.addEventListener('click', () => {
      canvas.focusNode(step.filePath);
      vscode.postMessage({ type: 'file:read', relativePath: step.filePath });
    });
    traceBar.appendChild(btn);
  });

  const saveFlowBtn = document.createElement('button');
  saveFlowBtn.type = 'button';
  saveFlowBtn.className = 'trace-save';
  saveFlowBtn.textContent = '★ Save';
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
  closeBtn.title = 'Clear trace spotlight';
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
    showInfoToast(`No upstream callers found for ${blast.targetPath.split('/').pop() ?? blast.targetPath}.`);
    return;
  }

  canvas.setTracedPaths(
    blast.steps.map((s) => s.filePath),
    'blast'
  );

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
    btn.textContent = step.filePath.split('/').pop() ?? step.filePath;
    btn.title = `${step.filePath} (${step.role})`;
    btn.addEventListener('click', () => {
      canvas.focusNode(step.filePath);
    });
    traceBar.appendChild(btn);
  });

  const saveBlastBtn = document.createElement('button');
  saveBlastBtn.type = 'button';
  saveBlastBtn.className = 'trace-save';
  saveBlastBtn.textContent = '★ Save';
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
  title.textContent = `EXPLODE: ${res.filePath}  (${res.symbols.length} symbols · ${res.edges.length} internal calls)`;

  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Collapse ×';
  closeBtn.addEventListener('click', () => explodeModal.classList.add('hidden'));
  header.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'ex-body';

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
    meta.textContent = callsOut.length > 0 ? `→ calls: ${callsOut.join(', ')}` : 'leaf symbol';

    card.append(kind, name, meta);
    card.addEventListener('click', () => {
      explodeModal.classList.add('hidden');
      openNodeInNativeEditor(res.filePath, sym.startLine);
    });
    body.appendChild(card);
  }

  explodeModal.append(header, body);
  explodeModal.classList.remove('hidden');
}

function renderFlowsSelect(flows: SavedFlow[]): void {
  savedFlows = flows;
  flowsSelect.innerHTML = '<option value="">Flows…</option>';
  flows.forEach((f, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `★ ${f.name}`;
    flowsSelect.appendChild(opt);
  });
  flowsSelect.classList.toggle('hidden', flows.length === 0);
}

flowsSelect.addEventListener('change', () => {
  const idx = Number(flowsSelect.value);
  const flow = savedFlows[idx];
  flowsSelect.value = '';
  if (!flow) {
    return;
  }
  vscode.postMessage({
    type: flow.mode === 'blast' ? 'blast:request' : 'trace:request',
    fromPath: flow.fromPath,
    includeHidden: toggleHidden.checked,
  });
});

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
      const { nodes, edges, routes, stats } = msg.payload;
      currentRoutes = routes;
      currentEdges = edges;
      const totalMs = stats.scanDurationMs + stats.parseDurationMs;
      const routeInfo = routes.length > 0 ? ` • ${routes.length} routes` : '';
      statsLabel.textContent = `${stats.totalNodes} files • ${stats.totalEdges} edges • ${stats.totalSymbols} sym${routeInfo} • ${totalMs}ms`;
      canvas.setGraph(nodes, edges, routes);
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
      livePill.classList.remove('hidden');
      break;
    }
    case 'diagnostics:update': {
      canvas.setDiagnostics(msg.payload);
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
      renderFlowsSelect(msg.payload.savedFlows ?? []);
      break;
    }
    case 'runtime:status': {
      runtimeRunning = msg.payload.running;
      btnLiveTrace.textContent = runtimeRunning ? `Live: :${msg.payload.port}` : 'Live: Off';
      btnLiveTrace.classList.toggle('running', runtimeRunning);
      break;
    }
    case 'runtime:request': {
      handleRuntimeRequest(msg.payload);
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
    case 'canvas:restoreCamera': {
      if (isTransitioningToEditor) {
        clearTransitionState();
        // Reveal canvas cleanly on the next frame while easing the camera back out
        requestAnimationFrame(() => {
          canvas.restoreCamera();
        });
      }
      break;
    }
    case 'engine:error': {
      showError(msg.payload.message);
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

editorPortalRoot.addEventListener('click', (e) => {
  if (e.target === editorPortalRoot && editors.isOpen()) {
    editors.close();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && editors.isOpen()) {
    editors.close();
  }
});

searchInput.addEventListener('input', () => {
  canvas.setSearchQuery(searchInput.value);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    canvas.focusFirstMatch();
  }
});

toggleChanged.addEventListener('change', () => {
  canvas.setChangedOnly(toggleChanged.checked);
});

toggleHeatmap.addEventListener('change', () => {
  canvas.setHeatmapMode(toggleHeatmap.checked);
});

toggleFold.addEventListener('change', () => {
  canvas.setGlobalFold(toggleFold.checked);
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
  livePill.classList.remove('hidden');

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

btnFit.addEventListener('click', () => {
  canvas.fitToView();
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
