import {
  buildAxiosSnippet,
  buildCurlSnippet,
  buildFetchSnippet,
  buildHttpxSnippet,
  buildSubsetHttp,
  buildSubsetMermaid,
  checkContractDrift,
  extractPathParams,
  loadApiEnvs,
  saveApiEnvs,
  substitutePathParams,
  type ApiEnvPreset,
} from './apiHelpers';
import { CustomSelect } from './controls';
import { escapeHtml, fileBasename, MAX_ZOOM, MIN_ZOOM, prefersReducedMotion, SVG_NS } from './shared/domUtils';
import { WheelGestureClassifier, type NavMode } from './wheelNav';
import type {
  ApiBlastRadiusResult,
  ApiCatalogResult,
  ApiDiagnostic,
  ApiEndpoint,
  ApiRunResponsePayload,
  ApiSchemaField,
  ApiSnapshotDiffResult,
  OutboundApiDep,
  RuntimeRequestEvent,
  SavedApiView,
} from './types';

export interface ApiViewCallbacks {
  onOpenSource: (relativePath: string, line: number) => void;
  onQuickPeek: (relativePath: string, line: number) => void;
  onJumpToCode: (relativePath: string) => void;
  onJumpToDbTable: (table: string) => void;
  onRescan: () => void;
  onRequestBlastRadius: (endpointId: string) => void;
  onRequestDiff: (baseRef: string) => void;
  onSaveNote: (endpointId: string, note: string) => void;
  onSaveView: (
    name: string,
    endpointIds: string[],
    positions?: Record<string, { x: number; y: number }>
  ) => void;
  onDeleteView: (name: string) => void;
  onRunRequest: (req: {
    endpointId: string;
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    webhookSecret?: string;
    webhookStyle?: 'hmac' | 'github' | 'stripe';
  }) => void;
  onSaveSnapshot: (snap: {
    endpointId: string;
    method: string;
    url: string;
    status: number;
    durationMs: number;
    body: string;
  }) => void;
  onDiffSnapshot: (req: {
    endpointId: string;
    status: number;
    durationMs: number;
    body: string;
  }) => void;
  onExport: (format: 'openapi-json' | 'openapi-yaml' | 'http' | 'curl' | 'mermaid', endpointId?: string) => void;
  onExportFile: (defaultName: string, content: string) => void;
  onCopyText: (text: string, label: string) => void;
}

type ApiViewMode = 'canvas' | 'async' | 'catalog';
type ApiLens = 'flow' | 'auth' | 'pii' | 'versions' | 'live';
type ApiGroupBy = 'resource' | 'service';
type InspectorTab = 'pipeline' | 'contract' | 'try' | 'blast';
type EdgeMode = 'always' | 'focus' | 'off';
type FocusDepth = 'all' | '1' | '2';
type CatalogSortCol = 'method' | 'path' | 'auth' | 'callers' | 'db' | 'issues';
type ApiFilter =
  | 'all'
  | 'dangling'
  | 'pii-exposure'
  | 'missing-auth'
  | 'orphaned-endpoint'
  | 'duplicate-route'
  | 'outbound-no-timeout'
  | 'deprecated'
  | 'live';

interface EdgeRef {
  path: SVGPathElement;
  hit: SVGPathElement;
  endpointIds: Set<string>;
  callerFile?: string;
  targetKey?: string;
  kind: 'caller' | 'db' | 'ext';
  hasPii?: boolean;
  authLevel?: string;
  authWarn?: boolean;
  tooltip: string;
  sourceKind: 'caller' | 'group' | 'db' | 'ext';
  sourceKey: string;
  destKind: 'caller' | 'group' | 'db' | 'ext';
  destKey: string;
  endpointId?: string;
}

interface MinimapBox {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'caller' | 'group' | 'db' | 'ext';
  groupKey?: string;
  endpointIds?: string[];
}

interface NodePos {
  x: number;
  y: number;
}

const CALLER_W = 228;
const GROUP_W = 336;
const TARGET_W = 228;
const SUBCOL_GAP = 22;
const LANE_GAP = 108;
const LANE_START_X = 40;
const LANE_HEADER_Y = 20;
const CARDS_START_Y = 58;
const CARD_GAP = 14;
const NODE_GAP = 10;
const EDGE_MODE_KEY = 'blackbox.api.edgeMode.v1';
const COMPACT_KEY = 'blackbox.api.compact.v1';

function methodClass(method: string): string {
  return `api-method api-method-${method.toLowerCase()}`;
}

function protocolBadgeLabel(protocol: string): string | null {
  switch (protocol) {
    case 'graphql': return 'GQL';
    case 'trpc': return 'tRPC';
    case 'grpc': return 'gRPC';
    case 'serverAction': return 'Action';
    case 'websocket': return 'WS';
    case 'sse': return 'SSE';
    case 'webhook': return 'Hook';
    case 'asyncQueue': return 'Queue';
    default: return null;
  }
}

function authBadgeLabel(level: string): string {
  switch (level) {
    case 'public': return 'Public';
    case 'authenticated': return 'Auth';
    case 'roleRestricted': return 'Role';
    case 'apiKey': return 'API Key';
    case 'webhookSigned': return 'Signed';
    default: return 'Unknown';
  }
}

function authBadgeClass(level: string): string {
  switch (level) {
    case 'authenticated':
    case 'roleRestricted':
    case 'webhookSigned':
      return 'api-auth-ok';
    case 'apiKey':
      return 'api-auth-key';
    case 'public':
      return 'api-auth-public';
    default:
      return 'api-auth-unknown';
  }
}

function resourceGroupKey(ep: ApiEndpoint): string {
  if (ep.protocol === 'graphql') return 'GraphQL';
  if (ep.protocol === 'trpc') return 'tRPC';
  if (ep.protocol === 'grpc') return 'gRPC';
  if (ep.protocol === 'serverAction') return 'Server Actions';
  const raw = ep.rawPath.split('?')[0] ?? '/';
  const segs = raw.split('/').filter(Boolean);
  if (segs.length === 0) return '/';
  const first = segs[0].toLowerCase();
  if ((first === 'api' || /^v\d+$/.test(first)) && segs.length >= 2) {
    const second = segs[1].toLowerCase();
    if (/^v\d+$/.test(second) && segs.length >= 3) {
      return `/${segs[0]}/${segs[1]}/${segs[2]}`;
    }
    return `/${segs[0]}/${segs[1]}`;
  }
  return `/${segs[0]}`;
}

function shortSubPath(rawPath: string, groupKey: string): string {
  if (!groupKey.startsWith('/') || groupKey === '/') return rawPath;
  if (rawPath === groupKey) return '/';
  if (rawPath.startsWith(`${groupKey}/`)) {
    return rawPath.slice(groupKey.length) || '/';
  }
  return rawPath;
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.46);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function formatDiffVal(v: unknown): string {
  if (v === undefined) return '—';
  const s = typeof v === 'string' ? `"${v}"` : JSON.stringify(v);
  return s.length > 48 ? `${s.slice(0, 45)}…` : s;
}

function chooseSubCols(itemCount: number, totalWeight: number, maxCols: number): number {
  if (itemCount <= 1) return 1;
  if (totalWeight <= 8) return 1;
  if (totalWeight <= 20) return Math.min(2, itemCount, maxCols);
  if (totalWeight <= 42) return Math.min(3, itemCount, maxCols);
  return Math.min(4, itemCount, maxCols);
}

function placeInMasonry(
  elements: Array<{ el: HTMLElement; height: number; key: string }>,
  startX: number,
  startY: number,
  colW: number,
  cols: number,
  rowGap: number,
  overrides: Map<string, NodePos>
): number {
  const colHeights = new Array<number>(cols).fill(startY);
  for (const item of elements) {
    const custom = overrides.get(item.key);
    if (custom) {
      item.el.style.left = `${custom.x}px`;
      item.el.style.top = `${custom.y}px`;
      colHeights[0] = Math.max(colHeights[0], custom.y + item.height + rowGap);
      continue;
    }
    let bestCol = 0;
    for (let i = 1; i < cols; i++) {
      if (colHeights[i] < colHeights[bestCol]) bestCol = i;
    }
    const x = startX + bestCol * (colW + SUBCOL_GAP);
    const y = colHeights[bestCol];
    item.el.style.left = `${x}px`;
    item.el.style.top = `${y}px`;
    colHeights[bestCol] = y + item.height + rowGap;
  }
  return Math.max(...colHeights, startY);
}

export class ApiView {
  private readonly root: HTMLElement;
  private readonly liveRegion: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly statusBanner: HTMLElement;
  private readonly lensLegend: HTMLElement;
  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private readonly edgesSvg: SVGSVGElement;
  private readonly cardsLayer: HTMLElement;
  private readonly listContent: HTMLElement;
  private readonly edgeTooltip: HTMLElement;
  private readonly contextMenu: HTMLElement;
  private readonly multiBar: HTMLElement;
  private readonly dock: HTMLElement;
  private readonly zoomLabel: HTMLButtonElement;
  private readonly statsLabel: HTMLElement;
  private readonly minimapWrap: HTMLElement;
  private readonly minimapSvg: SVGSVGElement;
  private readonly minimapToggle: HTMLButtonElement;
  private readonly inspector: HTMLElement;
  private readonly inspectorTitle: HTMLElement;
  private readonly inspectorSub: HTMLElement;
  private readonly inspectorTabsEl: HTMLElement;
  private readonly inspectorBody: HTMLElement;
  private readonly modalBackdrop: HTMLElement;

  private catalog: ApiCatalogResult | null = null;
  private apiNotes: Record<string, string> = {};
  private apiViews: SavedApiView[] = [];
  private activeViewName: string | null = null;
  private activeBlast: ApiBlastRadiusResult | null = null;
  private lastResponses = new Map<string, ApiRunResponsePayload>();
  private lastDiffs = new Map<string, ApiSnapshotDiffResult>();
  private savedSnapshotIds = new Set<string>();
  private batchStatuses = new Map<string, { ok: boolean; status: number; ms: number }>();
  private runtimeMetrics = new Map<string, { count: number; totalMs: number; errors: number; lastStatus: number }>();

  // Try It state
  private envs: ApiEnvPreset[];
  private activeEnvName: string;
  private customHeaders = new Map<string, Array<{ key: string; value: string }>>();
  private pathParamValues = new Map<string, Record<string, string>>();
  private webhookSecrets = new Map<string, string>();
  private webhookStyles = new Map<string, 'hmac' | 'github' | 'stripe'>();
  private requestTimeoutMs = 10000;

  // View & Filter state
  private viewMode: ApiViewMode = 'canvas';
  private activeLens: ApiLens = 'flow';
  private groupBy: ApiGroupBy = 'resource';
  private edgeMode: EdgeMode = 'always';
  private focusDepth: FocusDepth = 'all';
  private compactMode = false;
  private activeFilter: ApiFilter = 'all';
  private protocolFilter = 'all';
  private authFilter = 'all';
  private serviceFilter = 'all';
  private searchQuery = '';
  private selectedId: string | null = null;
  private multiSelected = new Set<string>();
  private hoveredEndpointId: string | null = null;
  private hoveredCallerFile: string | null = null;
  private hoveredTargetKey: string | null = null;
  private activeInspectorTab: InspectorTab = 'pipeline';
  private filtersOpen = false;
  private collapsedGroups = new Set<string>();
  private staleReason: string | null = null;
  private diffBaseRef = '';
  private diffChangedFiles = new Set<string>();
  private activeTracePath: { callerFile: string; table: string; endpointIds: Set<string> } | null = null;
  private catalogSort: { col: CatalogSortCol; asc: boolean } = { col: 'path', asc: true };
  private lastModalTrigger: HTMLElement | null = null;
  private lastMenuTrigger: HTMLElement | null = null;
  private filtersBtnRef: HTMLButtonElement | null = null;

  // Canvas camera & drag state
  private camX = 36;
  private camY = 84;
  private zoom = 1;
  private targetCamX = 36;
  private targetCamY = 84;
  private targetZoom = 1;
  private animRafId: number | null = null;
  private minimapRafId: number | null = null;
  private minimapStaticDirty = true;
  private minimapVpRect: SVGRectElement | null = null;
  private minimapBounds = { minX: 0, minY: 0, scale: 1, w: 196, h: 124 };
  private minimapPanning = false;
  private minimapCollapsed = false;
  private minimapBoxes: MinimapBox[] = [];
  private hasAutoFitted = false;
  private isPanning = false;
  private wheelNav = new WheelGestureClassifier();
  private wheelZoomRafId: number | null = null;
  private wheelZoomTarget: { mx: number; my: number; zoom: number } | null = null;
  private panStartX = 0;
  private panStartY = 0;
  private panOriginX = 0;
  private panOriginY = 0;
  private dragNode: { key: string; el: HTMLElement; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null = null;
  private customPositions = new Map<string, NodePos>();

  // Rendered element maps
  private renderedEdges: EdgeRef[] = [];
  private callerEls = new Map<string, HTMLElement>();
  private targetEls = new Map<string, HTMLElement>();
  private endpointRowEls = new Map<string, HTMLElement>();
  private groupCardEls = new Map<string, HTMLElement>();
  private endpointToGroup = new Map<string, string>();
  private worldBounds = { minX: 0, minY: 0, maxX: 1160, maxY: 640 };

  constructor(container: HTMLElement, private readonly cb: ApiViewCallbacks) {
    this.root = container;
    this.root.innerHTML = '';

    const loaded = loadApiEnvs();
    this.envs = loaded.envs;
    this.activeEnvName = loaded.activeName;
    try {
      const em = localStorage.getItem(EDGE_MODE_KEY);
      if (em === 'always' || em === 'focus' || em === 'off') this.edgeMode = em;
      this.compactMode = localStorage.getItem(COMPACT_KEY) === '1';
    } catch {
      // ignore storage errors
    }

    this.toolbar = document.createElement('div');
    this.toolbar.className = 'view-subtoolbar api-subtoolbar';
    this.toolbar.setAttribute('role', 'toolbar');
    this.toolbar.setAttribute('aria-label', 'API view tools');

    // Screen-reader live announcement region (#5)
    this.liveRegion = document.createElement('div');
    this.liveRegion.className = 'sr-only';
    this.liveRegion.setAttribute('aria-live', 'polite');
    this.liveRegion.setAttribute('aria-atomic', 'true');

    this.statusBanner = document.createElement('div');
    this.statusBanner.className = 'api-status-banner hidden';

    this.lensLegend = document.createElement('div');
    this.lensLegend.className = 'api-lens-legend hidden';

    this.viewport = document.createElement('div');
    this.viewport.className = 'api-viewport';

    this.world = document.createElement('div');
    this.world.className = 'api-world';

    this.edgesSvg = document.createElementNS(SVG_NS, 'svg');
    this.edgesSvg.classList.add('api-edges');
    this.edgesSvg.setAttribute('width', '4000');
    this.edgesSvg.setAttribute('height', '4000');
    this.edgesSvg.style.overflow = 'visible';

    this.cardsLayer = document.createElement('div');
    this.cardsLayer.className = 'api-cards-layer';
    this.world.append(this.edgesSvg, this.cardsLayer);
    this.viewport.appendChild(this.world);

    this.listContent = document.createElement('div');
    this.listContent.className = 'api-content hidden';

    this.edgeTooltip = document.createElement('div');
    this.edgeTooltip.className = 'erd-edge-tooltip api-edge-tooltip hidden';

    this.contextMenu = document.createElement('div');
    this.contextMenu.className = 'api-context-menu hidden';
    this.contextMenu.setAttribute('role', 'menu');
    this.contextMenu.setAttribute('aria-label', 'API actions');

    this.multiBar = document.createElement('div');
    this.multiBar.className = 'api-multi-bar hidden';

    // Bottom-left zoom & stats dock
    this.dock = document.createElement('div');
    this.dock.className = 'dock-bottom-left api-dock';
    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'zoom-controls';
    const btnOut = document.createElement('button');
    btnOut.type = 'button';
    btnOut.textContent = '−';
    btnOut.title = 'Zoom out (-)';
    btnOut.addEventListener('click', () => this.zoomBy(0.85));
    this.zoomLabel = document.createElement('button');
    this.zoomLabel.type = 'button';
    this.zoomLabel.className = 'zoom-btn';
    this.zoomLabel.textContent = '100%';
    this.zoomLabel.title = 'Reset zoom to 100%';
    this.zoomLabel.addEventListener('click', () => this.resetZoom());
    const btnIn = document.createElement('button');
    btnIn.type = 'button';
    btnIn.textContent = '+';
    btnIn.title = 'Zoom in (+)';
    btnIn.addEventListener('click', () => this.zoomBy(1.18));
    zoomGroup.append(btnOut, this.zoomLabel, btnIn);

    const btnFit = document.createElement('button');
    btnFit.type = 'button';
    btnFit.className = 'dock-btn';
    btnFit.textContent = 'Fit';
    btnFit.title = 'Fit API flow to viewport (0)';
    btnFit.addEventListener('click', () => this.fitToView(true));

    const btnResetLayout = document.createElement('button');
    btnResetLayout.type = 'button';
    btnResetLayout.className = 'dock-btn';
    btnResetLayout.textContent = 'Reset';
    btnResetLayout.title = 'Reset custom card positions to auto masonry layout';
    btnResetLayout.addEventListener('click', () => {
      this.customPositions.clear();
      this.renderContent();
      requestAnimationFrame(() => this.fitToView(true));
    });

    this.statsLabel = document.createElement('span');
    this.statsLabel.className = 'api-dock-stats';
    this.dock.append(zoomGroup, btnFit, btnResetLayout, this.statsLabel);

    // Bottom-right interactive minimap
    this.minimapWrap = document.createElement('div');
    this.minimapWrap.className = 'minimap-wrap erd-minimap api-minimap';
    this.minimapToggle = document.createElement('button');
    this.minimapToggle.type = 'button';
    this.minimapToggle.className = 'minimap-toggle';
    this.minimapToggle.textContent = '×';
    this.minimapToggle.title = 'Collapse minimap';
    this.minimapToggle.addEventListener('click', () => {
      this.minimapCollapsed = !this.minimapCollapsed;
      this.minimapWrap.classList.toggle('collapsed', this.minimapCollapsed);
      this.minimapToggle.textContent = this.minimapCollapsed ? 'Map' : '×';
      this.minimapToggle.title = this.minimapCollapsed ? 'Show minimap' : 'Collapse minimap';
      if (!this.minimapCollapsed) this.scheduleMinimapRender();
    });
    this.minimapSvg = document.createElementNS(SVG_NS, 'svg');
    this.minimapSvg.classList.add('erd-minimap-svg', 'api-minimap-svg');
    this.minimapSvg.setAttribute('width', '196');
    this.minimapSvg.setAttribute('height', '124');
    this.minimapSvg.setAttribute('role', 'img');
    this.minimapSvg.setAttribute('aria-label', 'API canvas minimap');
    this.minimapWrap.append(this.minimapSvg, this.minimapToggle);

    const panFromMinimap = (e: PointerEvent) => {
      const rect = this.minimapSvg.getBoundingClientRect();
      const { minX, minY, scale } = this.minimapBounds;
      if (scale <= 0) return;
      const worldX = (e.clientX - rect.left) / scale + minX;
      const worldY = (e.clientY - rect.top) / scale + minY;
      this.camX = this.viewport.clientWidth / 2 - worldX * this.zoom;
      this.camY = this.viewport.clientHeight / 2 - worldY * this.zoom;
      this.targetCamX = this.camX;
      this.targetCamY = this.camY;
      this.applyCameraImmediate();
    };
    this.minimapSvg.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.minimapPanning = true;
      this.minimapSvg.setPointerCapture(e.pointerId);
      panFromMinimap(e);
    });
    this.minimapSvg.addEventListener('pointermove', (e) => {
      if (this.minimapPanning) panFromMinimap(e);
    });
    const endMini = () => {
      this.minimapPanning = false;
    };
    this.minimapSvg.addEventListener('pointerup', endMini);
    this.minimapSvg.addEventListener('pointercancel', endMini);

    // Tabbed Endpoint Workbench Inspector
    this.inspector = document.createElement('aside');
    this.inspector.className = 'api-inspector api-workbench hidden';
    this.inspector.setAttribute('aria-label', 'API Endpoint Workbench');

    const inspHeader = document.createElement('div');
    inspHeader.className = 'insp-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'insp-title-wrap';
    this.inspectorTitle = document.createElement('div');
    this.inspectorTitle.className = 'insp-filename';
    this.inspectorSub = document.createElement('div');
    this.inspectorSub.className = 'insp-path';
    titleWrap.append(this.inspectorTitle, this.inspectorSub);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'insp-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close Workbench (Esc)';
    closeBtn.addEventListener('click', () => {
      this.selectedId = null;
      this.activeBlast = null;
      this.inspector.classList.add('hidden');
      this.applyCanvasHighlights();
      if (this.viewMode === 'catalog') this.renderCatalogView();
      this.scheduleMinimapRender();
    });
    inspHeader.append(titleWrap, closeBtn);

    this.inspectorTabsEl = document.createElement('div');
    this.inspectorTabsEl.className = 'api-wb-tabs';
    this.inspectorTabsEl.setAttribute('role', 'tablist');
    this.inspectorBody = document.createElement('div');
    this.inspectorBody.className = 'insp-body api-wb-body';
    this.inspectorBody.setAttribute('role', 'tabpanel');
    this.inspectorBody.id = 'api-wb-tabpanel';
    this.inspector.append(inspHeader, this.inspectorTabsEl, this.inspectorBody);

    this.modalBackdrop = document.createElement('div');
    this.modalBackdrop.className = 'prompt-backdrop hidden';
    this.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === this.modalBackdrop) this.closeModal();
    });

    this.root.append(
      this.liveRegion,
      this.toolbar,
      this.statusBanner,
      this.lensLegend,
      this.viewport,
      this.listContent,
      this.edgeTooltip,
      this.contextMenu,
      this.multiBar,
      this.dock,
      this.minimapWrap,
      this.inspector,
      this.modalBackdrop
    );

    this.bindViewportEvents();
    this.applyCameraImmediate();
    this.renderToolbar();
    this.renderContent();
  }

  private announce(message: string): void {
    this.liveRegion.textContent = '';
    requestAnimationFrame(() => {
      this.liveRegion.textContent = message;
    });
  }

  private get activeBaseUrl(): string {
    return this.envs.find((e) => e.name === this.activeEnvName)?.baseUrl ?? 'http://127.0.0.1:3000';
  }

  // -------------------------------------------------------------------------
  // Public API (consumed by main.ts)
  // -------------------------------------------------------------------------

  public setCatalog(catalog: ApiCatalogResult): void {
    const isFirstLoad = !this.catalog;
    this.catalog = catalog;
    this.staleReason = null;
    this.renderStatusBanner();
    if (this.selectedId && !catalog.endpoints.some((e) => e.id === this.selectedId)) {
      this.selectedId = null;
      this.inspector.classList.add('hidden');
    }
    this.renderToolbar();
    this.renderContent();
    if (isFirstLoad && !this.hasAutoFitted && this.viewMode === 'canvas') {
      this.hasAutoFitted = true;
      requestAnimationFrame(() => this.fitToView(false));
    }
    if (this.selectedId) {
      this.renderInspector();
    }
  }

  public setMetadata(apiNotes: Record<string, string>, apiViews: SavedApiView[] = []): void {
    this.apiNotes = apiNotes;
    this.apiViews = apiViews;
    this.renderToolbar();
    this.updateRowBadges();
    if (this.selectedId) {
      this.renderInspector();
    }
  }

  public markStale(reason: string): void {
    if (!this.catalog) return;
    this.staleReason = reason;
    this.renderStatusBanner();
  }

  public setDiffOverlay(baseRef: string, files: string[]): void {
    this.diffBaseRef = baseRef;
    this.diffChangedFiles = new Set(files);
    this.renderToolbar();
    this.applyCanvasHighlights();
  }

  public setBlastRadius(blast: ApiBlastRadiusResult): void {
    this.activeBlast = blast;
    if (this.selectedId === blast.endpointId) {
      this.renderInspector();
    }
  }

  public setRunResponse(res: ApiRunResponsePayload): void {
    this.lastResponses.set(res.endpointId, res);
    this.batchStatuses.set(res.endpointId, { ok: res.ok, status: res.status, ms: res.durationMs });
    this.updateRowBadges();
    if (this.selectedId === res.endpointId) {
      this.renderInspector();
    }
  }

  public markSnapshotSaved(endpointId: string): void {
    this.savedSnapshotIds.add(endpointId);
    this.updateRowBadges();
  }

  public setSnapshotDiff(diff: ApiSnapshotDiffResult): void {
    if (diff.hasSnapshot) this.savedSnapshotIds.add(diff.endpointId);
    this.lastDiffs.set(diff.endpointId, diff);
    this.updateRowBadges();
    if (this.selectedId === diff.endpointId) {
      this.renderInspector();
    }
  }

  public recordRuntimeEvent(ev: RuntimeRequestEvent): void {
    const key = `${ev.method.toUpperCase()} ${ev.normalizedPath}`;
    const prev = this.runtimeMetrics.get(key) ?? { count: 0, totalMs: 0, errors: 0, lastStatus: 200 };
    prev.count += 1;
    prev.totalMs += ev.durationMs;
    if (ev.status >= 400) prev.errors += 1;
    prev.lastStatus = ev.status;
    this.runtimeMetrics.set(key, prev);

    const ep = this.catalog?.endpoints.find(
      (e) => `${e.method.toUpperCase()} ${e.normalizedPath}` === key
    );
    if (ep) {
      const row = this.endpointRowEls.get(ep.id);
      if (row) {
        let badge = row.querySelector<HTMLElement>('.api-live-pill');
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'api-live-pill';
          row.querySelector('.api-row-right')?.prepend(badge);
        }
        const avg = Math.round(prev.totalMs / prev.count);
        badge.textContent = `${prev.count}·${avg}ms`;
        badge.classList.toggle('err', prev.errors > 0);
        row.classList.remove('api-pulse');
        void row.offsetWidth;
        row.classList.add('api-pulse');
      }
      if (this.activeLens === 'live') {
        this.applyCanvasHighlights();
      }
      for (const edge of this.renderedEdges) {
        if (edge.endpointIds.has(ep.id)) {
          edge.path.classList.remove('api-edge-pulse');
          void edge.path.getBoundingClientRect();
          edge.path.classList.add('api-edge-pulse');
        }
      }
    }
  }

  private getMetricForEndpoint(ep: ApiEndpoint) {
    return this.runtimeMetrics.get(`${ep.method.toUpperCase()} ${ep.normalizedPath}`) ?? null;
  }

  // Non-destructive search: keeps layout intact, dims non-matches, highlights matches (#8)
  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
    if (this.viewMode === 'catalog') {
      this.renderCatalogView();
    } else {
      this.applyCanvasHighlights();
      this.scheduleMinimapRender();
    }
  }

  public focusFirstMatch(): void {
    if (!this.searchQuery || !this.catalog) return;
    const match = this.catalog.endpoints.find((ep) => this.matchesSearch(ep));
    if (match) this.selectEndpoint(match.id);
  }

  public focusEndpointById(id: string): void {
    if (!this.catalog?.endpoints.some((e) => e.id === id)) return;
    this.selectEndpoint(id);
  }

  public handleFitToView(): void {
    this.fitToView(true);
  }

  public handleZoomBy(factor: number): void {
    this.zoomBy(factor);
  }

  public handleArrowNav(dir: 1 | -1): boolean {
    if (!this.catalog) return false;
    const eps = this.visibleEndpoints();
    if (eps.length === 0) return false;
    const idx = this.selectedId ? eps.findIndex((e) => e.id === this.selectedId) : -1;
    const next = idx < 0 ? 0 : (idx + dir + eps.length) % eps.length;
    this.selectEndpoint(eps[next].id);
    return true;
  }

  public handleFocusWorkbench(): boolean {
    if (this.inspector.classList.contains('hidden')) return false;
    const active = this.inspectorTabsEl.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (active) {
      active.focus();
      return true;
    }
    return false;
  }

  public isModalOpen(): boolean {
    return !this.modalBackdrop.classList.contains('hidden');
  }

  public isMenuOpen(): boolean {
    return !this.contextMenu.classList.contains('hidden');
  }

  public handleEscape(): boolean {
    if (!this.contextMenu.classList.contains('hidden')) {
      this.contextMenu.classList.add('hidden');
      this.lastMenuTrigger?.focus();
      this.lastMenuTrigger = null;
      return true;
    }
    if (!this.modalBackdrop.classList.contains('hidden')) {
      this.closeModal();
      return true;
    }
    if (this.filtersOpen) {
      this.filtersOpen = false;
      this.renderToolbar();
      this.filtersBtnRef?.focus();
      return true;
    }
    if (this.activeTracePath) {
      this.activeTracePath = null;
      this.renderStatusBanner();
      this.applyCanvasHighlights();
      return true;
    }
    if (this.multiSelected.size > 0) {
      this.multiSelected.clear();
      this.renderMultiBar();
      this.applyCanvasHighlights();
      return true;
    }
    if (this.selectedId) {
      this.selectedId = null;
      this.activeBlast = null;
      this.inspector.classList.add('hidden');
      this.applyCanvasHighlights();
      if (this.viewMode === 'catalog') this.renderCatalogView();
      this.scheduleMinimapRender();
      return true;
    }
    if (this.activeFilter !== 'all' || this.protocolFilter !== 'all' || this.authFilter !== 'all') {
      this.activeFilter = 'all';
      this.protocolFilter = 'all';
      this.authFilter = 'all';
      this.renderToolbar();
      this.renderContent();
      return true;
    }
    return false;
  }

  public handleSpaceQuickPeek(): boolean {
    const ep = this.getSelectedEndpoint();
    if (!ep) return false;
    this.cb.onQuickPeek(ep.filePath, ep.line);
    return true;
  }

  public triggerBlastForSelected(): boolean {
    const ep = this.getSelectedEndpoint();
    if (!ep) return false;
    this.activeInspectorTab = 'blast';
    this.cb.onRequestBlastRadius(ep.id);
    this.renderInspector();
    return true;
  }

  // Rich Command Palette items (#13)
  public getPaletteItems(): Array<{ label: string; detail: string; action: () => void }> {
    const items: Array<{ label: string; detail: string; action: () => void }> = [];
    if (this.catalog) {
      for (const ep of this.catalog.endpoints) {
        items.push({
          label: `${ep.method} ${ep.rawPath}`,
          detail: `${ep.framework} · ${ep.serviceScope} · ${fileBasename(ep.filePath)}:${ep.line}`,
          action: () => this.selectEndpoint(ep.id),
        });
      }
    }
    items.push(
      { label: 'API: Switch to Flow Lens', detail: 'Lens', action: () => this.setLens('flow') },
      { label: 'API: Switch to Auth Lens', detail: 'Lens', action: () => this.setLens('auth') },
      { label: 'API: Switch to PII Lens', detail: 'Lens', action: () => this.setLens('pii') },
      { label: 'API: Switch to Versions Lens', detail: 'Lens', action: () => this.setLens('versions') },
      { label: 'API: Switch to Live Traffic Lens', detail: 'Lens', action: () => this.setLens('live') },
      { label: 'API: Show Dangling Calls', detail: 'Filter', action: () => { this.activeFilter = 'dangling'; this.renderToolbar(); this.renderContent(); } },
      { label: 'API: Show Missing Auth', detail: 'Filter', action: () => { this.activeFilter = 'missing-auth'; this.renderToolbar(); this.renderContent(); } },
      { label: 'API: Show PII Exposure', detail: 'Filter', action: () => { this.activeFilter = 'pii-exposure'; this.renderToolbar(); this.renderContent(); } },
      { label: 'API: Show Outbound Dependencies', detail: 'Filter', action: () => { this.activeFilter = 'outbound-no-timeout'; this.renderToolbar(); this.renderContent(); } },
      { label: 'API: Trace Caller → DB Path', detail: 'Action', action: () => this.openTracePathModal() },
      { label: 'API: Run Safe GETs (Smoke Test)', detail: 'Action', action: () => this.runBatchSafeGets() },
      { label: 'API: Collapse / Expand All Groups', detail: 'View', action: () => this.toggleCollapseAll() },
      { label: 'API: Reset Card Layout', detail: 'View', action: () => { this.customPositions.clear(); this.renderContent(); requestAnimationFrame(() => this.fitToView(true)); } },
      { label: 'API: Export OpenAPI JSON', detail: 'Export', action: () => this.cb.onExport('openapi-json') },
      { label: 'API: Export OpenAPI YAML', detail: 'Export', action: () => this.cb.onExport('openapi-yaml') },
      { label: 'API: Export .http Collection', detail: 'Export', action: () => this.cb.onExport('http') },
      { label: 'API: Export Mermaid Diagram', detail: 'Export', action: () => this.cb.onExport('mermaid') },
      { label: 'API: Rescan Endpoints', detail: 'Action', action: () => this.cb.onRescan() }
    );
    return items;
  }

  private setLens(lens: ApiLens): void {
    this.viewMode = 'canvas';
    this.activeLens = lens;
    this.renderToolbar();
    this.renderContent();
    this.announce(`Switched to ${lens} lens`);
  }

  private toggleCollapseAll(): void {
    const keys = Array.from(this.groupCardEls.keys());
    if (this.collapsedGroups.size >= keys.length && keys.length > 0) {
      this.collapsedGroups.clear();
    } else {
      for (const k of keys) this.collapsedGroups.add(k);
    }
    this.renderToolbar();
    this.renderContent();
  }

  // -------------------------------------------------------------------------
  // Filtering & Selection Helpers
  // -------------------------------------------------------------------------

  private getSelectedEndpoint(): ApiEndpoint | null {
    if (!this.catalog || !this.selectedId) return null;
    return this.catalog.endpoints.find((e) => e.id === this.selectedId) ?? null;
  }

  private matchesSearch(ep: ApiEndpoint): boolean {
    if (!this.searchQuery) return true;
    const hay = `${ep.method} ${ep.rawPath} ${ep.filePath} ${ep.framework} ${ep.serviceScope} ${ep.handlerName} ${ep.protocol}`.toLowerCase();
    return hay.includes(this.searchQuery);
  }

  private diagnosticsForEndpoint(id: string): ApiDiagnostic[] {
    if (!this.catalog) return [];
    return this.catalog.diagnostics.filter((d) => d.endpointId === id);
  }

  // Endpoints structurally included in the current view (Saved View + Service + Protocol + Auth + Diagnostic)
  private visibleEndpoints(): ApiEndpoint[] {
    if (!this.catalog) return [];
    const activeView = this.activeViewName
      ? this.apiViews.find((v) => v.name === this.activeViewName)
      : null;
    const viewSet = activeView ? new Set(activeView.endpointIds) : null;

    return this.catalog.endpoints.filter((ep) => {
      if (viewSet && !viewSet.has(ep.id)) return false;
      if (this.serviceFilter !== 'all' && ep.serviceScope !== this.serviceFilter) return false;
      if (this.protocolFilter !== 'all' && ep.protocol !== this.protocolFilter) return false;
      if (this.authFilter !== 'all' && ep.auth.level !== this.authFilter) return false;
      if (this.activeFilter === 'deprecated' && !ep.deprecated) return false;
      if (this.activeFilter === 'live' && !this.getMetricForEndpoint(ep)) return false;
      if (
        this.activeFilter !== 'all' &&
        this.activeFilter !== 'dangling' &&
        this.activeFilter !== 'outbound-no-timeout' &&
        this.activeFilter !== 'deprecated' &&
        this.activeFilter !== 'live'
      ) {
        if (!this.diagnosticsForEndpoint(ep.id).some((d) => d.kind === this.activeFilter)) {
          return false;
        }
      }
      return true;
    });
  }

  private selectEndpoint(id: string, additive = false, focusWorkbench = false): void {
    if (additive) {
      if (this.multiSelected.has(id)) this.multiSelected.delete(id);
      else this.multiSelected.add(id);
      this.renderMultiBar();
      this.applyCanvasHighlights();
      this.announce(`${this.multiSelected.size} endpoint${this.multiSelected.size === 1 ? '' : 's'} selected`);
      return;
    }
    const changed = this.selectedId !== id;
    this.selectedId = id;
    if (changed) this.activeBlast = null;

    const groupKey = this.endpointToGroup.get(id);
    if (groupKey && this.collapsedGroups.has(groupKey)) {
      this.collapsedGroups.delete(groupKey);
      this.renderContent();
    } else if (this.viewMode === 'catalog') {
      this.renderCatalogView();
    } else {
      this.applyCanvasHighlights();
    }

    this.inspector.classList.remove('hidden');
    if (this.activeInspectorTab === 'blast' && (!this.activeBlast || this.activeBlast.endpointId !== id)) {
      this.cb.onRequestBlastRadius(id);
    }
    this.renderInspector();
    this.panEndpointIntoView(id);
    this.scheduleMinimapRender();
    const ep = this.getSelectedEndpoint();
    if (ep) this.announce(`Selected ${ep.method} ${ep.rawPath}`);
    if (focusWorkbench) this.handleFocusWorkbench();
  }

  // -------------------------------------------------------------------------
  // Viewport Pan, Zoom, Card Drag & Context Menu
  // -------------------------------------------------------------------------

  private bindViewportEvents(): void {
    this.viewport.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      this.contextMenu.classList.add('hidden');
      const target = e.target as HTMLElement;
      if (target.closest('button, input, textarea, a, .api-ep-row, .api-node-card, .api-group-card')) {
        return;
      }
      this.isPanning = true;
      this.panStartX = e.clientX;
      this.panStartY = e.clientY;
      this.panOriginX = this.camX;
      this.panOriginY = this.camY;
      this.viewport.classList.add('panning');
    });

    window.addEventListener('mousemove', (e) => {
      if (this.dragNode) {
        const dx = (e.clientX - this.dragNode.startX) / this.zoom;
        const dy = (e.clientY - this.dragNode.startY) / this.zoom;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) this.dragNode.moved = true;
        if (this.dragNode.moved) {
          const nx = Math.round(this.dragNode.origX + dx);
          const ny = Math.round(this.dragNode.origY + dy);
          this.dragNode.el.style.left = `${nx}px`;
          this.dragNode.el.style.top = `${ny}px`;
          this.customPositions.set(this.dragNode.key, { x: nx, y: ny });
          this.recomputeEdgePaths();
          const box = this.minimapBoxes.find((b) => b.key === this.dragNode!.key);
          if (box) {
            box.x = nx;
            box.y = ny;
          }
          this.scheduleMinimapRender();
        }
        return;
      }
      if (!this.isPanning) return;
      this.camX = this.panOriginX + (e.clientX - this.panStartX);
      this.camY = this.panOriginY + (e.clientY - this.panStartY);
      this.targetCamX = this.camX;
      this.targetCamY = this.camY;
      this.applyCameraImmediate();
    });

    window.addEventListener('mouseup', () => {
      if (this.dragNode) {
        const wasMoved = this.dragNode.moved;
        this.dragNode.el.classList.remove('dragging');
        this.dragNode = null;
        if (wasMoved) {
          this.updateWorldBoundsFromDom();
          this.scheduleMinimapRender();
        }
      }
      if (this.isPanning) {
        this.isPanning = false;
        this.viewport.classList.remove('panning');
      }
    });

    this.viewport.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.wheelNav.isTrackpadPan(e)) {
          const deltaX = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
          const deltaY = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
          this.wheelZoomTarget = null;
          this.camX -= deltaX;
          this.camY -= deltaY;
          this.targetCamX = this.camX;
          this.targetCamY = this.camY;
          this.applyCameraImmediate();
          return;
        }
        const rect = this.viewport.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const clampedDelta = Math.max(-100, Math.min(100, e.deltaY));
        const sensitivity = e.ctrlKey || e.metaKey ? 0.006 : 0.0018;
        const factor = Math.exp(-clampedDelta * sensitivity);
        if (e.ctrlKey || e.metaKey) {
          this.wheelZoomTarget = null;
          this.zoomAt(mx, my, factor);
        } else {
          const baseZoom = this.wheelZoomTarget ? this.wheelZoomTarget.zoom : this.zoom;
          const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, baseZoom * factor));
          this.wheelZoomTarget = { mx, my, zoom: nextZoom };
          if (this.wheelZoomRafId === null) {
            const stepZoom = () => {
              const target = this.wheelZoomTarget;
              if (!target) {
                this.wheelZoomRafId = null;
                return;
              }
              const diff = target.zoom - this.zoom;
              if (Math.abs(diff) < 0.0015 * target.zoom) {
                this.zoomAt(target.mx, target.my, target.zoom / this.zoom);
                this.wheelZoomTarget = null;
                this.wheelZoomRafId = null;
              } else {
                const next = this.zoom + diff * 0.35;
                this.zoomAt(target.mx, target.my, next / this.zoom);
                this.wheelZoomRafId = requestAnimationFrame(stepZoom);
              }
            };
            this.wheelZoomRafId = requestAnimationFrame(stepZoom);
          }
        }
      },
      { passive: false }
    );

    document.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (this.filtersOpen && !target.closest('.api-subtoolbar .popover-anchor')) {
        this.filtersOpen = false;
        this.renderToolbar();
      }
      if (!this.contextMenu.classList.contains('hidden') && !target.closest('.api-context-menu')) {
        this.contextMenu.classList.add('hidden');
      }
    });
  }

  private attachDraggable(el: HTMLElement, key: string, handle?: HTMLElement): void {
    const target = handle ?? el;
    target.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button.api-node-jump, button.api-group-caret-btn')) return;
      this.dragNode = {
        key,
        el,
        startX: e.clientX,
        startY: e.clientY,
        origX: el.offsetLeft,
        origY: el.offsetTop,
        moved: false,
      };
      el.classList.add('dragging');
    });
    // Keyboard card nudge via Alt + Arrow keys (#7)
    target.addEventListener('keydown', (e) => {
      if (!e.altKey) return;
      const step = e.shiftKey ? 48 : 20;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else return;
      e.preventDefault();
      e.stopPropagation();
      const nx = el.offsetLeft + dx;
      const ny = el.offsetTop + dy;
      el.style.left = `${nx}px`;
      el.style.top = `${ny}px`;
      this.customPositions.set(key, { x: nx, y: ny });
      this.recomputeEdgePaths();
      const box = this.minimapBoxes.find((b) => b.key === key);
      if (box) { box.x = nx; box.y = ny; }
      this.updateWorldBoundsFromDom();
      this.scheduleMinimapRender();
      this.announce(`Moved card to ${nx}, ${ny}`);
    });
  }

  private openContextMenu(e: MouseEvent | KeyboardEvent, items: Array<{ label: string; action: () => void }>, trigger?: HTMLElement): void {
    e.preventDefault();
    e.stopPropagation();
    this.lastMenuTrigger = trigger ?? (document.activeElement as HTMLElement | null);
    this.contextMenu.innerHTML = '';
    const btns: HTMLButtonElement[] = [];
    for (const it of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'api-ctx-item';
      btn.setAttribute('role', 'menuitem');
      btn.textContent = it.label;
      btn.addEventListener('click', () => {
        this.contextMenu.classList.add('hidden');
        this.lastMenuTrigger?.focus();
        it.action();
      });
      btns.push(btn);
      this.contextMenu.appendChild(btn);
    }
    this.contextMenu.onkeydown = (ke) => {
      const idx = btns.indexOf(document.activeElement as HTMLButtonElement);
      if (ke.key === 'ArrowDown') {
        ke.preventDefault();
        btns[(idx + 1) % btns.length]?.focus();
      } else if (ke.key === 'ArrowUp') {
        ke.preventDefault();
        btns[(idx - 1 + btns.length) % btns.length]?.focus();
      } else if (ke.key === 'Home') {
        ke.preventDefault();
        btns[0]?.focus();
      } else if (ke.key === 'End') {
        ke.preventDefault();
        btns[btns.length - 1]?.focus();
      }
    };
    const anchorRect = trigger?.getBoundingClientRect();
    const rawX = e instanceof MouseEvent && e.clientX > 0 ? e.clientX : (anchorRect?.left ?? 100);
    const rawY = e instanceof MouseEvent && e.clientY > 0 ? e.clientY : (anchorRect?.bottom ?? 100);
    const left = Math.min(rawX, window.innerWidth - 210);
    const top = Math.min(rawY, window.innerHeight - items.length * 34 - 20);
    this.contextMenu.style.left = `${Math.max(8, left)}px`;
    this.contextMenu.style.top = `${Math.max(8, top)}px`;
    this.contextMenu.classList.remove('hidden');
    requestAnimationFrame(() => btns[0]?.focus());
  }

  private recomputeEdgePaths(): void {
    const getNodeEl = (kind: EdgeRef['sourceKind'], key: string): HTMLElement | null => {
      if (kind === 'caller') return this.callerEls.get(key) ?? null;
      if (kind === 'group') return this.groupCardEls.get(key) ?? null;
      return this.targetEls.get(key) ?? null;
    };
    for (const edge of this.renderedEdges) {
      const sEl = getNodeEl(edge.sourceKind, edge.sourceKey);
      const dEl = getNodeEl(edge.destKind, edge.destKey);
      if (!sEl || !dEl) continue;

      let x1 = sEl.offsetLeft + sEl.offsetWidth;
      let y1 = sEl.offsetTop + sEl.offsetHeight / 2;
      if (edge.sourceKind === 'group' && edge.endpointId) {
        const row = this.endpointRowEls.get(edge.endpointId);
        if (row) y1 = sEl.offsetTop + row.offsetTop + row.offsetHeight / 2;
      }

      let x2 = dEl.offsetLeft;
      let y2 = dEl.offsetTop + dEl.offsetHeight / 2;
      if (edge.destKind === 'group' && edge.endpointId) {
        const row = this.endpointRowEls.get(edge.endpointId);
        if (row) y2 = dEl.offsetTop + row.offsetTop + row.offsetHeight / 2;
      }

      const d = bezierPath(x1, y1, x2, y2);
      edge.path.setAttribute('d', d);
      edge.hit.setAttribute('d', d);
    }
  }

  private updateWorldBoundsFromDom(): void {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const scan = (el: HTMLElement) => {
      minX = Math.min(minX, el.offsetLeft);
      minY = Math.min(minY, el.offsetTop);
      maxX = Math.max(maxX, el.offsetLeft + el.offsetWidth);
      maxY = Math.max(maxY, el.offsetTop + el.offsetHeight);
    };
    for (const el of this.callerEls.values()) scan(el);
    for (const el of this.groupCardEls.values()) scan(el);
    for (const el of this.targetEls.values()) scan(el);
    if (Number.isFinite(minX)) {
      this.worldBounds = { minX: minX - 24, minY: Math.min(LANE_HEADER_Y - 10, minY - 24), maxX: maxX + 40, maxY: maxY + 40 };
      this.edgesSvg.setAttribute('width', String(this.worldBounds.maxX + 200));
      this.edgesSvg.setAttribute('height', String(this.worldBounds.maxY + 200));
    }
  }

  private zoomAt(screenX: number, screenY: number, factor: number): void {
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    const worldX = (screenX - this.camX) / this.zoom;
    const worldY = (screenY - this.camY) / this.zoom;
    this.zoom = nextZoom;
    this.camX = screenX - worldX * nextZoom;
    this.camY = screenY - worldY * nextZoom;
    this.targetZoom = this.zoom;
    this.targetCamX = this.camX;
    this.targetCamY = this.camY;
    this.applyCameraImmediate();
  }

  private zoomBy(factor: number): void {
    const rect = this.viewport.getBoundingClientRect();
    this.zoomAt(rect.width / 2, rect.height / 2, factor);
  }

  private resetZoom(): void {
    this.animateCamera(36, 84, 1);
  }

  private fitToView(animate: boolean): void {
    const rect = this.viewport.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const inspectorW = this.inspector.classList.contains('hidden') ? 0 : 428;
    const availW = Math.max(320, rect.width - inspectorW - 48);
    const availH = Math.max(240, rect.height - 150);

    const contentW = Math.max(300, this.worldBounds.maxX - this.worldBounds.minX);
    const contentH = Math.max(200, this.worldBounds.maxY - this.worldBounds.minY);
    const z = Math.min(1.08, Math.max(MIN_ZOOM, Math.min(availW / contentW, availH / contentH)));
    const cx = 24 + (availW - contentW * z) / 2 - this.worldBounds.minX * z;
    const cy = 96 + Math.max(0, (availH - contentH * z) / 2) - this.worldBounds.minY * z;

    if (animate) this.animateCamera(cx, cy, z);
    else {
      this.camX = cx;
      this.camY = cy;
      this.zoom = z;
      this.targetCamX = cx;
      this.targetCamY = cy;
      this.targetZoom = z;
      this.applyCameraImmediate();
    }
  }

  private panEndpointIntoView(endpointId: string): void {
    if (this.viewMode !== 'canvas') return;
    const row = this.endpointRowEls.get(endpointId);
    if (!row) return;
    const groupCard = row.closest<HTMLElement>('.api-group-card');
    if (!groupCard) return;

    const worldX = groupCard.offsetLeft + groupCard.offsetWidth / 2;
    const worldY = groupCard.offsetTop + row.offsetTop + row.offsetHeight / 2;
    const screenX = this.camX + worldX * this.zoom;
    const screenY = this.camY + worldY * this.zoom;

    const rect = this.viewport.getBoundingClientRect();
    const rightLimit = rect.width - (this.inspector.classList.contains('hidden') ? 40 : 444);
    if (screenX < 80 || screenX > rightLimit || screenY < 120 || screenY > rect.height - 80) {
      this.animateCamera(Math.max(180, rightLimit / 2) - worldX * this.zoom, rect.height / 2 - worldY * this.zoom, this.zoom);
    }
  }

  private animateCamera(x: number, y: number, z: number): void {
    this.targetCamX = x;
    this.targetCamY = y;
    this.targetZoom = z;
    if (prefersReducedMotion()) {
      this.camX = x;
      this.camY = y;
      this.zoom = z;
      this.applyCameraImmediate();
      return;
    }
    if (this.animRafId !== null) return;
    const step = () => {
      this.camX += (this.targetCamX - this.camX) * 0.22;
      this.camY += (this.targetCamY - this.camY) * 0.22;
      this.zoom += (this.targetZoom - this.zoom) * 0.22;
      this.applyCameraImmediate();
      const done =
        Math.abs(this.targetCamX - this.camX) < 0.5 &&
        Math.abs(this.targetCamY - this.camY) < 0.5 &&
        Math.abs(this.targetZoom - this.zoom) < 0.004;
      if (done) {
        this.camX = this.targetCamX;
        this.camY = this.targetCamY;
        this.zoom = this.targetZoom;
        this.applyCameraImmediate();
        this.animRafId = null;
      } else {
        this.animRafId = requestAnimationFrame(step);
      }
    };
    this.animRafId = requestAnimationFrame(step);
  }

  public setNavMode(mode: NavMode): void {
    this.wheelNav.setNavMode(mode);
  }

  private applyCameraImmediate(): void {
    this.world.style.transform = `translate3d(${this.camX}px, ${this.camY}px, 0) scale(${this.zoom})`;
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.scheduleMinimapRender(false);
  }

  private scheduleMinimapRender(staticDirty = true): void {
    if (staticDirty) {
      this.minimapStaticDirty = true;
    }
    if (this.minimapRafId !== null) return;
    this.minimapRafId = requestAnimationFrame(() => {
      this.minimapRafId = null;
      this.renderMinimap();
    });
  }

  private renderMinimap(): void {
    if (this.minimapCollapsed || this.minimapWrap.classList.contains('hidden')) return;
    if (this.minimapBoxes.length === 0) {
      this.minimapSvg.innerHTML = '';
      this.minimapVpRect = null;
      this.minimapStaticDirty = true;
      return;
    }

    const w = 196, h = 124, pad = 60;
    const { minX, minY, maxX, maxY } = this.worldBounds;
    const worldW = Math.max(240, maxX - minX + pad * 2);
    const worldH = Math.max(160, maxY - minY + pad * 2);
    const scale = Math.min(w / worldW, h / worldH);
    const effMinX = minX - pad - (w - worldW * scale) / 2 / scale;
    const effMinY = minY - pad - (h - worldH * scale) / 2 / scale;
    this.minimapBounds = { minX: effMinX, minY: effMinY, scale, w, h };

    if (this.minimapStaticDirty || !this.minimapVpRect) {
      this.minimapStaticDirty = false;
      const selectedGroup = this.selectedId ? this.endpointToGroup.get(this.selectedId) : undefined;
      this.minimapSvg.innerHTML = '';

      for (const edge of this.renderedEdges) {
        const d = edge.path.getAttribute('d');
        if (!d) continue;
        const m = d.match(/M\s*([-\d.]+)\s+([-\d.]+).*?([-\d.]+)\s+([-\d.]+)\s*$/);
        if (!m) continue;
        const l = document.createElementNS(SVG_NS, 'line');
        l.setAttribute('x1', String((Number(m[1]) - effMinX) * scale));
        l.setAttribute('y1', String((Number(m[2]) - effMinY) * scale));
        l.setAttribute('x2', String((Number(m[3]) - effMinX) * scale));
        l.setAttribute('y2', String((Number(m[4]) - effMinY) * scale));
        l.setAttribute('class', 'erd-mini-edge');
        this.minimapSvg.appendChild(l);
      }

      for (const b of this.minimapBoxes) {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String((b.x - effMinX) * scale));
        rect.setAttribute('y', String((b.y - effMinY) * scale));
        rect.setAttribute('width', String(Math.max(4, b.w * scale)));
        rect.setAttribute('height', String(Math.max(3, b.h * scale)));
        rect.setAttribute('rx', '2');
        const isSelected = Boolean(selectedGroup && b.groupKey === selectedGroup);
        rect.setAttribute('class', `api-mini-node api-mini-${b.kind}${isSelected ? ' selected' : ''}`);
        this.minimapSvg.appendChild(rect);
      }

      const vp = document.createElementNS(SVG_NS, 'rect');
      vp.setAttribute('rx', '2');
      vp.setAttribute('class', 'erd-mini-viewport');
      this.minimapSvg.appendChild(vp);
      this.minimapVpRect = vp;
    }

    if (this.minimapVpRect && this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) {
      this.minimapVpRect.setAttribute('x', String((-this.camX / this.zoom - effMinX) * scale));
      this.minimapVpRect.setAttribute('y', String((-this.camY / this.zoom - effMinY) * scale));
      this.minimapVpRect.setAttribute('width', String(Math.max(10, (this.viewport.clientWidth / this.zoom) * scale)));
      this.minimapVpRect.setAttribute('height', String(Math.max(8, (this.viewport.clientHeight / this.zoom) * scale)));
    }
  }

  // -------------------------------------------------------------------------
  // Toolbar, Status Banner & Legend
  // -------------------------------------------------------------------------

  private renderStatusBanner(): void {
    const items: HTMLElement[] = [];
    if (this.staleReason) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'api-banner-pill stale';
      pill.textContent = `Stale (${this.staleReason}) — Rescan`;
      pill.addEventListener('click', () => this.cb.onRescan());
      items.push(pill);
    }
    if (this.activeTracePath) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'api-banner-pill trace';
      pill.textContent = `Path: ${fileBasename(this.activeTracePath.callerFile)} → ${this.activeTracePath.table} (${this.activeTracePath.endpointIds.size} ep) ×`;
      pill.addEventListener('click', () => {
        this.activeTracePath = null;
        this.renderStatusBanner();
        this.applyCanvasHighlights();
      });
      items.push(pill);
    }
    this.statusBanner.innerHTML = '';
    if (items.length === 0) {
      this.statusBanner.classList.add('hidden');
      return;
    }
    for (const el of items) this.statusBanner.appendChild(el);
    this.statusBanner.classList.remove('hidden');
  }

  private renderMultiBar(): void {
    if (this.multiSelected.size === 0) {
      this.multiBar.classList.add('hidden');
      return;
    }
    const eps = (this.catalog?.endpoints ?? []).filter((e) => this.multiSelected.has(e.id));
    const tables = new Set<string>();
    for (const ep of eps) for (const t of ep.touchedTables) tables.add(t.table);

    this.multiBar.innerHTML = '';
    const lbl = document.createElement('span');
    lbl.className = 'api-multi-count';
    lbl.textContent = `${eps.length} selected · ${tables.size} DB table${tables.size === 1 ? '' : 's'}`;

    const expHttp = document.createElement('button');
    expHttp.type = 'button';
    expHttp.className = 'erd-tool-btn';
    expHttp.textContent = 'Export .http';
    expHttp.addEventListener('click', () =>
      this.cb.onExportFile('subset.http', buildSubsetHttp(eps, this.activeBaseUrl))
    );

    const expMmd = document.createElement('button');
    expMmd.type = 'button';
    expMmd.className = 'erd-tool-btn';
    expMmd.textContent = 'Copy Mermaid';
    expMmd.addEventListener('click', () =>
      this.cb.onCopyText(buildSubsetMermaid(eps), `${eps.length} endpoints Mermaid`)
    );

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'erd-tool-btn';
    clear.textContent = 'Clear';
    clear.addEventListener('click', () => {
      this.multiSelected.clear();
      this.renderMultiBar();
      this.applyCanvasHighlights();
    });

    this.multiBar.append(lbl, expHttp, expMmd, clear);
    this.multiBar.classList.remove('hidden');
  }

  private renderToolbar(): void {
    this.toolbar.innerHTML = '';

    // 1. Mode switch: Canvas | Async | Catalog
    const modeSeg = document.createElement('div');
    modeSeg.className = 'layout-switch';
    for (const [id, label] of [
      ['canvas', 'Flow Canvas'],
      ['async', 'Async'],
      ['catalog', 'Catalog'],
    ] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.classList.toggle('active', this.viewMode === id);
      btn.addEventListener('click', () => {
        this.viewMode = id;
        if (this.activeFilter === 'dangling' || this.activeFilter === 'outbound-no-timeout') {
          this.activeFilter = 'all';
        }
        this.renderToolbar();
        this.renderContent();
        if (id === 'canvas' || id === 'async') {
          requestAnimationFrame(() => this.fitToView(true));
        }
      });
      modeSeg.appendChild(btn);
    }
    this.toolbar.appendChild(modeSeg);

    // 2. Lens switch (Canvas only)
    if (this.viewMode === 'canvas') {
      const lensSeg = document.createElement('div');
      lensSeg.className = 'layout-switch api-lens-switch';
      for (const [id, label] of [
        ['flow', 'Flow'],
        ['auth', 'Auth'],
        ['pii', 'PII'],
        ['versions', 'Versions'],
        ['live', 'Live'],
      ] as const) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.classList.toggle('active', this.activeLens === id);
        btn.addEventListener('click', () => this.setLens(id));
        lensSeg.appendChild(btn);
      }
      this.toolbar.appendChild(lensSeg);
    }

    // 3. Filters Popover (#1, #2, #5, #10, #16)
    if (this.catalog) {
      const filtersWrap = document.createElement('div');
      filtersWrap.className = 'popover-anchor';
      const hasActive =
        this.serviceFilter !== 'all' ||
        this.activeFilter !== 'all' ||
        this.protocolFilter !== 'all' ||
        this.authFilter !== 'all';
      const btnFilters = document.createElement('button');
      btnFilters.type = 'button';
      btnFilters.className = 'erd-tool-btn';
      btnFilters.setAttribute('aria-expanded', String(this.filtersOpen));
      btnFilters.setAttribute('aria-haspopup', 'dialog');
      btnFilters.innerHTML = `Filters${hasActive ? ' <span class="filter-dot"></span>' : ''}`;
      btnFilters.addEventListener('click', (e) => {
        e.stopPropagation();
        this.filtersOpen = !this.filtersOpen;
        this.renderToolbar();
        if (this.filtersOpen) {
          requestAnimationFrame(() => {
            this.toolbar.querySelector<HTMLElement>('.api-filters-pop button, .api-filters-pop .bb-select-trigger')?.focus();
          });
        } else {
          this.filtersBtnRef?.focus();
        }
      });
      this.filtersBtnRef = btnFilters;
      filtersWrap.appendChild(btnFilters);

      if (this.filtersOpen) {
        const pop = document.createElement('div');
        pop.className = 'popover-panel popover-left api-filters-pop';

        // Edge Display Mode (#2)
        const eSec = document.createElement('div');
        eSec.className = 'popover-section';
        eSec.innerHTML = '<div class="popover-title">Dependency Wires</div>';
        const eSeg = document.createElement('div');
        eSeg.className = 'seg-control';
        for (const [m, lbl] of [
          ['always', 'Always'],
          ['focus', 'Focus'],
          ['off', 'Off'],
        ] as const) {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = lbl;
          b.classList.toggle('active', this.edgeMode === m);
          b.addEventListener('click', () => {
            this.edgeMode = m;
            try { localStorage.setItem(EDGE_MODE_KEY, m); } catch { /* ignore */ }
            this.renderToolbar();
            this.applyCanvasHighlights();
          });
          eSeg.appendChild(b);
        }
        eSec.appendChild(eSeg);

        // Focus Depth (#5)
        const dRow = document.createElement('div');
        dRow.className = 'switch-row';
        dRow.innerHTML = '<span>Focus Depth</span>';
        const dSel = new CustomSelect({
          className: 'erd-tool-select',
          title: 'Focus neighborhood depth',
          ariaLabel: 'Focus neighborhood depth',
          value: this.focusDepth,
          options: [
            { value: 'all', label: 'All' },
            { value: '1', label: '1-hop' },
            { value: '2', label: '2-hop' },
          ],
        }).onChange((v) => {
          this.focusDepth = v as FocusDepth;
          this.applyCanvasHighlights();
        });
        dRow.appendChild(dSel.el);
        eSec.appendChild(dRow);
        pop.appendChild(eSec);

        // Diagnostics chips (#10)
        pop.appendChild(this.makePopSep());
        const fSec = document.createElement('div');
        fSec.className = 'popover-section';
        fSec.innerHTML = '<div class="popover-title">Diagnostic Filter</div>';
        const filters: Array<[ApiFilter, string, number]> = [
          ['all', 'All', this.catalog.endpoints.length],
          ['dangling', 'Dangling', this.catalog.unmatchedCalls.length],
          ['pii-exposure', 'PII', this.catalog.diagnostics.filter((d) => d.kind === 'pii-exposure').length],
          ['missing-auth', 'No Auth', this.catalog.diagnostics.filter((d) => d.kind === 'missing-auth').length],
          ['duplicate-route', 'Duplicates', this.catalog.diagnostics.filter((d) => d.kind === 'duplicate-route').length],
          ['orphaned-endpoint', 'Orphans', this.catalog.diagnostics.filter((d) => d.kind === 'orphaned-endpoint').length],
          ['deprecated', 'Deprecated', this.catalog.endpoints.filter((e) => e.deprecated).length],
          ['live', 'Live', this.catalog.endpoints.filter((e) => Boolean(this.getMetricForEndpoint(e))).length],
          ['outbound-no-timeout', 'Outbound', this.catalog.outboundDeps.length],
        ];
        const fRow = document.createElement('div');
        fRow.className = 'chip-grid';
        for (const [id, label, count] of filters) {
          if (id !== 'all' && count === 0) continue;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `chip ${this.activeFilter === id ? 'active' : ''}`;
          btn.textContent = `${label} ${count}`;
          btn.addEventListener('click', () => {
            this.activeFilter = id;
            this.renderToolbar();
            this.renderContent();
          });
          fRow.appendChild(btn);
        }
        fSec.appendChild(fRow);
        pop.appendChild(fSec);

        // Protocol filter chips (#10)
        const protos = Array.from(new Set(this.catalog.endpoints.map((e) => e.protocol))).sort();
        if (protos.length > 1) {
          pop.appendChild(this.makePopSep());
          const pSec = document.createElement('div');
          pSec.className = 'popover-section';
          pSec.innerHTML = '<div class="popover-title">Protocol</div>';
          const pGrid = document.createElement('div');
          pGrid.className = 'chip-grid';
          for (const pr of ['all', ...protos]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `chip ${this.protocolFilter === pr ? 'active' : ''}`;
            b.textContent = pr === 'all' ? 'All' : (protocolBadgeLabel(pr) ?? pr.toUpperCase());
            b.addEventListener('click', () => {
              this.protocolFilter = pr;
              this.renderToolbar();
              this.renderContent();
            });
            pGrid.appendChild(b);
          }
          pSec.appendChild(pGrid);
          pop.appendChild(pSec);
        }

        // Auth Tier chips (#10)
        const auths = Array.from(new Set(this.catalog.endpoints.map((e) => e.auth.level))).sort();
        if (auths.length > 1) {
          pop.appendChild(this.makePopSep());
          const aSec = document.createElement('div');
          aSec.className = 'popover-section';
          aSec.innerHTML = '<div class="popover-title">Auth Tier</div>';
          const aGrid = document.createElement('div');
          aGrid.className = 'chip-grid';
          for (const al of ['all', ...auths]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `chip ${this.authFilter === al ? 'active' : ''}`;
            b.textContent = al === 'all' ? 'All' : authBadgeLabel(al);
            b.addEventListener('click', () => {
              this.authFilter = al;
              this.renderToolbar();
              this.renderContent();
            });
            aGrid.appendChild(b);
          }
          aSec.appendChild(aGrid);
          pop.appendChild(aSec);
        }

        // Service Scope chips
        const scopes = Array.from(new Set(this.catalog.endpoints.map((e) => e.serviceScope))).sort();
        if (scopes.length > 1) {
          pop.appendChild(this.makePopSep());
          const sSec = document.createElement('div');
          sSec.className = 'popover-section';
          sSec.innerHTML = '<div class="popover-title">Service Scope</div>';
          const sGrid = document.createElement('div');
          sGrid.className = 'chip-grid';
          for (const sc of ['all', ...scopes]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `chip ${this.serviceFilter === sc ? 'active' : ''}`;
            b.textContent = sc === 'all' ? 'All' : sc;
            b.addEventListener('click', () => {
              this.serviceFilter = sc;
              this.renderToolbar();
              this.renderContent();
            });
            sGrid.appendChild(b);
          }
          sSec.appendChild(sGrid);
          pop.appendChild(sSec);
        }

        // OpenAPI files (#16)
        if (this.catalog.openApiFiles.length > 0) {
          pop.appendChild(this.makePopSep());
          const oSec = document.createElement('div');
          oSec.className = 'popover-section';
          oSec.innerHTML = '<div class="popover-title">OpenAPI Specs</div>';
          for (const f of this.catalog.openApiFiles) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'insp-row-btn';
            b.textContent = f;
            b.addEventListener('click', () => this.cb.onOpenSource(f, 1));
            oSec.appendChild(b);
          }
          pop.appendChild(oSec);
        }

        filtersWrap.appendChild(pop);
      }
      this.toolbar.appendChild(filtersWrap);
    }

    // 4. Compact, Fold All, Group By (Canvas mode)
    if (this.viewMode === 'canvas') {
      const btnCompact = document.createElement('button');
      btnCompact.type = 'button';
      btnCompact.className = `erd-tool-btn ${this.compactMode ? 'active' : ''}`;
      btnCompact.textContent = this.compactMode ? 'Compact' : 'Full';
      btnCompact.title = 'Toggle compact rows vs full badges';
      btnCompact.addEventListener('click', () => {
        this.compactMode = !this.compactMode;
        try { localStorage.setItem(COMPACT_KEY, this.compactMode ? '1' : '0'); } catch { /* ignore */ }
        this.renderToolbar();
        this.renderContent();
      });

      const btnFold = document.createElement('button');
      btnFold.type = 'button';
      btnFold.className = 'erd-tool-btn';
      const allCollapsed = this.groupCardEls.size > 0 && this.collapsedGroups.size >= this.groupCardEls.size;
      btnFold.textContent = allCollapsed ? 'Expand All' : 'Fold All';
      btnFold.title = 'Collapse or expand all resource group cards';
      btnFold.addEventListener('click', () => this.toggleCollapseAll());

      const btnGroup = document.createElement('button');
      btnGroup.type = 'button';
      btnGroup.className = 'erd-tool-btn';
      btnGroup.textContent = this.groupBy === 'resource' ? 'Group: Path' : 'Group: Service';
      btnGroup.title = 'Group by URL resource prefix or service scope';
      btnGroup.addEventListener('click', () => {
        this.groupBy = this.groupBy === 'resource' ? 'service' : 'resource';
        this.collapsedGroups.clear();
        this.customPositions.clear();
        this.renderToolbar();
        this.renderContent();
        requestAnimationFrame(() => this.fitToView(true));
      });

      this.toolbar.append(btnCompact, btnFold, btnGroup);
    }

    // 5. Saved Views Dropdown + Save View (#3)
    const viewSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Switch saved API sub-view',
      ariaLabel: 'Saved API view',
      value: this.activeViewName ?? '',
      options: [
        { value: '', label: 'View: All' },
        ...this.apiViews.map((v) => ({ value: v.name, label: v.name })),
      ],
    }).onChange((v) => {
      this.activeViewName = v || null;
      this.customPositions.clear();
      const view = this.apiViews.find((item) => item.name === this.activeViewName);
      if (view?.positions) {
        for (const [k, p] of Object.entries(view.positions)) {
          this.customPositions.set(k, { x: p.x, y: p.y });
        }
      }
      this.renderToolbar();
      this.renderContent();
      requestAnimationFrame(() => this.fitToView(true));
    });
    const btnSaveView = document.createElement('button');
    btnSaveView.type = 'button';
    btnSaveView.className = 'erd-tool-btn';
    btnSaveView.textContent = 'Save View';
    btnSaveView.title = 'Save current filtered endpoints & card positions';
    btnSaveView.addEventListener('click', () => this.openSaveViewModal());
    this.toolbar.append(viewSel.el, btnSaveView);

    // 6. Git Diff overlay selector (#6)
    const diffSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Highlight endpoints changed against git ref',
      ariaLabel: 'API git diff overlay',
      value: this.diffBaseRef,
      options: [
        { value: '', label: 'Diff: Off' },
        { value: 'HEAD', label: 'vs HEAD' },
        { value: 'main', label: 'vs main' },
      ],
    }).onChange((v) => {
      this.diffBaseRef = v;
      if (!v) {
        this.diffChangedFiles.clear();
        this.applyCanvasHighlights();
      } else {
        this.cb.onRequestDiff(v);
      }
    });
    this.toolbar.appendChild(diffSel.el);

    // 7. Path Trace (#11) & Smoke Test (#28)
    const btnTrace = document.createElement('button');
    btnTrace.type = 'button';
    btnTrace.className = `erd-tool-btn ${this.activeTracePath ? 'active' : ''}`;
    btnTrace.textContent = 'Path';
    btnTrace.title = 'Trace Caller → DB table path';
    btnTrace.addEventListener('click', () => this.openTracePathModal());

    const btnSmoke = document.createElement('button');
    btnSmoke.type = 'button';
    btnSmoke.className = 'erd-tool-btn';
    btnSmoke.textContent = 'Test GETs';
    btnSmoke.title = 'Run safe parameterless GET endpoints against active environment';
    btnSmoke.addEventListener('click', () => this.runBatchSafeGets());
    this.toolbar.append(btnTrace, btnSmoke);

    // 8. Export dropdown (#7)
    if (this.catalog) {
      const expSel = new CustomSelect({
        className: 'erd-tool-select',
        title: 'Export API catalog',
        ariaLabel: 'Export API catalog',
        value: '',
        options: [
          { value: '', label: 'Export…' },
          { value: 'openapi-json', label: 'OpenAPI (.json)' },
          { value: 'openapi-yaml', label: 'OpenAPI (.yaml)' },
          { value: 'http', label: 'REST Client (.http)' },
          { value: 'curl', label: 'cURL script (.sh)' },
          { value: 'mermaid', label: 'Mermaid (.mmd)' },
        ],
      }).onChange((fmt) => {
        expSel.setValue('', true);
        if (!fmt) return;
        this.cb.onExport(fmt as 'openapi-json' | 'openapi-yaml' | 'http' | 'curl' | 'mermaid');
      });
      this.toolbar.appendChild(expSel.el);

      // Dangling warning pill (#16)
      if (this.catalog.unmatchedCalls.length > 0) {
        const dPill = document.createElement('button');
        dPill.type = 'button';
        dPill.className = `erd-health-pill warn ${this.activeFilter === 'dangling' ? 'active' : ''}`;
        dPill.textContent = `${this.catalog.unmatchedCalls.length} dangling`;
        dPill.title = 'Client calls with no matching backend route — click to inspect';
        dPill.addEventListener('click', () => {
          this.activeFilter = this.activeFilter === 'dangling' ? 'all' : 'dangling';
          this.renderToolbar();
          this.renderContent();
        });
        this.toolbar.appendChild(dPill);
      }

      // Outbound risk summary pill (#31)
      const noTimeout = this.catalog.outboundDeps.filter((d) => !d.hasTimeout).length;
      if (this.catalog.outboundDeps.length > 0 && noTimeout > 0) {
        const oPill = document.createElement('button');
        oPill.type = 'button';
        oPill.className = `erd-health-pill warn ${this.activeFilter === 'outbound-no-timeout' ? 'active' : ''}`;
        oPill.textContent = `${noTimeout} ext no timeout`;
        oPill.title = 'Third-party outbound API calls missing timeout';
        oPill.addEventListener('click', () => {
          this.activeFilter = this.activeFilter === 'outbound-no-timeout' ? 'all' : 'outbound-no-timeout';
          this.renderToolbar();
          this.renderContent();
        });
        this.toolbar.appendChild(oPill);
      }

      // Health score pill
      const score = this.catalog.healthScore;
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `erd-health-pill ${score >= 85 ? 'good' : score >= 60 ? 'warn' : 'bad'}`;
      pill.textContent = `Health ${score}`;
      pill.title = 'Click for API health score breakdown';
      pill.addEventListener('click', () => this.openHealthBreakdownModal());
      this.toolbar.appendChild(pill);
    }

    this.renderLensLegend();
  }

  private makePopSep(): HTMLElement {
    const s = document.createElement('div');
    s.className = 'popover-sep';
    return s;
  }

  private renderLensLegend(): void {
    if (this.viewMode !== 'canvas' || this.activeFilter === 'dangling' || this.activeFilter === 'outbound-no-timeout') {
      this.lensLegend.classList.add('hidden');
      return;
    }
    if (this.activeLens === 'auth') {
      this.lensLegend.classList.remove('hidden');
      this.lensLegend.innerHTML = `
        <span class="api-legend-title">Auth Lens</span>
        <span class="api-legend-item"><span class="api-dot dot-ok"></span>Auth / Role / Signed</span>
        <span class="api-legend-item"><span class="api-dot dot-key"></span>API Key</span>
        <span class="api-legend-item"><span class="api-dot dot-pub"></span>Public</span>
        <span class="api-legend-item"><span class="api-dot dot-warn"></span>Unknown / Missing</span>
      `;
    } else if (this.activeLens === 'pii') {
      this.lensLegend.classList.remove('hidden');
      this.lensLegend.innerHTML = `
        <span class="api-legend-title">PII Lens</span>
        <span class="api-legend-item"><span class="api-dot dot-err"></span>PII Data Flow</span>
        <span class="api-legend-item"><span class="api-dot dot-muted"></span>Non-PII dimmed</span>
      `;
    } else if (this.activeLens === 'versions') {
      const vers = this.catalog?.versions ?? [];
      this.lensLegend.classList.remove('hidden');
      const pills = vers.map((v) => `<span class="api-legend-item"><span class="api-dot dot-key"></span>${escapeHtml(v.version)} (${v.endpointCount})</span>`).join('');
      this.lensLegend.innerHTML = `
        <span class="api-legend-title">Versions</span>
        ${pills || '<span class="api-legend-item">No /v1/ prefixes</span>'}
        <span class="api-legend-item"><span class="api-dot dot-err"></span>Deprecated</span>
      `;
    } else if (this.activeLens === 'live') {
      this.lensLegend.classList.remove('hidden');
      this.lensLegend.innerHTML = `
        <span class="api-legend-title">Live Traffic</span>
        <span class="api-legend-item"><span class="api-dot dot-ok"></span>Healthy &lt;200ms</span>
        <span class="api-legend-item"><span class="api-dot dot-warn"></span>Slow ≥200ms</span>
        <span class="api-legend-item"><span class="api-dot dot-err"></span>Errors 4xx/5xx</span>
        <button type="button" class="api-legend-clear" id="api-clear-metrics">Reset</button>
      `;
      this.lensLegend.querySelector('#api-clear-metrics')?.addEventListener('click', () => {
        this.runtimeMetrics.clear();
        this.batchStatuses.clear();
        this.updateRowBadges();
        this.applyCanvasHighlights();
      });
    } else {
      this.lensLegend.classList.add('hidden');
    }
  }

  // -------------------------------------------------------------------------
  // Content Dispatcher
  // -------------------------------------------------------------------------

  private renderContent(): void {
    this.renderedEdges = [];
    this.callerEls.clear();
    this.targetEls.clear();
    this.endpointRowEls.clear();
    this.groupCardEls.clear();
    this.endpointToGroup.clear();
    this.minimapBoxes = [];

    if (!this.catalog) {
      this.showListSurface();
      this.listContent.innerHTML = '<div class="api-empty">Scanning API endpoints, contracts, callers, and DB links…</div>';
      return;
    }

    if (this.activeFilter === 'dangling') {
      this.showListSurface();
      this.renderDanglingList();
      return;
    }
    if (this.activeFilter === 'outbound-no-timeout') {
      this.showListSurface();
      this.renderOutboundList(this.catalog.outboundDeps);
      return;
    }

    if (this.viewMode === 'canvas') {
      this.showCanvasSurface();
      this.renderFlowCanvas();
    } else if (this.viewMode === 'async') {
      this.showCanvasSurface();
      this.renderAsyncCanvas();
    } else {
      this.showListSurface();
      this.renderCatalogView();
    }
  }

  private showCanvasSurface(): void {
    this.viewport.classList.remove('hidden');
    this.dock.classList.remove('hidden');
    this.minimapWrap.classList.remove('hidden');
    this.listContent.classList.add('hidden');
  }

  private showListSurface(): void {
    this.viewport.classList.add('hidden');
    this.dock.classList.add('hidden');
    this.minimapWrap.classList.add('hidden');
    this.lensLegend.classList.add('hidden');
    this.listContent.classList.remove('hidden');
    this.listContent.innerHTML = '';
  }

  // -------------------------------------------------------------------------
  // Spatial Flow Canvas (Multi-column masonry + draggable cards + edge tooltips)
  // -------------------------------------------------------------------------

  private renderFlowCanvas(): void {
    this.cardsLayer.innerHTML = '';
    this.edgesSvg.innerHTML = '';

    const endpoints = this.visibleEndpoints();
    if (endpoints.length === 0) {
      this.statsLabel.textContent = '0 endpoints';
      const empty = document.createElement('div');
      empty.className = 'erd-empty api-rich-empty';
      empty.innerHTML = `
        <div class="erd-empty-title">No API endpoints found</div>
        <div class="erd-empty-desc">
          Supports Express, Fastify, Next.js App/Pages Router, NestJS, Koa, Hono, FastAPI, Flask,
          Django, Axum, Actix, GraphQL, tRPC, gRPC, Server Actions, WebSockets, SSE, and Webhooks.
        </div>
      `;
      const rescan = document.createElement('button');
      rescan.type = 'button';
      rescan.className = 'hud-btn';
      rescan.textContent = 'Scan again';
      rescan.addEventListener('click', () => this.cb.onRescan());
      empty.appendChild(rescan);
      this.cardsLayer.appendChild(empty);
      this.scheduleMinimapRender();
      return;
    }

    const callerMap = new Map<string, { file: string; line: number; endpointIds: Set<string>; unhandledErrors: number }>();
    const dbMap = new Map<string, { table: string; hasPii: boolean; piiCols: Set<string>; ops: Set<string>; endpointIds: Set<string> }>();
    const extMap = new Map<string, { dep: OutboundApiDep; endpointIds: Set<string> }>();
    const groupMap = new Map<string, ApiEndpoint[]>();

    for (const ep of endpoints) {
      const gKey =
        this.activeLens === 'versions'
          ? ep.version || 'unversioned'
          : this.groupBy === 'service'
            ? ep.serviceScope || 'default'
            : resourceGroupKey(ep);
      const list = groupMap.get(gKey) ?? [];
      list.push(ep);
      groupMap.set(gKey, list);
      this.endpointToGroup.set(ep.id, gKey);

      for (const c of ep.callers) {
        const entry = callerMap.get(c.filePath) ?? {
          file: c.filePath, line: c.line, endpointIds: new Set<string>(), unhandledErrors: 0,
        };
        entry.endpointIds.add(ep.id);
        if (!c.handlesErrors) entry.unhandledErrors += 1;
        callerMap.set(c.filePath, entry);
      }

      for (const t of ep.touchedTables) {
        const entry = dbMap.get(t.table) ?? {
          table: t.table, hasPii: false, piiCols: new Set<string>(), ops: new Set<string>(), endpointIds: new Set<string>(),
        };
        entry.hasPii = entry.hasPii || t.hasPii;
        for (const col of t.piiColumns) entry.piiCols.add(col);
        if (t.operation) entry.ops.add(t.operation.toUpperCase());
        entry.endpointIds.add(ep.id);
        dbMap.set(t.table, entry);
      }

      for (const depId of ep.outboundDeps) {
        const dep = this.catalog?.outboundDeps.find((d) => d.id === depId);
        if (dep) {
          const entry = extMap.get(dep.id) ?? { dep, endpointIds: new Set<string>() };
          entry.endpointIds.add(ep.id);
          extMap.set(dep.id, entry);
        }
      }
    }

    const sortedGroups = Array.from(groupMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const sortedCallers = Array.from(callerMap.values()).sort((a, b) => fileBasename(a.file).localeCompare(fileBasename(b.file)));
    const sortedDbs = Array.from(dbMap.values()).sort((a, b) => a.table.localeCompare(b.table));
    const sortedExts = Array.from(extMap.values()).sort((a, b) => a.dep.provider.localeCompare(b.dep.provider));

    const callerCols = chooseSubCols(sortedCallers.length, sortedCallers.length, 3);
    const totalGroupWeight = sortedGroups.reduce((s, [, eps]) => s + (this.collapsedGroups.has(eps[0]?.id) ? 1 : eps.length + 1), 0);
    const groupCols = chooseSubCols(sortedGroups.length, totalGroupWeight, 4);
    const targetCount = sortedDbs.length + sortedExts.length;
    const targetCols = chooseSubCols(targetCount, targetCount, 3);

    const callerLaneW = callerCols * CALLER_W + (callerCols - 1) * SUBCOL_GAP;
    const groupLaneW = groupCols * GROUP_W + (groupCols - 1) * SUBCOL_GAP;
    const targetLaneW = targetCols * TARGET_W + (targetCols - 1) * SUBCOL_GAP;

    const callerLaneX = LANE_START_X;
    const groupLaneX = callerLaneX + callerLaneW + LANE_GAP;
    const targetLaneX = groupLaneX + groupLaneW + LANE_GAP;

    const addLaneHeader = (x: number, w: number, text: string, count: number) => {
      const h = document.createElement('div');
      h.className = 'api-lane-header';
      h.style.left = `${x}px`;
      h.style.top = `${LANE_HEADER_Y}px`;
      h.style.width = `${w}px`;
      h.innerHTML = `<span>${escapeHtml(text)}</span><span class="api-lane-count">${count}</span>`;
      this.cardsLayer.appendChild(h);
    };

    addLaneHeader(callerLaneX, callerLaneW, 'Frontend Callers', callerMap.size);
    addLaneHeader(
      groupLaneX,
      groupLaneW,
      this.activeLens === 'versions' ? 'API Versions' : this.groupBy === 'service' ? 'Services & Endpoints' : 'Resource Groups',
      endpoints.length
    );
    addLaneHeader(targetLaneX, targetLaneW, 'DB Tables & External APIs', targetCount);

    // 1. Center Lane: Group Cards
    const groupItems: Array<{ el: HTMLElement; height: number; key: string; rawKey: string; epIds: string[] }> = [];
    for (const [gKey, eps] of sortedGroups) {
      const collapsed = this.collapsedGroups.has(gKey);
      const card = document.createElement('div');
      card.className = `api-group-card ${collapsed ? 'collapsed' : ''} ${this.compactMode ? 'compact' : ''}`;
      card.style.width = `${GROUP_W}px`;

      const frameworks = Array.from(new Set(eps.map((e) => e.framework))).slice(0, 2);
      const hasPiiGroup = eps.some((e) => e.touchedTables.some((t) => t.hasPii));
      const hasErrGroup = eps.some((e) => this.diagnosticsForEndpoint(e.id).some((d) => d.severity === 'error'));

      const head = document.createElement('div');
      head.className = 'api-group-header';
      head.title = 'Drag to reposition · Click caret to collapse/expand';
      head.innerHTML = `
        <button type="button" class="api-group-caret-btn" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Expand' : 'Collapse'} ${escapeHtml(gKey)}">${collapsed ? '▸' : '▾'}</button>
        <span class="api-group-title">${escapeHtml(gKey)}</span>
        <span class="api-group-badges">
          ${hasPiiGroup ? '<span class="api-pii-tag">PII</span>' : ''}
          ${hasErrGroup ? '<span class="api-issue-dot err" title="Has errors"></span>' : ''}
          <span class="api-group-fw">${escapeHtml(frameworks.join(' · '))}</span>
          <span class="api-group-count">${eps.length}</span>
        </span>
      `;
      head.querySelector('.api-group-caret-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.collapsedGroups.has(gKey)) this.collapsedGroups.delete(gKey);
        else this.collapsedGroups.add(gKey);
        this.renderToolbar();
        this.renderContent();
      });
      this.attachDraggable(card, `group:${gKey}`, head);
      card.appendChild(head);

      if (!collapsed) {
        const rowsWrap = document.createElement('div');
        rowsWrap.className = 'api-group-rows';
        for (const ep of eps) {
          const diags = this.diagnosticsForEndpoint(ep.id);
          const hasErr = diags.some((d) => d.severity === 'error');
          const hasWarn = diags.some((d) => d.severity === 'warning');
          const hasPii = ep.touchedTables.some((t) => t.hasPii);

          const row = document.createElement('button');
          row.type = 'button';
          row.className = `api-ep-row ${ep.id === this.selectedId ? 'selected' : ''} ${hasErr ? 'row-err' : hasWarn ? 'row-warn' : ''}`;

          if (this.activeLens === 'auth') {
            const authWarn = (ep.auth.level === 'unknown' && ep.method !== 'GET') || diags.some((d) => d.kind === 'missing-auth');
            row.classList.add(authWarn ? 'lens-auth-warn' : `lens-${authBadgeClass(ep.auth.level)}`);
          } else if (this.activeLens === 'pii') {
            row.classList.add(hasPii ? 'lens-pii-hot' : 'lens-muted');
          } else if (this.activeLens === 'versions' && ep.deprecated) {
            row.classList.add('lens-deprecated');
          }

          const protoLabel = protocolBadgeLabel(ep.protocol);
          const displayPath = this.groupBy === 'resource' && this.activeLens !== 'versions' ? shortSubPath(ep.rawPath, gKey) : ep.rawPath;

          const left = document.createElement('div');
          left.className = 'api-row-left';
          left.innerHTML = `
            <span class="${methodClass(ep.method)}">${escapeHtml(ep.method)}</span>
            ${!this.compactMode && protoLabel ? `<span class="api-badge api-badge-proto">${protoLabel}</span>` : ''}
            <span class="api-row-path" title="${escapeHtml(ep.rawPath)}">${escapeHtml(displayPath)}</span>
          `;

          const right = document.createElement('div');
          right.className = 'api-row-right';
          row.append(left, right);

          row.setAttribute('aria-pressed', String(ep.id === this.selectedId || this.multiSelected.has(ep.id)));
          const openEpMenu = (ev: MouseEvent | KeyboardEvent) => this.openContextMenu(ev, [
            { label: 'Open Source', action: () => this.cb.onOpenSource(ep.filePath, ep.line) },
            { label: 'Quick Peek', action: () => this.cb.onQuickPeek(ep.filePath, ep.line) },
            { label: 'Blast Radius', action: () => { this.activeInspectorTab = 'blast'; this.selectEndpoint(ep.id, false, true); this.cb.onRequestBlastRadius(ep.id); } },
            { label: 'Copy Path', action: () => this.cb.onCopyText(`${ep.method} ${ep.rawPath}`, 'endpoint') },
            { label: 'Copy cURL', action: () => this.cb.onCopyText(buildCurlSnippet(ep.method, substitutePathParams(ep.rawPath, this.activeBaseUrl, {}), {}), 'cURL') },
          ], row);
          row.addEventListener('click', (e) => this.selectEndpoint(ep.id, e.shiftKey || e.metaKey || e.ctrlKey, e.detail === 0));
          row.addEventListener('dblclick', () => this.cb.onOpenSource(ep.filePath, ep.line));
          row.addEventListener('contextmenu', openEpMenu);
          row.addEventListener('keydown', (e) => {
            if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') openEpMenu(e);
          });
          row.addEventListener('mouseenter', () => { this.hoveredEndpointId = ep.id; this.applyCanvasHighlights(); });
          row.addEventListener('mouseleave', () => {
            if (this.hoveredEndpointId === ep.id) { this.hoveredEndpointId = null; this.applyCanvasHighlights(); }
          });

          rowsWrap.appendChild(row);
          this.endpointRowEls.set(ep.id, row);
        }
        card.appendChild(rowsWrap);
      }

      this.cardsLayer.appendChild(card);
      this.groupCardEls.set(gKey, card);
      groupItems.push({ el: card, height: card.offsetHeight || 40, key: `group:${gKey}`, rawKey: gKey, epIds: eps.map((e) => e.id) });
    }
    const groupY = placeInMasonry(groupItems, groupLaneX, CARDS_START_Y, GROUP_W, groupCols, CARD_GAP, this.customPositions);
    this.updateRowBadges();

    // 2. Left Lane: Callers
    let callerY = CARDS_START_Y;
    const callerItems: Array<{ el: HTMLElement; height: number; key: string }> = [];
    if (sortedCallers.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-lane-empty';
      empty.style.left = `${callerLaneX}px`;
      empty.style.top = `${CARDS_START_Y}px`;
      empty.style.width = `${callerLaneW}px`;
      empty.textContent = 'No internal callers matched';
      this.cardsLayer.appendChild(empty);
      callerY = CARDS_START_Y + 54;
    } else {
      for (const c of sortedCallers) {
        const key = `caller:${c.file}`;
        const card = document.createElement('div');
        card.className = 'api-node-card api-node-caller';
        card.style.width = `${CALLER_W}px`;

        const hasPiiCaller = Array.from(c.endpointIds).some((id) => endpoints.find((e) => e.id === id)?.touchedTables.some((t) => t.hasPii));
        if (this.activeLens === 'pii' && hasPiiCaller) card.classList.add('lens-pii-hot');
        else if (this.activeLens === 'pii') card.classList.add('lens-muted');

        card.innerHTML = `
          <div class="api-node-header">
            <span class="api-node-kind kind-caller">UI</span>
            <span class="api-node-title" title="${escapeHtml(c.file)}">${escapeHtml(fileBasename(c.file))}</span>
            <button type="button" class="api-node-jump" title="Open in Code View">Open</button>
          </div>
          <div class="api-node-body">
            <span class="api-node-sub">${escapeHtml(c.file)}</span>
            <span class="api-node-meta">${c.endpointIds.size} ep${c.unhandledErrors > 0 ? ` · <span class="api-warn-txt">${c.unhandledErrors} uncaught</span>` : ''}</span>
          </div>
        `;
        card.setAttribute('tabindex', '0');
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `Caller ${fileBasename(c.file)}, ${c.endpointIds.size} endpoints`);
        card.querySelector('.api-node-jump')?.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onJumpToCode(c.file); });
        const activateCaller = () => {
          if (this.dragNode?.moved) return;
          const firstEp = Array.from(c.endpointIds)[0];
          if (firstEp) this.selectEndpoint(firstEp);
        };
        const openCallerMenu = (ev: MouseEvent | KeyboardEvent) => this.openContextMenu(ev, [
          { label: 'Jump to Code View', action: () => this.cb.onJumpToCode(c.file) },
          { label: 'Open Source', action: () => this.cb.onOpenSource(c.file, c.line) },
          { label: 'Trace to DB Table…', action: () => this.openTracePathModal(c.file) },
        ], card);
        card.addEventListener('click', activateCaller);
        card.addEventListener('contextmenu', openCallerMenu);
        card.addEventListener('keydown', (e) => {
          if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') openCallerMenu(e);
          else if (!e.altKey && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activateCaller(); }
        });
        card.addEventListener('mouseenter', () => { this.hoveredCallerFile = c.file; this.applyCanvasHighlights(); });
        card.addEventListener('mouseleave', () => {
          if (this.hoveredCallerFile === c.file) { this.hoveredCallerFile = null; this.applyCanvasHighlights(); }
        });

        this.attachDraggable(card, key);
        this.cardsLayer.appendChild(card);
        this.callerEls.set(c.file, card);
        callerItems.push({ el: card, height: card.offsetHeight || 64, key });
      }
      callerY = placeInMasonry(callerItems, callerLaneX, CARDS_START_Y, CALLER_W, callerCols, NODE_GAP, this.customPositions);
    }

    // 3. Right Lane: DB Tables & External APIs
    let targetY = CARDS_START_Y;
    const targetItems: Array<{ el: HTMLElement; height: number; key: string; kind: 'db' | 'ext' }> = [];
    if (targetCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-lane-empty';
      empty.style.left = `${targetLaneX}px`;
      empty.style.top = `${CARDS_START_Y}px`;
      empty.style.width = `${targetLaneW}px`;
      empty.textContent = 'No DB or external API links detected';
      this.cardsLayer.appendChild(empty);
      targetY = CARDS_START_Y + 54;
    } else {
      for (const db of sortedDbs) {
        const tKey = `db:${db.table}`;
        const card = document.createElement('div');
        card.className = 'api-node-card api-node-db';
        card.style.width = `${TARGET_W}px`;
        if (this.activeLens === 'pii') card.classList.add(db.hasPii ? 'lens-pii-hot' : 'lens-muted');

        const opsText = Array.from(db.ops).slice(0, 3).join(' · ') || 'ACCESS';
        card.innerHTML = `
          <div class="api-node-header">
            <span class="api-node-kind kind-db">DB</span>
            <span class="api-node-title">${escapeHtml(db.table)}</span>
            ${db.hasPii ? '<span class="api-pii-tag">PII</span>' : ''}
            <button type="button" class="api-node-jump" title="Open in DB View">ERD</button>
          </div>
          <div class="api-node-body">
            <span class="api-node-sub">${opsText}</span>
            <span class="api-node-meta">${db.endpointIds.size} ep</span>
          </div>
        `;
        card.setAttribute('tabindex', '0');
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `Database table ${db.table}${db.hasPii ? ', contains PII' : ''}`);
        card.querySelector('.api-node-jump')?.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onJumpToDbTable(db.table); });
        const openDbMenu = (ev: MouseEvent | KeyboardEvent) => this.openContextMenu(ev, [
          { label: 'Open in DB View', action: () => this.cb.onJumpToDbTable(db.table) },
          { label: 'Trace from Caller…', action: () => this.openTracePathModal(undefined, db.table) },
        ], card);
        card.addEventListener('contextmenu', openDbMenu);
        card.addEventListener('keydown', (e) => {
          if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') openDbMenu(e);
          else if (!e.altKey && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.cb.onJumpToDbTable(db.table); }
        });
        card.addEventListener('mouseenter', () => { this.hoveredTargetKey = tKey; this.applyCanvasHighlights(); });
        card.addEventListener('mouseleave', () => {
          if (this.hoveredTargetKey === tKey) { this.hoveredTargetKey = null; this.applyCanvasHighlights(); }
        });

        this.attachDraggable(card, tKey);
        this.cardsLayer.appendChild(card);
        this.targetEls.set(tKey, card);
        targetItems.push({ el: card, height: card.offsetHeight || 52, key: tKey, kind: 'db' });
      }

      for (const ext of sortedExts) {
        const tKey = `ext:${ext.dep.id}`;
        const card = document.createElement('div');
        card.className = `api-node-card api-node-ext ${ext.dep.hasTimeout ? '' : 'node-warn'}`;
        card.style.width = `${TARGET_W}px`;
        if (this.activeLens === 'pii') card.classList.add('lens-muted');

        card.innerHTML = `
          <div class="api-node-header">
            <span class="api-node-kind kind-ext">EXT</span>
            <span class="api-node-title">${escapeHtml(ext.dep.provider)}</span>
            <button type="button" class="api-node-jump" title="Open source">Src</button>
          </div>
          <div class="api-node-body">
            <span class="api-node-sub">${escapeHtml(ext.dep.baseUrl)}</span>
            <span class="api-node-meta">${ext.dep.hasTimeout ? 'timeout' : '<span class="api-warn-txt">no timeout</span>'} · ${ext.endpointIds.size} ep</span>
          </div>
        `;
        card.setAttribute('tabindex', '0');
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', `External API ${ext.dep.provider}${ext.dep.hasTimeout ? '' : ', missing timeout'}`);
        card.querySelector('.api-node-jump')?.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onOpenSource(ext.dep.filePath, ext.dep.line); });
        card.addEventListener('keydown', (e) => {
          if (!e.altKey && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.cb.onOpenSource(ext.dep.filePath, ext.dep.line); }
        });
        card.addEventListener('mouseenter', () => { this.hoveredTargetKey = tKey; this.applyCanvasHighlights(); });
        card.addEventListener('mouseleave', () => {
          if (this.hoveredTargetKey === tKey) { this.hoveredTargetKey = null; this.applyCanvasHighlights(); }
        });

        this.attachDraggable(card, tKey);
        this.cardsLayer.appendChild(card);
        this.targetEls.set(tKey, card);
        targetItems.push({ el: card, height: card.offsetHeight || 64, key: tKey, kind: 'ext' });
      }
      targetY = placeInMasonry(targetItems, targetLaneX, CARDS_START_Y, TARGET_W, targetCols, NODE_GAP, this.customPositions);
    }

    this.minimapBoxes = [
      ...callerItems.map((it) => ({ key: it.key, x: it.el.offsetLeft, y: it.el.offsetTop, w: CALLER_W, h: it.height, kind: 'caller' as const })),
      ...groupItems.map((it) => ({ key: it.key, x: it.el.offsetLeft, y: it.el.offsetTop, w: GROUP_W, h: it.height, kind: 'group' as const, groupKey: it.rawKey, endpointIds: it.epIds })),
      ...targetItems.map((it) => ({ key: it.key, x: it.el.offsetLeft, y: it.el.offsetTop, w: TARGET_W, h: it.height, kind: it.kind })),
    ];

    // 4. Curved Bezier Wires + Tooltip Hit Paths (#4)
    const addEdge = (meta: Omit<EdgeRef, 'path' | 'hit'>) => {
      const path = document.createElementNS(SVG_NS, 'path');
      path.classList.add('api-edge', `api-edge-${meta.kind}`);
      if (this.activeLens === 'pii') path.classList.add(meta.hasPii ? 'edge-pii-hot' : 'edge-lens-dim');
      else if (this.activeLens === 'auth') {
        if (meta.authWarn) path.classList.add('edge-auth-warn');
        else if (meta.authLevel) path.classList.add(`edge-${authBadgeClass(meta.authLevel)}`);
      }

      const hit = document.createElementNS(SVG_NS, 'path');
      hit.classList.add('api-edge-hit');
      const positionTooltip = (e: PointerEvent) => {
        const tw = this.edgeTooltip.offsetWidth || 320;
        const th = this.edgeTooltip.offsetHeight || 28;
        const left = Math.max(8, Math.min(e.clientX + 12, window.innerWidth - tw - 12));
        const top = Math.max(52, Math.min(e.clientY - th - 10, window.innerHeight - th - 12));
        this.edgeTooltip.style.left = `${left}px`;
        this.edgeTooltip.style.top = `${top}px`;
      };
      hit.addEventListener('pointerenter', (e) => {
        path.classList.add('hover-hot');
        this.edgeTooltip.textContent = meta.tooltip;
        this.edgeTooltip.classList.remove('hidden');
        positionTooltip(e);
      });
      hit.addEventListener('pointermove', positionTooltip);
      hit.addEventListener('pointerleave', () => {
        path.classList.remove('hover-hot');
        this.edgeTooltip.classList.add('hidden');
      });

      this.edgesSvg.append(path, hit);
      this.renderedEdges.push({ path, hit, ...meta });
    };

    for (const ep of endpoints) {
      const gKey = this.endpointToGroup.get(ep.id);
      if (!gKey || !this.groupCardEls.has(gKey)) continue;
      const hasPii = ep.touchedTables.some((t) => t.hasPii);
      const authWarn = (ep.auth.level === 'unknown' && ep.method !== 'GET') || this.diagnosticsForEndpoint(ep.id).some((d) => d.kind === 'missing-auth');

      const seenCallers = new Set<string>();
      for (const c of ep.callers) {
        if (seenCallers.has(c.filePath) || !this.callerEls.has(c.filePath)) continue;
        seenCallers.add(c.filePath);
        addEdge({
          endpointIds: new Set([ep.id]),
          callerFile: c.filePath,
          kind: 'caller',
          hasPii,
          authLevel: ep.auth.level,
          authWarn,
          sourceKind: 'caller',
          sourceKey: c.filePath,
          destKind: 'group',
          destKey: gKey,
          endpointId: ep.id,
          tooltip: `${fileBasename(c.filePath)}:${c.line} → ${ep.method} ${ep.rawPath}${c.handlesErrors ? '' : ' (no error handling)'}`,
        });
      }

      const seenTables = new Set<string>();
      for (const t of ep.touchedTables) {
        const tKey = `db:${t.table}`;
        if (seenTables.has(t.table) || !this.targetEls.has(tKey)) continue;
        seenTables.add(t.table);
        addEdge({
          endpointIds: new Set([ep.id]),
          targetKey: tKey,
          kind: 'db',
          hasPii: t.hasPii,
          authLevel: ep.auth.level,
          authWarn,
          sourceKind: 'group',
          sourceKey: gKey,
          destKind: 'db',
          destKey: tKey,
          endpointId: ep.id,
          tooltip: `${ep.method} ${ep.rawPath} → ${t.table} (${t.operation}${t.hasPii ? ` · PII: ${t.piiColumns.join(', ')}` : ''})`,
        });
      }

      for (const depId of ep.outboundDeps) {
        const tKey = `ext:${depId}`;
        const dep = this.catalog?.outboundDeps.find((d) => d.id === depId);
        if (!dep || !this.targetEls.has(tKey)) continue;
        addEdge({
          endpointIds: new Set([ep.id]),
          targetKey: tKey,
          kind: 'ext',
          hasPii: false,
          authLevel: ep.auth.level,
          authWarn,
          sourceKind: 'group',
          sourceKey: gKey,
          destKind: 'ext',
          destKey: tKey,
          endpointId: ep.id,
          tooltip: `${ep.method} ${ep.rawPath} → ${dep.provider} (${dep.hasTimeout ? 'timeout set' : 'no timeout'})`,
        });
      }
    }

    this.recomputeEdgePaths();
    this.updateWorldBoundsFromDom();
    this.statsLabel.textContent = `${callerMap.size} callers · ${endpoints.length} endpoints · ${targetCount} targets`;
    this.applyCanvasHighlights();
    this.scheduleMinimapRender();
  }

  // Update inline badges on rows (#33, #28) without rebuilding layout
  private updateRowBadges(): void {
    if (!this.catalog) return;
    for (const [epId, row] of this.endpointRowEls) {
      const right = row.querySelector<HTMLElement>('.api-row-right');
      if (!right) continue;
      right.innerHTML = '';

      const ep = this.catalog.endpoints.find((e) => e.id === epId);
      if (!ep) continue;

      const batch = this.batchStatuses.get(epId);
      if (batch) {
        const dot = document.createElement('span');
        dot.className = `api-smoke-dot ${batch.ok ? 'ok' : 'err'}`;
        dot.textContent = batch.ok ? 'OK' : 'ERR';
        dot.setAttribute('aria-label', `Smoke test ${batch.ok ? 'passed' : 'failed'}: ${batch.status}`);
        dot.title = `Smoke test: ${batch.status} (${batch.ms}ms)`;
        right.appendChild(dot);
      }

      const mStat = this.getMetricForEndpoint(ep);
      if (mStat) {
        const avg = Math.round(mStat.totalMs / mStat.count);
        const live = document.createElement('span');
        live.className = `api-live-pill ${mStat.errors > 0 ? 'err' : ''}`;
        live.textContent = `${mStat.count}·${avg}ms`;
        right.appendChild(live);
      }

      if (!this.compactMode) {
        if (this.apiNotes[epId]) {
          const n = document.createElement('span');
          n.className = 'api-row-ico';
          n.textContent = 'note';
          n.title = 'Has architectural note';
          right.appendChild(n);
        }
        if (this.savedSnapshotIds.has(epId)) {
          const s = document.createElement('span');
          s.className = 'api-row-ico snap';
          s.textContent = 'snap';
          s.title = 'Has saved golden snapshot';
          right.appendChild(s);
        }
        if (ep.deprecated) {
          const d = document.createElement('span');
          d.className = 'api-pii-tag';
          d.textContent = 'dep';
          right.appendChild(d);
        }
        const hasPii = ep.touchedTables.some((t) => t.hasPii);
        if (hasPii && this.activeLens === 'pii') {
          const p = document.createElement('span');
          p.className = 'api-pii-tag';
          p.textContent = 'PII';
          right.appendChild(p);
        }
        const authBadge = document.createElement('span');
        authBadge.className = `api-badge ${authBadgeClass(ep.auth.level)}`;
        authBadge.textContent = authBadgeLabel(ep.auth.level);
        right.appendChild(authBadge);
      }
    }
  }

  private applyCanvasHighlights(): void {
    if (this.viewMode !== 'canvas' || !this.catalog) return;

    const focusEpId = this.hoveredEndpointId ?? this.selectedId;
    const focusCaller = this.hoveredCallerFile;
    const focusTarget = this.hoveredTargetKey;
    const hasSearch = this.searchQuery.length > 0;
    const hasDiff = this.diffChangedFiles.size > 0;
    const hasTrace = Boolean(this.activeTracePath);
    const hasFocus = Boolean(focusEpId || focusCaller || focusTarget || hasTrace);

    const activeEndpoints = new Set<string>();
    const activeCallers = new Set<string>();
    const activeTargets = new Set<string>();

    if (hasTrace && this.activeTracePath) {
      activeCallers.add(this.activeTracePath.callerFile);
      activeTargets.add(`db:${this.activeTracePath.table}`);
      for (const id of this.activeTracePath.endpointIds) activeEndpoints.add(id);
    } else if (focusEpId) {
      activeEndpoints.add(focusEpId);
      for (const edge of this.renderedEdges) {
        if (edge.endpointIds.has(focusEpId)) {
          if (edge.callerFile) activeCallers.add(edge.callerFile);
          if (edge.targetKey) activeTargets.add(edge.targetKey);
        }
      }
      // 2-hop expands to sibling endpoints sharing those callers/targets (#5)
      if (this.focusDepth === '2') {
        for (const edge of this.renderedEdges) {
          if (
            (edge.callerFile && activeCallers.has(edge.callerFile)) ||
            (edge.targetKey && activeTargets.has(edge.targetKey))
          ) {
            for (const id of edge.endpointIds) activeEndpoints.add(id);
          }
        }
      }
    } else if (focusCaller) {
      activeCallers.add(focusCaller);
      for (const edge of this.renderedEdges) {
        if (edge.callerFile === focusCaller) for (const id of edge.endpointIds) activeEndpoints.add(id);
      }
      if (this.focusDepth !== '1') {
        for (const edge of this.renderedEdges) {
          if (edge.targetKey && Array.from(edge.endpointIds).some((id) => activeEndpoints.has(id))) {
            activeTargets.add(edge.targetKey);
          }
        }
      }
    } else if (focusTarget) {
      activeTargets.add(focusTarget);
      for (const edge of this.renderedEdges) {
        if (edge.targetKey === focusTarget) for (const id of edge.endpointIds) activeEndpoints.add(id);
      }
      if (this.focusDepth !== '1') {
        for (const edge of this.renderedEdges) {
          if (edge.callerFile && Array.from(edge.endpointIds).some((id) => activeEndpoints.has(id))) {
            activeCallers.add(edge.callerFile);
          }
        }
      }
    }

    for (const [epId, el] of this.endpointRowEls) {
      const ep = this.catalog.endpoints.find((e) => e.id === epId);
      const isSearchHit = ep ? this.matchesSearch(ep) : false;
      const isDiffHit = ep && hasDiff ? this.diffChangedFiles.has(ep.filePath) : false;
      const metric = ep ? this.getMetricForEndpoint(ep) : null;

      el.classList.toggle('selected', epId === this.selectedId || this.multiSelected.has(epId));
      el.setAttribute('aria-pressed', String(epId === this.selectedId || this.multiSelected.has(epId)));
      el.classList.toggle('search-match', hasSearch && isSearchHit);
      el.classList.toggle('diff-hit', isDiffHit);
      el.classList.toggle('linked', hasFocus && activeEndpoints.has(epId));
      el.classList.toggle(
        'dimmed',
        (hasFocus && !activeEndpoints.has(epId)) || (hasSearch && !isSearchHit)
      );

      // Live traffic heatmap (#15)
      el.classList.remove('live-ok', 'live-slow', 'live-err');
      if (this.activeLens === 'live') {
        if (!metric) el.classList.add('dimmed');
        else if (metric.errors > 0) el.classList.add('live-err');
        else if (metric.totalMs / metric.count >= 200) el.classList.add('live-slow');
        else el.classList.add('live-ok');
      }
    }

    for (const [file, el] of this.callerEls) {
      el.classList.toggle('diff-hit', hasDiff && this.diffChangedFiles.has(file));
      el.classList.toggle('linked', hasFocus && activeCallers.has(file));
      el.classList.toggle('dimmed', hasFocus && !activeCallers.has(file));
    }

    for (const [tKey, el] of this.targetEls) {
      el.classList.toggle('linked', hasFocus && activeTargets.has(tKey));
      el.classList.toggle('dimmed', hasFocus && !activeTargets.has(tKey));
    }

    for (const edge of this.renderedEdges) {
      const isHit =
        (focusEpId && edge.endpointIds.has(focusEpId)) ||
        (hasTrace && Array.from(edge.endpointIds).some((id) => activeEndpoints.has(id))) ||
        (focusCaller && (edge.callerFile === focusCaller || Array.from(edge.endpointIds).some((id) => activeEndpoints.has(id)))) ||
        (focusTarget && (edge.targetKey === focusTarget || Array.from(edge.endpointIds).some((id) => activeEndpoints.has(id))));

      edge.path.classList.toggle('active', Boolean(hasFocus && isHit));
      if (this.edgeMode === 'off') {
        edge.path.classList.add('edge-hidden');
      } else if (this.edgeMode === 'focus') {
        edge.path.classList.toggle('edge-hidden', !(hasFocus && isHit));
        edge.path.classList.remove('dimmed');
      } else {
        edge.path.classList.remove('edge-hidden');
        edge.path.classList.toggle('dimmed', Boolean(hasFocus && !isHit));
      }
    }
  }

  // -------------------------------------------------------------------------
  // Async Flow Canvas
  // -------------------------------------------------------------------------

  private renderAsyncCanvas(): void {
    this.cardsLayer.innerHTML = '';
    this.edgesSvg.innerHTML = '';
    this.minimapBoxes = [];

    const flows = this.catalog?.asyncFlows ?? [];
    if (flows.length === 0) {
      this.statsLabel.textContent = '0 async flows';
      const empty = document.createElement('div');
      empty.className = 'erd-empty api-rich-empty';
      empty.innerHTML = `<div class="erd-empty-title">No async flows detected</div><div class="erd-empty-desc">Detects queue producers/consumers, pub/sub events, WebSockets, SSE, and Celery tasks.</div>`;
      this.cardsLayer.appendChild(empty);
      this.scheduleMinimapRender();
      return;
    }

    const callerX = LANE_START_X;
    const midX = callerX + CALLER_W + LANE_GAP;
    const targetX = midX + GROUP_W + LANE_GAP;

    const addLaneHeader = (x: number, w: number, text: string) => {
      const h = document.createElement('div');
      h.className = 'api-lane-header';
      h.style.left = `${x}px`;
      h.style.top = `${LANE_HEADER_Y}px`;
      h.style.width = `${w}px`;
      h.innerHTML = `<span>${escapeHtml(text)}</span>`;
      this.cardsLayer.appendChild(h);
    };
    addLaneHeader(callerX, CALLER_W, 'Producers');
    addLaneHeader(midX, GROUP_W, 'Topics / Queues / Events');
    addLaneHeader(targetX, TARGET_W, 'Consumers & DB');

    let y = CARDS_START_Y;
    for (const f of flows) {
      const prod = document.createElement('div');
      prod.className = 'api-node-card api-node-caller';
      prod.style.cssText = `left:${callerX}px;top:${y}px;width:${CALLER_W}px`;
      prod.innerHTML = `<div class="api-node-header"><span class="api-node-kind kind-caller">PUB</span><span class="api-node-title">${escapeHtml(fileBasename(f.producerFile))}</span></div><div class="api-node-body"><span class="api-node-sub">${escapeHtml(f.producerFile)}:${f.producerLine}</span></div>`;
      prod.addEventListener('click', () => this.cb.onOpenSource(f.producerFile, f.producerLine));
      this.cardsLayer.appendChild(prod);

      const mid = document.createElement('div');
      mid.className = `api-node-card ${f.consumerFile ? '' : 'node-warn'}`;
      mid.style.cssText = `left:${midX}px;top:${y}px;width:${GROUP_W}px`;
      mid.innerHTML = `<div class="api-node-header"><span class="api-badge api-badge-proto">${escapeHtml(f.kind)}</span><span class="api-node-title">${escapeHtml(f.key)}</span></div><div class="api-node-body"><span class="api-node-sub">${f.touchedTables.length > 0 ? `DB: ${escapeHtml(f.touchedTables.join(', '))}` : 'Async channel'}</span></div>`;
      mid.addEventListener('click', () => this.cb.onOpenSource(f.producerFile, f.producerLine));
      this.cardsLayer.appendChild(mid);

      const cons = document.createElement('div');
      cons.className = `api-node-card ${f.consumerFile ? 'api-node-db' : 'node-warn'}`;
      cons.style.cssText = `left:${targetX}px;top:${y}px;width:${TARGET_W}px`;
      cons.innerHTML = f.consumerFile
        ? `<div class="api-node-header"><span class="api-node-kind kind-db">SUB</span><span class="api-node-title">${escapeHtml(fileBasename(f.consumerFile))}</span></div><div class="api-node-body"><span class="api-node-sub">${escapeHtml(f.consumerFile)}:${f.consumerLine ?? 1}</span></div>`
        : `<div class="api-node-header"><span class="api-node-kind kind-ext">None</span><span class="api-node-title">No consumer detected</span></div><div class="api-node-body"><span class="api-node-sub">Unconsumed channel</span></div>`;
      if (f.consumerFile) cons.addEventListener('click', () => this.cb.onOpenSource(f.consumerFile!, f.consumerLine ?? 1));
      this.cardsLayer.appendChild(cons);

      const rowH = Math.max(prod.offsetHeight, mid.offsetHeight, cons.offsetHeight);
      const cy = y + rowH / 2;

      const p1 = document.createElementNS(SVG_NS, 'path');
      p1.setAttribute('d', bezierPath(callerX + CALLER_W, cy, midX, cy));
      p1.classList.add('api-edge', 'api-edge-caller', 'active');
      this.edgesSvg.appendChild(p1);

      const p2 = document.createElementNS(SVG_NS, 'path');
      p2.setAttribute('d', bezierPath(midX + GROUP_W, cy, targetX, cy));
      p2.classList.add('api-edge', f.consumerFile ? 'api-edge-db' : 'edge-auth-warn', 'active');
      this.edgesSvg.appendChild(p2);

      this.minimapBoxes.push(
        { key: `ap:${f.id}`, x: callerX, y, w: CALLER_W, h: prod.offsetHeight || 52, kind: 'caller' },
        { key: `am:${f.id}`, x: midX, y, w: GROUP_W, h: mid.offsetHeight || 52, kind: 'group' },
        { key: `ac:${f.id}`, x: targetX, y, w: TARGET_W, h: cons.offsetHeight || 52, kind: f.consumerFile ? 'db' : 'ext' }
      );
      y += rowH + 14;
    }

    this.worldBounds = { minX: callerX - 20, minY: LANE_HEADER_Y - 10, maxX: targetX + TARGET_W + 40, maxY: y + 40 };
    this.edgesSvg.setAttribute('width', String(this.worldBounds.maxX + 200));
    this.edgesSvg.setAttribute('height', String(this.worldBounds.maxY + 200));
    this.statsLabel.textContent = `${flows.length} async flow${flows.length === 1 ? '' : 's'}`;
    this.scheduleMinimapRender();
  }

  // -------------------------------------------------------------------------
  // Catalog Table, Dangling (with suggestions!), Outbound
  // -------------------------------------------------------------------------

  private renderCatalogView(): void {
    this.listContent.innerHTML = '';
    const endpoints = this.visibleEndpoints().filter((e) => this.matchesSearch(e));
    const dir = this.catalogSort.asc ? 1 : -1;
    endpoints.sort((a, b) => {
      switch (this.catalogSort.col) {
        case 'method': return a.method.localeCompare(b.method) * dir;
        case 'auth': return a.auth.level.localeCompare(b.auth.level) * dir;
        case 'callers': return (a.callers.length - b.callers.length) * dir;
        case 'db': return (a.touchedTables.length - b.touchedTables.length) * dir;
        case 'issues': return (this.diagnosticsForEndpoint(a.id).length - this.diagnosticsForEndpoint(b.id).length) * dir;
        default: return a.rawPath.localeCompare(b.rawPath) * dir;
      }
    });

    const table = document.createElement('table');
    table.className = 'api-table';
    const headRow = document.createElement('tr');
    for (const c of [
      { key: 'method' as CatalogSortCol, label: 'Method' },
      { key: 'path' as CatalogSortCol, label: 'Path' },
      { key: 'auth' as CatalogSortCol, label: 'Auth' },
      { label: 'Framework' },
      { label: 'Service' },
      { key: 'callers' as CatalogSortCol, label: 'Callers' },
      { key: 'db' as CatalogSortCol, label: 'DB' },
      { key: 'issues' as CatalogSortCol, label: 'Issues' },
    ]) {
      const th = document.createElement('th');
      if (c.key) {
        th.classList.add('sortable');
        const active = this.catalogSort.col === c.key;
        th.setAttribute('aria-sort', active ? (this.catalogSort.asc ? 'ascending' : 'descending') : 'none');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'api-th-btn';
        btn.textContent = `${c.label}${active ? (this.catalogSort.asc ? ' ▴' : ' ▾') : ''}`;
        btn.addEventListener('click', () => {
          this.catalogSort = active ? { col: c.key!, asc: !this.catalogSort.asc } : { col: c.key!, asc: true };
          this.renderCatalogView();
        });
        th.appendChild(btn);
      } else {
        th.textContent = c.label;
      }
      headRow.appendChild(th);
    }
    const thead = document.createElement('thead');
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const ep of endpoints) {
      const tr = document.createElement('tr');
      tr.className = ep.id === this.selectedId ? 'selected' : '';
      const diags = this.diagnosticsForEndpoint(ep.id);
      tr.innerHTML = `
        <td><span class="${methodClass(ep.method)}">${escapeHtml(ep.method)}</span></td>
        <td class="api-td-path">${escapeHtml(ep.rawPath)}${ep.deprecated ? ' <span class="api-pii-tag">deprecated</span>' : ''}</td>
        <td><span class="api-badge ${authBadgeClass(ep.auth.level)}">${authBadgeLabel(ep.auth.level)}</span></td>
        <td>${escapeHtml(ep.framework)}</td>
        <td>${escapeHtml(ep.serviceScope)}</td>
        <td>${ep.callers.length}</td>
        <td>${ep.touchedTables.length}</td>
        <td>${diags.length > 0 ? diags.length : '—'}</td>
      `;
      tr.addEventListener('click', () => this.selectEndpoint(ep.id));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    this.listContent.appendChild(table);
  }

  private renderDanglingList(): void {
    const wrap = document.createElement('div');
    wrap.className = 'api-section-list';
    const title = document.createElement('h3');
    title.className = 'api-section-title';
    title.textContent = `Dangling / Unmatched Client Calls (${this.catalog!.unmatchedCalls.length})`;
    wrap.appendChild(title);

    for (const u of this.catalog!.unmatchedCalls) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'api-ep-card api-card-error';
      card.innerHTML = `
        <div class="api-ep-top">
          <span class="${methodClass(u.method)}">${escapeHtml(u.method)}</span>
          <span class="api-ep-path">${escapeHtml(u.rawPath)}</span>
        </div>
        <div class="api-ep-meta">${escapeHtml(fileBasename(u.filePath))}:${u.line} · ${escapeHtml(u.reason ?? 'no matching route')}</div>
        ${u.suggestion ? `<div class="api-suggestion-badge">Did you mean: <code>${escapeHtml(u.suggestion)}</code></div>` : ''}
      `;
      card.addEventListener('click', () => this.cb.onOpenSource(u.filePath, u.line));
      wrap.appendChild(card);
    }
    this.listContent.appendChild(wrap);
  }

  private renderOutboundList(deps: OutboundApiDep[]): void {
    const wrap = document.createElement('div');
    wrap.className = 'api-section-list';
    const noTimeout = deps.filter((d) => !d.hasTimeout).length;
    const noRetry = deps.filter((d) => !d.hasRetry).length;
    const unhandled = deps.filter((d) => !d.hasErrorHandling).length;

    const strip = document.createElement('div');
    strip.className = 'api-outbound-strip';
    strip.innerHTML = `
      <span><strong>${deps.length}</strong> outbound</span>
      <span class="${noTimeout > 0 ? 'warn' : 'ok'}">${noTimeout} no timeout</span>
      <span class="${noRetry > 0 ? 'warn' : 'ok'}">${noRetry} no retry</span>
      <span class="${unhandled > 0 ? 'warn' : 'ok'}">${unhandled} unhandled</span>
    `;
    wrap.appendChild(strip);

    for (const d of deps) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `api-ep-card ${d.hasTimeout ? '' : 'api-card-warn'}`;
      card.innerHTML = `
        <div class="api-ep-top">
          <span class="api-badge api-badge-ext">${escapeHtml(d.provider)}</span>
          <span class="api-ep-path">${escapeHtml(`${d.method} ${d.baseUrl}${d.path}`)}</span>
        </div>
        <div class="api-ep-meta">${escapeHtml(fileBasename(d.filePath))}:${d.line} · ${d.hasTimeout ? 'timeout set' : 'no timeout'} · ${d.hasRetry ? 'retry set' : 'no retry'} · ${d.hasErrorHandling ? 'error handled' : 'unhandled'}</div>
      `;
      card.addEventListener('click', () => this.cb.onOpenSource(d.filePath, d.line));
      wrap.appendChild(card);
    }
    this.listContent.appendChild(wrap);
  }

  // -------------------------------------------------------------------------
  // Batch Safe GETs Runner (#28)
  // -------------------------------------------------------------------------

  private runBatchSafeGets(): void {
    if (!this.catalog) return;
    const safeGets = this.visibleEndpoints().filter(
      (ep) => ep.method === 'GET' && extractPathParams(ep).length === 0
    );
    if (safeGets.length === 0) return;
    for (const ep of safeGets.slice(0, 25)) {
      const url = substitutePathParams(ep.rawPath, this.activeBaseUrl, {});
      this.cb.onRunRequest({ endpointId: ep.id, method: 'GET', url, timeoutMs: this.requestTimeoutMs });
    }
  }

  // -------------------------------------------------------------------------
  // Tabbed Endpoint Workbench Inspector
  // -------------------------------------------------------------------------

  private renderInspector(): void {
    const ep = this.getSelectedEndpoint();
    if (!ep) return;

    this.inspectorTitle.innerHTML = `<span class="${methodClass(ep.method)}">${escapeHtml(ep.method)}</span> <span class="api-wb-title-path">${escapeHtml(ep.rawPath)}</span>`;
    this.inspectorSub.textContent = `${ep.filePath}:${ep.line} · ${ep.framework}`;

    this.inspectorTabsEl.innerHTML = '';
    const diags = this.diagnosticsForEndpoint(ep.id);
    const tabDefs = [
      { id: 'pipeline' as InspectorTab, label: diags.length > 0 ? `Pipeline (${diags.length})` : 'Pipeline' },
      { id: 'contract' as InspectorTab, label: 'Contract' },
      { id: 'try' as InspectorTab, label: 'Try It' },
      { id: 'blast' as InspectorTab, label: 'Blast' },
    ];
    const tabBtns: HTMLButtonElement[] = [];
    for (const t of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `api-wb-tab-${t.id}`;
      btn.role = 'tab';
      const isSel = this.activeInspectorTab === t.id;
      btn.setAttribute('aria-selected', String(isSel));
      btn.setAttribute('aria-controls', 'api-wb-tabpanel');
      btn.tabIndex = isSel ? 0 : -1;
      btn.className = `api-wb-tab ${isSel ? 'active' : ''}`;
      btn.textContent = t.label;
      btn.addEventListener('click', () => {
        this.activeInspectorTab = t.id;
        if (t.id === 'blast' && (!this.activeBlast || this.activeBlast.endpointId !== ep.id)) {
          this.cb.onRequestBlastRadius(ep.id);
        }
        this.renderInspector();
        requestAnimationFrame(() => this.inspectorTabsEl.querySelector<HTMLButtonElement>(`#api-wb-tab-${t.id}`)?.focus());
      });
      btn.addEventListener('keydown', (e) => {
        const idx = tabDefs.findIndex((x) => x.id === t.id);
        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabDefs.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabDefs.length) % tabDefs.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabDefs.length - 1;
        if (nextIdx >= 0) {
          e.preventDefault();
          const next = tabDefs[nextIdx].id;
          this.activeInspectorTab = next;
          if (next === 'blast' && (!this.activeBlast || this.activeBlast.endpointId !== ep.id)) {
            this.cb.onRequestBlastRadius(ep.id);
          }
          this.renderInspector();
          requestAnimationFrame(() => this.inspectorTabsEl.querySelector<HTMLButtonElement>(`#api-wb-tab-${next}`)?.focus());
        }
      });
      tabBtns.push(btn);
      this.inspectorTabsEl.appendChild(btn);
    }
    this.inspectorBody.setAttribute('aria-labelledby', `api-wb-tab-${this.activeInspectorTab}`);

    this.inspectorBody.innerHTML = '';

    const actions = document.createElement('div');
    actions.className = 'api-insp-actions';
    for (const [label, fn] of [
      ['Source', () => this.cb.onOpenSource(ep.filePath, ep.line)],
      ['Peek', () => this.cb.onQuickPeek(ep.filePath, ep.line)],
      ['Copy Path', () => this.cb.onCopyText(`${ep.method} ${ep.rawPath}`, 'endpoint')],
      ['Copy cURL', () => this.cb.onCopyText(buildCurlSnippet(ep.method, substitutePathParams(ep.rawPath, this.activeBaseUrl, this.pathParamValues.get(ep.id) ?? {}), {}), 'cURL')],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'erd-tool-btn';
      b.textContent = label;
      b.addEventListener('click', fn);
      actions.appendChild(b);
    }
    this.inspectorBody.appendChild(actions);

    switch (this.activeInspectorTab) {
      case 'pipeline': this.renderWorkbenchPipeline(ep); break;
      case 'contract': this.renderWorkbenchContract(ep); break;
      case 'try': this.renderWorkbenchTryIt(ep); break;
      case 'blast': this.renderWorkbenchBlast(ep); break;
    }
  }

  private renderWorkbenchPipeline(ep: ApiEndpoint): void {
    const pipe = document.createElement('div');
    pipe.className = 'api-pipeline';

    // Step 1: Callers (+ accessedFields #21)
    const sCallers = document.createElement('div');
    sCallers.className = 'api-pipe-step';
    sCallers.innerHTML = `<div class="api-pipe-head"><span class="api-pipe-dot dot-caller"></span><span>Callers (${ep.callers.length})</span></div>`;
    if (ep.callers.length === 0) {
      sCallers.innerHTML += '<div class="api-pipe-empty">No internal callers detected</div>';
    } else {
      const list = document.createElement('div');
      list.className = 'api-pipe-chips';
      for (const c of ep.callers) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `api-pipe-chip ${c.handlesErrors ? '' : 'chip-warn'}`;
        chip.textContent = `${fileBasename(c.filePath)}:${c.line}${c.handlesErrors ? '' : ' (no catch)'}`;
        if (c.accessedFields.length > 0) {
          chip.title = `Reads fields: ${c.accessedFields.join(', ')}`;
        }
        chip.addEventListener('click', () => this.cb.onJumpToCode(c.filePath));
        list.appendChild(chip);
      }
      sCallers.appendChild(list);
    }
    pipe.appendChild(sCallers);

    // Step 2: Auth & Middleware
    const sAuth = document.createElement('div');
    sAuth.className = 'api-pipe-step';
    sAuth.innerHTML = `
      <div class="api-pipe-head"><span class="api-pipe-dot dot-auth"></span><span>Auth &amp; Middleware</span><span class="api-badge ${authBadgeClass(ep.auth.level)}">${authBadgeLabel(ep.auth.level)}</span></div>
      <div class="api-pipe-pills">
        <span class="api-mini-pill ${ep.auth.validated ? 'ok' : ''}">${ep.auth.validated ? 'Validated' : 'Unvalidated'}</span>
        <span class="api-mini-pill ${ep.auth.rateLimited ? 'ok' : ''}">${ep.auth.rateLimited ? 'Rate limited' : 'No rate limit'}</span>
        ${ep.auth.roles.map((r) => `<span class="api-mini-pill role">Role: ${escapeHtml(r)}</span>`).join('')}
        ${ep.auth.middlewares.map((m) => `<span class="api-mini-pill mw">${escapeHtml(m)}</span>`).join('')}
      </div>
    `;
    pipe.appendChild(sAuth);

    // Step 3: Handler
    const sHandler = document.createElement('div');
    sHandler.className = 'api-pipe-step';
    sHandler.innerHTML = `<div class="api-pipe-head"><span class="api-pipe-dot dot-handler"></span><span>Handler</span></div>`;
    const hBtn = document.createElement('button');
    hBtn.type = 'button';
    hBtn.className = 'api-pipe-chip chip-handler';
    hBtn.textContent = `${ep.handlerName || 'anonymous'} · ${fileBasename(ep.filePath)}:${ep.line}`;
    hBtn.addEventListener('click', () => this.cb.onOpenSource(ep.filePath, ep.line));
    sHandler.appendChild(hBtn);
    if (ep.hopChain.length > 0) {
      const hops = document.createElement('div');
      hops.className = 'api-hop-list';
      for (const hop of ep.hopChain.slice(0, 8)) {
        const hItem = document.createElement('button');
        hItem.type = 'button';
        hItem.className = 'api-hop-item';
        hItem.textContent = `${hop.from} → ${hop.to} (${hop.kind})`;
        if (hop.sourcePath) hItem.addEventListener('click', () => this.cb.onOpenSource(hop.sourcePath!, hop.line ?? 1));
        hops.appendChild(hItem);
      }
      sHandler.appendChild(hops);
    }
    pipe.appendChild(sHandler);

    // Step 4: Downstream
    const sDown = document.createElement('div');
    sDown.className = 'api-pipe-step';
    sDown.innerHTML = `<div class="api-pipe-head"><span class="api-pipe-dot dot-db"></span><span>Downstream (${ep.touchedTables.length} DB · ${ep.outboundDeps.length} Ext)</span></div>`;
    if (ep.touchedTables.length === 0 && ep.outboundDeps.length === 0) {
      sDown.innerHTML += '<div class="api-pipe-empty">No DB tables or external API calls detected</div>';
    } else {
      const list = document.createElement('div');
      list.className = 'api-pipe-chips';
      for (const tbl of ep.touchedTables) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `api-pipe-chip chip-db ${tbl.hasPii ? 'chip-pii' : ''}`;
        chip.innerHTML = `DB: ${escapeHtml(tbl.table)}${tbl.hasPii ? ' <span class="api-pii-tag">PII</span>' : ''}`;
        chip.addEventListener('click', () => this.cb.onJumpToDbTable(tbl.table));
        list.appendChild(chip);
      }
      for (const depId of ep.outboundDeps) {
        const dep = this.catalog?.outboundDeps.find((d) => d.id === depId);
        if (!dep) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `api-pipe-chip chip-ext ${dep.hasTimeout ? '' : 'chip-warn'}`;
        chip.textContent = `${dep.provider}${dep.hasTimeout ? '' : ' (no timeout)'}`;
        chip.addEventListener('click', () => this.cb.onOpenSource(dep.filePath, dep.line));
        list.appendChild(chip);
      }
      sDown.appendChild(list);
    }
    pipe.appendChild(sDown);
    this.inspectorBody.appendChild(pipe);

    const diags = this.diagnosticsForEndpoint(ep.id);
    if (diags.length > 0) {
      const dSec = document.createElement('div');
      dSec.className = 'insp-section';
      dSec.innerHTML = `<div class="insp-sec-title">Diagnostics (${diags.length})</div>`;
      for (const d of diags) {
        const row = document.createElement('div');
        row.className = `insp-row-btn ${d.severity === 'error' ? 'insp-diag-err' : 'insp-diag-warn'}`;
        row.textContent = d.suggestion ? `${d.message} — ${d.suggestion}` : d.message;
        dSec.appendChild(row);
      }
      this.inspectorBody.appendChild(dSec);
    }

    const nSec = document.createElement('div');
    nSec.className = 'insp-section';
    nSec.innerHTML = '<div class="insp-sec-title">Architectural Note</div>';
    const area = document.createElement('textarea');
    area.className = 'insp-note-box';
    area.placeholder = 'Add an architectural note for this endpoint…';
    area.value = this.apiNotes[ep.id] ?? '';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'erd-tool-btn';
    saveBtn.style.marginTop = '6px';
    saveBtn.textContent = 'Save Note';
    saveBtn.addEventListener('click', () => {
      this.cb.onSaveNote(ep.id, area.value);
      this.updateRowBadges();
    });
    nSec.append(area, saveBtn);
    this.inspectorBody.appendChild(nSec);
  }

  private renderFieldList(fields: ApiSchemaField[], usedBy?: Map<string, number>, depth = 0): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'api-schema-list';
    if (depth > 0) wrap.style.paddingLeft = `${depth * 12}px`;

    for (const f of fields) {
      const row = f.sourceRef ? document.createElement('button') : document.createElement('div');
      if (row instanceof HTMLButtonElement) row.type = 'button';
      row.className = `api-schema-row ${f.sourceRef ? 'clickable' : ''}`;
      const usedCount = usedBy?.get(f.name) ?? 0;
      row.innerHTML = `
        <span class="api-schema-name">${escapeHtml(f.name)}${f.required ? '<span class="api-req-star">*</span>' : ''}${usedCount > 0 ? ` <span class="api-used-tag" title="Read by ${usedCount} caller(s)">${usedCount}×</span>` : ''}</span>
        <span class="api-schema-type">${escapeHtml(f.fieldType)}${f.nullable ? ' | null' : ''}</span>
      `;
      if (f.sourceRef) {
        row.title = `Jump to ${f.sourceRef.filePath}:${f.sourceRef.line}`;
        row.addEventListener('click', () => this.cb.onOpenSource(f.sourceRef!.filePath, f.sourceRef!.line));
      }
      wrap.appendChild(row);
      if (f.nested && f.nested.length > 0) {
        wrap.appendChild(this.renderFieldList(f.nested, usedBy, depth + 1));
      }
    }
    return wrap;
  }

  private renderWorkbenchContract(ep: ApiEndpoint): void {
    const { pathParams, queryParams, headers, requestBody, responses, statusCodes } = ep.contract;
    const usedBy = new Map<string, number>();
    for (const c of ep.callers) {
      for (const f of c.accessedFields) usedBy.set(f, (usedBy.get(f) ?? 0) + 1);
    }

    if (
      pathParams.length === 0 && queryParams.length === 0 && headers.length === 0 &&
      !requestBody && responses.length === 0 && statusCodes.length === 0
    ) {
      this.inspectorBody.innerHTML += '<div class="api-pipe-empty">No static request/response schema detected.</div>';
      return;
    }

    for (const [title, list] of [
      ['Path Params', pathParams],
      ['Query Params', queryParams],
      ['Headers', headers],
    ] as const) {
      if (list.length === 0) continue;
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">${title}</div>`;
      sec.appendChild(this.renderFieldList(list));
      this.inspectorBody.appendChild(sec);
    }

    if (requestBody) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">Request Body <span class="api-schema-src">${escapeHtml(requestBody.name || requestBody.source)}</span></div>`;
      if (requestBody.fields.length > 0) sec.appendChild(this.renderFieldList(requestBody.fields));
      else sec.innerHTML += `<div class="api-insp-kv">Source: ${escapeHtml(requestBody.source)}</div>`;
      this.inspectorBody.appendChild(sec);
    }

    if (statusCodes.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = '<div class="insp-sec-title">Emitted Status Codes</div>';
      const chips = document.createElement('div');
      chips.className = 'api-pipe-chips';
      for (const code of Array.from(new Set(statusCodes.map((s) => s.status))).sort((a, b) => a - b)) {
        const emit = statusCodes.find((s) => s.status === code)!;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `api-status-chip ${code >= 500 ? 'status-5xx' : code >= 400 ? 'status-4xx' : 'status-2xx'}`;
        btn.textContent = String(code);
        btn.title = `${emit.filePath}:${emit.line}`;
        btn.addEventListener('click', () => this.cb.onOpenSource(emit.filePath, emit.line));
        chips.appendChild(btn);
      }
      sec.appendChild(chips);
      this.inspectorBody.appendChild(sec);
    }

    if (responses.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = '<div class="insp-sec-title">Response Shapes</div>';
      for (const r of responses) {
        const h = document.createElement('div');
        h.className = 'api-insp-kv';
        h.innerHTML = `<strong>HTTP ${r.status}</strong>${r.schema?.name ? ` · ${escapeHtml(r.schema.name)}` : ''}`;
        sec.appendChild(h);
        if (r.schema && r.schema.fields.length > 0) {
          sec.appendChild(this.renderFieldList(r.schema.fields, usedBy));
        }
      }
      this.inspectorBody.appendChild(sec);
    }
  }

  private renderWorkbenchTryIt(ep: ApiEndpoint): void {
    // Environment selector (#24)
    const envSec = document.createElement('div');
    envSec.className = 'insp-section';
    const envRow = document.createElement('div');
    envRow.className = 'api-env-row';
    const envSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Select environment base URL',
      ariaLabel: 'Environment',
      value: this.activeEnvName,
      options: this.envs.map((e) => ({ value: e.name, label: `${e.name}` })),
    }).onChange((name) => {
      this.activeEnvName = name;
      saveApiEnvs(this.envs, this.activeEnvName);
      this.renderInspector();
    });

    const timeoutInput = document.createElement('input');
    timeoutInput.type = 'number';
    timeoutInput.className = 'api-input api-timeout-input';
    timeoutInput.value = String(this.requestTimeoutMs);
    timeoutInput.setAttribute('aria-label', 'Request timeout in milliseconds');
    timeoutInput.title = 'Request timeout (ms)';
    timeoutInput.addEventListener('change', () => {
      const n = Number(timeoutInput.value);
      if (Number.isFinite(n) && n >= 500) this.requestTimeoutMs = Math.min(30000, n);
    });
    envRow.append(envSel.el, timeoutInput);
    envSec.appendChild(envRow);

    // Interactive path params (#19)
    const params = extractPathParams(ep);
    const paramMap = this.pathParamValues.get(ep.id) ?? {};
    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.className = 'api-input';
    urlInput.setAttribute('aria-label', 'Request URL');
    urlInput.value = substitutePathParams(ep.rawPath, this.activeBaseUrl, paramMap);
    envSec.appendChild(urlInput);

    if (params.length > 0) {
      const pWrap = document.createElement('div');
      pWrap.className = 'api-param-grid';
      for (const p of params) {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'api-input';
        inp.placeholder = `:${p}`;
        inp.setAttribute('aria-label', `Path parameter ${p}`);
        inp.value = paramMap[p] ?? '';
        inp.addEventListener('input', () => {
          paramMap[p] = inp.value;
          this.pathParamValues.set(ep.id, paramMap);
          urlInput.value = substitutePathParams(ep.rawPath, this.activeBaseUrl, paramMap);
        });
        pWrap.appendChild(inp);
      }
      envSec.appendChild(pWrap);
    }

    // Custom Headers (#18)
    const hdrDetails = document.createElement('details');
    hdrDetails.className = 'api-details';
    const hdrs = this.customHeaders.get(ep.id) ?? [];
    hdrDetails.innerHTML = `<summary>Headers (${hdrs.filter((h) => h.key.trim()).length})</summary>`;
    const hdrList = document.createElement('div');
    hdrList.className = 'api-hdr-list';
    const rebuildHeaders = () => {
      hdrList.innerHTML = '';
      for (let i = 0; i < hdrs.length; i++) {
        const row = document.createElement('div');
        row.className = 'api-hdr-row';
        const k = document.createElement('input');
        k.className = 'api-input';
        k.placeholder = 'Header';
        k.setAttribute('aria-label', `Header ${i + 1} name`);
        k.value = hdrs[i].key;
        k.addEventListener('input', () => { hdrs[i].key = k.value; this.customHeaders.set(ep.id, hdrs); });
        const v = document.createElement('input');
        v.className = 'api-input';
        v.placeholder = 'Value';
        v.setAttribute('aria-label', `Header ${i + 1} value`);
        v.value = hdrs[i].value;
        v.addEventListener('input', () => { hdrs[i].value = v.value; this.customHeaders.set(ep.id, hdrs); });
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'erd-tool-btn';
        rm.textContent = '×';
        rm.addEventListener('click', () => { hdrs.splice(i, 1); this.customHeaders.set(ep.id, hdrs); rebuildHeaders(); });
        row.append(k, v, rm);
        hdrList.appendChild(row);
      }
      const addRow = document.createElement('div');
      addRow.className = 'api-insp-actions';
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'erd-tool-btn';
      addBtn.textContent = '+ Header';
      addBtn.addEventListener('click', () => { hdrs.push({ key: '', value: '' }); this.customHeaders.set(ep.id, hdrs); rebuildHeaders(); });
      const bearerBtn = document.createElement('button');
      bearerBtn.type = 'button';
      bearerBtn.className = 'erd-tool-btn';
      bearerBtn.textContent = '+ Bearer';
      bearerBtn.addEventListener('click', () => { hdrs.push({ key: 'Authorization', value: 'Bearer ' }); this.customHeaders.set(ep.id, hdrs); rebuildHeaders(); });
      addRow.append(addBtn, bearerBtn);
      hdrList.appendChild(addRow);
    };
    rebuildHeaders();
    hdrDetails.appendChild(hdrList);
    envSec.appendChild(hdrDetails);

    // Webhook Signing (#14)
    const whDetails = document.createElement('details');
    whDetails.className = 'api-details';
    if (ep.protocol === 'webhook') whDetails.open = true;
    whDetails.innerHTML = '<summary>Webhook Signature</summary>';
    const whRow = document.createElement('div');
    whRow.className = 'api-hdr-row';
    const whSecret = document.createElement('input');
    whSecret.type = 'password';
    whSecret.className = 'api-input';
    whSecret.placeholder = 'Signing secret';
    whSecret.setAttribute('aria-label', 'Webhook signing secret');
    whSecret.value = this.webhookSecrets.get(ep.id) ?? '';
    whSecret.addEventListener('input', () => this.webhookSecrets.set(ep.id, whSecret.value));
    const whStyle = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Webhook signature style',
      ariaLabel: 'Webhook style',
      value: this.webhookStyles.get(ep.id) ?? 'hmac',
      options: [
        { value: 'hmac', label: 'HMAC' },
        { value: 'github', label: 'GitHub' },
        { value: 'stripe', label: 'Stripe' },
      ],
    }).onChange((v) => this.webhookStyles.set(ep.id, v as 'hmac' | 'github' | 'stripe'));
    whRow.append(whSecret, whStyle.el);
    whDetails.appendChild(whRow);
    envSec.appendChild(whDetails);

    // Body
    let bodyArea: HTMLTextAreaElement | null = null;
    if (ep.method !== 'GET' && ep.method !== 'DELETE') {
      bodyArea = document.createElement('textarea');
      bodyArea.className = 'insp-note-box api-body-box';
      const sampleObj: Record<string, unknown> = {};
      for (const f of ep.contract.requestBody?.fields ?? []) {
        const ft = f.fieldType.toLowerCase();
        sampleObj[f.name] = ft.includes('num') || ft.includes('int') ? 0 : ft.includes('bool') ? false : '';
      }
      bodyArea.value = Object.keys(sampleObj).length > 0 ? JSON.stringify(sampleObj, null, 2) : '{}';
      envSec.appendChild(bodyArea);
    }

    const getHeadersObj = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const h of this.customHeaders.get(ep.id) ?? []) {
        if (h.key.trim()) out[h.key.trim()] = h.value;
      }
      return out;
    };

    const sendRow = document.createElement('div');
    sendRow.className = 'api-insp-actions';
    sendRow.style.marginTop = '8px';
    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'erd-tool-btn api-send-btn';
    sendBtn.textContent = `Send ${ep.method}`;
    sendBtn.addEventListener('click', () => {
      this.cb.onRunRequest({
        endpointId: ep.id,
        method: ep.method === 'ANY' ? 'GET' : ep.method,
        url: urlInput.value.trim(),
        headers: getHeadersObj(),
        body: bodyArea?.value,
        timeoutMs: this.requestTimeoutMs,
        webhookSecret: this.webhookSecrets.get(ep.id) || undefined,
        webhookStyle: this.webhookStyles.get(ep.id) ?? 'hmac',
      });
    });
    sendRow.appendChild(sendBtn);

    // Copy as snippet dropdown (#30)
    const snipSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Copy request as code snippet',
      ariaLabel: 'Copy snippet',
      value: '',
      options: [
        { value: '', label: 'Copy as…' },
        { value: 'curl', label: 'cURL' },
        { value: 'fetch', label: 'fetch (JS/TS)' },
        { value: 'axios', label: 'axios (JS/TS)' },
        { value: 'httpx', label: 'httpx (Python)' },
      ],
    }).onChange((fmt) => {
      snipSel.setValue('', true);
      if (!fmt) return;
      const u = urlInput.value.trim();
      const h = getHeadersObj();
      const b = bodyArea?.value;
      if (fmt === 'curl') this.cb.onCopyText(buildCurlSnippet(ep.method, u, h, b), 'cURL');
      else if (fmt === 'fetch') this.cb.onCopyText(buildFetchSnippet(ep.method, u, h, b), 'fetch snippet');
      else if (fmt === 'axios') this.cb.onCopyText(buildAxiosSnippet(ep.method, u, h, b), 'axios snippet');
      else if (fmt === 'httpx') this.cb.onCopyText(buildHttpxSnippet(ep.method, u, h, b), 'httpx snippet');
    });
    sendRow.appendChild(snipSel.el);

    const lastRes = this.lastResponses.get(ep.id);
    if (lastRes) {
      const saveSnapBtn = document.createElement('button');
      saveSnapBtn.type = 'button';
      saveSnapBtn.className = 'erd-tool-btn';
      saveSnapBtn.textContent = 'Save Snap';
      saveSnapBtn.addEventListener('click', () => this.cb.onSaveSnapshot({
        endpointId: ep.id, method: ep.method, url: urlInput.value.trim(),
        status: lastRes.status, durationMs: lastRes.durationMs, body: lastRes.body,
      }));
      const diffSnapBtn = document.createElement('button');
      diffSnapBtn.type = 'button';
      diffSnapBtn.className = 'erd-tool-btn';
      diffSnapBtn.textContent = 'Diff Snap';
      diffSnapBtn.addEventListener('click', () => this.cb.onDiffSnapshot({
        endpointId: ep.id, status: lastRes.status, durationMs: lastRes.durationMs, body: lastRes.body,
      }));
      sendRow.append(saveSnapBtn, diffSnapBtn);
    }
    envSec.appendChild(sendRow);

    if (lastRes) {
      const statusBar = document.createElement('div');
      statusBar.className = `api-res-status ${lastRes.ok ? 'ok' : 'err'}`;
      statusBar.textContent = lastRes.error
        ? `ERROR · ${lastRes.durationMs}ms`
        : `${lastRes.status} ${lastRes.statusText} · ${lastRes.durationMs}ms`;
      envSec.appendChild(statusBar);

      // Contract vs Live Response Drift Check (#29)
      if (!lastRes.error) {
        const drift = checkContractDrift(ep, lastRes.status, lastRes.body);
        if (drift !== null) {
          const dBadge = document.createElement('div');
          dBadge.className = `api-drift-box ${drift.length === 0 ? 'ok' : 'warn'}`;
          dBadge.textContent = drift.length === 0
            ? 'Contract check: matches static response schema'
            : `Contract drift: ${drift.slice(0, 5).map((d) => `${d.path} (${d.kind})`).join(', ')}`;
          envSec.appendChild(dBadge);
        }
      }

      // Response Headers (#18)
      const rHdrEntries = Object.entries(lastRes.headers ?? {});
      if (rHdrEntries.length > 0) {
        const rh = document.createElement('details');
        rh.className = 'api-details';
        rh.innerHTML = `<summary>Response Headers (${rHdrEntries.length})</summary>`;
        const pre = document.createElement('pre');
        pre.className = 'api-res-box';
        pre.textContent = rHdrEntries.map(([k, v]) => `${k}: ${v}`).join('\n');
        rh.appendChild(pre);
        envSec.appendChild(rh);
      }

      const resBox = document.createElement('pre');
      resBox.className = `api-res-box ${lastRes.ok ? 'ok' : 'err'}`;
      let pretty = lastRes.error ?? lastRes.body;
      if (!lastRes.error) {
        try { pretty = JSON.stringify(JSON.parse(lastRes.body), null, 2); } catch { /* plain text */ }
      }
      resBox.textContent = pretty.slice(0, 3000);
      envSec.appendChild(resBox);
    }

    // Golden Snapshot Diff with before → after values (#22)
    const lastDiff = this.lastDiffs.get(ep.id);
    if (lastDiff) {
      const dSec = document.createElement('div');
      dSec.className = 'insp-section';
      dSec.style.marginTop = '10px';
      const dBox = document.createElement('div');
      dBox.className = 'api-insp-kv';
      dBox.textContent = !lastDiff.hasSnapshot
        ? 'No saved snapshot yet — click Save Snap first.'
        : lastDiff.entries.length === 0 && !lastDiff.statusChanged
          ? `Matches snapshot (${lastDiff.afterStatus}, Δ${lastDiff.latencyDeltaMs ?? 0}ms)`
          : `Diff vs snapshot: status ${lastDiff.beforeStatus}→${lastDiff.afterStatus}, ${lastDiff.entries.length} change(s)`;
      dSec.appendChild(dBox);
      if (lastDiff.entries.length > 0) {
        const diffList = document.createElement('div');
        diffList.className = 'api-schema-list';
        for (const e of lastDiff.entries.slice(0, 20)) {
          const r = document.createElement('div');
          r.className = `api-schema-row diff-${e.kind}`;
          r.innerHTML = `<span class="api-schema-name">${escapeHtml(e.path)}</span><span class="api-schema-type">${escapeHtml(`${formatDiffVal(e.before)} → ${formatDiffVal(e.after)}`)}</span>`;
          diffList.appendChild(r);
        }
        dSec.appendChild(diffList);
      }
      envSec.appendChild(dSec);
    }

    this.inspectorBody.appendChild(envSec);
  }

  private renderWorkbenchBlast(ep: ApiEndpoint): void {
    const blast = this.activeBlast && this.activeBlast.endpointId === ep.id ? this.activeBlast : null;
    if (!blast) {
      this.inspectorBody.innerHTML += '<div class="api-pipe-empty">Computing upstream &amp; downstream blast radius…</div>';
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'api-blast-grid';
    grid.innerHTML = `
      <div class="api-blast-stat"><span class="api-blast-num">${blast.affectedUiComponents.length}</span><span class="api-blast-lbl">UI Components</span></div>
      <div class="api-blast-stat"><span class="api-blast-num">${blast.upstreamCallers.length}</span><span class="api-blast-lbl">Callers</span></div>
      <div class="api-blast-stat"><span class="api-blast-num">${blast.downstreamServices.length}</span><span class="api-blast-lbl">Downstream</span></div>
      <div class="api-blast-stat"><span class="api-blast-num">${blast.touchedTables.length}</span><span class="api-blast-lbl">DB Tables</span></div>
    `;
    this.inspectorBody.appendChild(grid);
    for (const [title, list, isDb] of [
      ['Affected UI Components', blast.affectedUiComponents, false],
      ['Downstream Services', blast.downstreamServices, false],
    ] as const) {
      if (list.length === 0) continue;
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">${title} (${list.length})</div>`;
      for (const f of list) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'insp-row-btn';
        b.textContent = `${fileBasename(f)} · ${f}`;
        b.addEventListener('click', () => (isDb ? this.cb.onJumpToDbTable(f) : this.cb.onJumpToCode(f)));
        sec.appendChild(b);
      }
      this.inspectorBody.appendChild(sec);
    }
    if (blast.touchedTables.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">Touched DB Tables (${blast.touchedTables.length})</div>`;
      for (const t of blast.touchedTables) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'insp-row-btn';
        b.textContent = `${t.table}${t.hasPii ? ` (PII: ${t.piiColumns.join(', ')})` : ''}`;
        b.addEventListener('click', () => this.cb.onJumpToDbTable(t.table));
        sec.appendChild(b);
      }
      this.inspectorBody.appendChild(sec);
    }
  }

  // -------------------------------------------------------------------------
  // Modals: Save View (#3), Trace Caller→DB Path (#11), Health Breakdown
  // -------------------------------------------------------------------------

  private openSaveViewModal(): void {
    const eps = this.multiSelected.size > 0
      ? Array.from(this.multiSelected)
      : this.visibleEndpoints().map((e) => e.id);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'api-input';
    input.setAttribute('aria-label', 'Saved API view name');
    input.placeholder = 'e.g. Billing API, Auth Flow…';
    input.value = this.activeViewName ?? '';

    const body = document.createElement('div');
    body.className = 'erd-health-modal-body';
    const note = document.createElement('div');
    note.className = 'api-insp-kv';
    note.textContent = `Saves ${eps.length} endpoint(s) and ${this.customPositions.size} custom card position(s).`;
    body.append(note, input);

    const save = () => {
      const name = input.value.trim();
      if (!name) return;
      const positions: Record<string, NodePos> = {};
      for (const [k, p] of this.customPositions) positions[k] = p;
      this.cb.onSaveView(name, eps, Object.keys(positions).length > 0 ? positions : undefined);
      this.activeViewName = name;
      this.modalBackdrop.classList.add('hidden');
    };
    this.openModal('Save API View', body, [{ label: 'Save View', primary: true, action: save }]);
    requestAnimationFrame(() => input.focus());
  }

  private openTracePathModal(defaultCaller?: string, defaultTable?: string): void {
    if (!this.catalog) return;
    const callers = Array.from(new Set(this.catalog.endpoints.flatMap((e) => e.callers.map((c) => c.filePath)))).sort();
    const tables = Array.from(new Set(this.catalog.endpoints.flatMap((e) => e.touchedTables.map((t) => t.table)))).sort();
    if (callers.length === 0 || tables.length === 0) return;

    let selCaller = defaultCaller ?? callers[0];
    let selTable = defaultTable ?? tables[0];

    const body = document.createElement('div');
    body.className = 'erd-health-modal-body';
    const cSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Frontend caller',
      ariaLabel: 'Caller',
      value: selCaller,
      options: callers.map((f) => ({ value: f, label: fileBasename(f) })),
    }).onChange((v) => { selCaller = v; });
    const tSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'DB table',
      ariaLabel: 'DB table',
      value: selTable,
      options: tables.map((t) => ({ value: t, label: t })),
    }).onChange((v) => { selTable = v; });
    body.append(cSel.el, tSel.el);

    this.openModal('Trace Caller → DB Path', body, [
      {
        label: 'Highlight Path',
        primary: true,
        action: () => {
          const matched = new Set<string>();
          for (const ep of this.catalog!.endpoints) {
            if (
              ep.callers.some((c) => c.filePath === selCaller) &&
              ep.touchedTables.some((t) => t.table === selTable)
            ) {
              matched.add(ep.id);
            }
          }
          this.activeTracePath = { callerFile: selCaller, table: selTable, endpointIds: matched };
          this.renderStatusBanner();
          this.applyCanvasHighlights();
          this.modalBackdrop.classList.add('hidden');
        },
      },
    ]);
  }

  private openHealthBreakdownModal(): void {
    if (!this.catalog) return;
    const score = this.catalog.healthScore;
    const breakdown = this.catalog.healthBreakdown ?? [];
    const diagnostics = this.catalog.diagnostics ?? [];

    const container = document.createElement('div');
    container.className = 'erd-health-modal-body';
    const formula = document.createElement('div');
    formula.className = 'erd-health-formula';
    const totalPenalty = breakdown.reduce((s, b) => s + b.penalty, 0);
    formula.textContent = totalPenalty === 0 ? '100 / 100 — No deductions.' : `100 − ${totalPenalty} pts = ${score} / 100`;
    container.appendChild(formula);

    if (breakdown.length > 0) {
      const list = document.createElement('div');
      list.className = 'erd-health-list';
      for (const item of breakdown) {
        const row = document.createElement('div');
        row.className = 'erd-health-row';
        row.innerHTML = `<div class="erd-health-row-label">${escapeHtml(item.label)} (${item.count})</div><div class="erd-health-row-pts">-${item.penalty} pts${item.penalty >= item.cap ? ' (cap)' : ''}</div>`;
        list.appendChild(row);
      }
      container.appendChild(list);
    }

    const shown = diagnostics.filter((d) => d.severity !== 'info');
    if (shown.length > 0) {
      const heading = document.createElement('div');
      heading.className = 'insp-sec-title';
      heading.textContent = `Findings (${shown.length})`;
      container.appendChild(heading);
      const findings = document.createElement('div');
      findings.className = 'erd-health-findings';
      for (const d of shown.slice(0, 40)) {
        const item = document.createElement('div');
        item.className = `erd-diag-item sev-${d.severity}`;
        item.innerHTML = `<div>${escapeHtml(d.message)}</div>`;
        const actions = document.createElement('div');
        actions.className = 'erd-health-actions';
        if (d.endpointId && this.catalog.endpoints.some((e) => e.id === d.endpointId)) {
          const jump = document.createElement('button');
          jump.type = 'button';
          jump.className = 'erd-mini-action';
          jump.textContent = 'Focus endpoint';
          jump.addEventListener('click', () => { this.modalBackdrop.classList.add('hidden'); this.selectEndpoint(d.endpointId!); });
          actions.appendChild(jump);
        }
        const openSrc = document.createElement('button');
        openSrc.type = 'button';
        openSrc.className = 'erd-mini-action';
        openSrc.textContent = `${fileBasename(d.filePath)}:${d.line}`;
        openSrc.addEventListener('click', () => this.cb.onOpenSource(d.filePath, d.line));
        actions.appendChild(openSrc);
        item.appendChild(actions);
        findings.appendChild(item);
      }
      container.appendChild(findings);
    }

    this.openModal(`API Health (${score}/100)`, container, []);
  }

  private closeModal(): void {
    this.modalBackdrop.classList.add('hidden');
    this.modalBackdrop.onkeydown = null;
    this.lastModalTrigger?.focus();
    this.lastModalTrigger = null;
  }

  private openModal(
    titleText: string,
    bodyEl: HTMLElement,
    buttons: Array<{ label: string; primary?: boolean; action: () => void }>
  ): void {
    this.lastModalTrigger = document.activeElement as HTMLElement | null;
    this.modalBackdrop.innerHTML = '';
    const dialog = document.createElement('div');
    dialog.className = 'prompt-dialog erd-modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'api-modal-title');
    const header = document.createElement('div');
    header.className = 'popover-row-between';
    const title = document.createElement('div');
    title.className = 'prompt-title';
    title.id = 'api-modal-title';
    title.textContent = titleText;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'insp-close';
    closeBtn.setAttribute('aria-label', 'Close dialog');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.closeModal());
    header.append(title, closeBtn);

    const footer = document.createElement('div');
    footer.className = 'prompt-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = buttons.length > 0 ? 'Cancel' : 'Close';
    cancel.addEventListener('click', () => this.closeModal());
    footer.appendChild(cancel);
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (b.primary) btn.className = 'api-send-btn';
      btn.textContent = b.label;
      btn.addEventListener('click', b.action);
      footer.appendChild(btn);
    }

    dialog.append(header, bodyEl, footer);
    this.modalBackdrop.appendChild(dialog);
    this.modalBackdrop.classList.remove('hidden');

    // Focus trap inside modal (#3)
    const getFocusable = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>('button, input, textarea, select, [tabindex]:not([tabindex="-1"])')).filter(
        (el) => !el.hasAttribute('disabled') && el.offsetParent !== null
      );
    this.modalBackdrop.onkeydown = (e) => {
      if (e.key !== 'Tab') return;
      const focusables = getFocusable();
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    requestAnimationFrame(() => getFocusable()[0]?.focus());
  }
}
