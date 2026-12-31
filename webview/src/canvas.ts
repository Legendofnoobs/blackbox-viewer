import { Application, BitmapText, Container, Graphics, Rectangle, Sprite, Text, TextStyle, Texture, TilingSprite } from 'pixi.js';
import {
  CARD_FOOTER_HEIGHT,
  CARD_HEADER_HEIGHT,
  CARD_LINE_HEIGHT,
  CARD_PAD_Y,
  CARD_SUMMARY_HEIGHT,
  CARD_WRAP_CHARS,
  computeGraphLayout,
  getAllFolderPaths,
  getCollapsibleTopLevelFolderPaths,
  measureCardHeight,
  wrapCodeLine,
  type CanvasLayout,
  type FoldState,
  type LayoutMode,
  type LayoutNode,
} from './layout';
import { tokenizeLine } from './syntax';
import { drawLanguageIcon, preloadSymbolIcons } from './fileIcons';
import { getCanvasPalette, getRoleAccent, hexNumToCss, type ThemeMode } from './canvasTheme';
import type { MinimapState } from './minimap';
import type {
  ChangedLine,
  DiffRow,
  FileCategory,
  FileDiagnosticsPayload,
  GraphEdge,
  GraphNode,
  HttpEndpoint,
} from './types';

export type ZoomTier = 'MACRO' | 'MESO' | 'MICRO';
export type EdgeMode = 'always' | 'focus' | 'off';
export type NavMode = 'auto' | 'trackpad' | 'mouse';
export type QuickFilter =
  | 'none'
  | 'changed'
  | 'errors'
  | 'cycles'
  | 'backwards'
  | 'rules'
  | 'deadcode'
  | 'routes'
  | 'unused';

export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface EdgePillInfo {
  label: string;
  x: number;
  y: number;
  variant: 'default' | 'route' | 'warning' | 'error';
}

export interface CanvasCallbacks {
  onOpenFile: (relativePath: string, originRect: ScreenRect, line?: number) => void;
  onSelectFile?: (relativePath: string | null) => void;
  onContextMenu?: (relativePath: string, clientX: number, clientY: number) => void;
  onFolderContextMenu?: (folderPath: string, clientX: number, clientY: number) => void;
  onCollapsedFoldersChange?: (folders: string[]) => void;
  onHoverFile?: (relativePath: string, rect: ScreenRect) => void;
  onHoverLeave?: () => void;
  onEdgePill?: (pill: EdgePillInfo | null) => void;
  onMinimapUpdate?: (state: MinimapState) => void;
  onZoomChange: (zoom: number, tier: ZoomTier) => void;
}

interface NodeView {
  node: LayoutNode;
  container: Container;
  macroSprite: Sprite;
  detailContainer: Container;
  detailSprites: Sprite[];
  detailTextures: Texture[];
  detailCanvases: HTMLCanvasElement[];
  detailTileKeys: Set<string>;
  detailBytes: number;
  lastDetailUsedAt: number;
  border: Graphics;
  macroTexture: Texture;
  macroCanvas: HTMLCanvasElement | null;
  macroReady: boolean;
  rasterScale: number;
  detailDirty: boolean;
  showingMacro: boolean;
  codeTop: number;
  visualRowLines: number[];
  sourceLineToVisualRow: Map<number, number>;
  cachedTotalVisualRows: number | null;
  cachedTotalVisualWrapChars: number;
  cachedTotalVisualDiffRef: DiffRow[] | undefined;
}

export interface CanvasPerfStats {
  fps: number;
  frameMs: number;
  visibleCards: number;
  totalCards: number;
  detailTextures: number;
  estimatedVramMb: number;
}

interface SectionView {
  container: Container;
  label: BitmapText;
  collapseBtn?: Graphics;
  folderPath?: string;
  descendantPaths?: string[];
  style: 'column' | 'zone';
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ActivePulse {
  kind: 'edit' | 'runtime';
  addedLines: number;
  removedLines: number;
  status?: number;
  durationMs?: number;
  startedAt: number;
  pulseDurationMs: number;
}

const MIN_ZOOM = 0.08;
const ABS_MIN_ZOOM = 0.005;
const MAX_ZOOM = 3.5;
const MAX_TILE_PIXELS = 2048;
const MAX_DETAIL_VRAM_BYTES = 64 * 1024 * 1024;
const SPATIAL_CELL_SIZE = 1024;
const MACRO_THRESHOLD = 0.42;
const MICRO_THRESHOLD = 0.9;
const PULSE_DURATION_MS = 4500;
const RADIUS_SM = 4;
const RADIUS_MD = 8;
const RADIUS_LG = 12;
const CARD_RADIUS = RADIUS_MD;
const GUTTER_X = 38;
const CODE_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const PLACEHOLDER_MACRO_TEXTURE = Texture.WHITE;

const ROLE_LABELS: Record<FileCategory, string> = {
  uiComponent: 'UI',
  pageOrEntry: 'ENTRY',
  apiClient: 'API',
  routeOrRouter: 'ROUTE',
  controllerOrHandler: 'CTRL',
  serviceOrDomain: 'SVC',
  dataOrSchema: 'DATA',
  utility: 'UTIL',
  source: 'SRC',
  config: 'CFG',
  test: 'TEST',
  generated: 'GEN',
  asset: 'ASSET',
  docs: 'DOCS',
};

export class BlackboxCanvas {
  private app = new Application();
  private dotGrid: TilingSprite | null = null;
  private dotGridTexture: Texture | null = null;
  private dotGridCanvas: HTMLCanvasElement | null = null;
  private world = new Container();
  private sectionLayer = new Container();
  private sectionLabelLayer = new Container();
  private shadowLayer = new Graphics();
  private edgeLayer = new Graphics();
  private activeEdgeLayer = new Graphics();
  private lspEdgeLayer = new Graphics();
  private hoverLineLayer = new Graphics();
  private pulseLayer = new Graphics();
  private nodeLayer = new Container();
  private layout: CanvasLayout | null = null;
  private rawNodes: GraphNode[] = [];
  private rawNodesByPath = new Map<string, GraphNode>();
  private rawEdges: GraphEdge[] = [];
  private layoutMode: LayoutMode = 'auto';
  private routesByFile = new Map<string, HttpEndpoint[]>();
  private routeCallTargets = new Set<string>();
  private neighborsByPath = new Map<string, Set<string>>();
  private edgesByPath = new Map<string, GraphEdge[]>();
  private spatialGrid = new Map<number, NodeView[]>();
  private visibleNodeViews: NodeView[] = [];
  private lastHighlightedPaths = new Set<string>();
  private activeTraceEdges: GraphEdge[] = [];
  private activeTraceEdgesLayout: CanvasLayout | null = null;
  private palette = getCanvasPalette('dark');
  private totalDetailVramBytes = 0;
  private activeDetailTextureCount = 0;
  private hostVisible = true;
  private renderScheduled = false;
  private tickerRunning = false;
  private lastFrameMs = 0;
  private smoothedFps = 0;
  private lastFrameTs = 0;
  private staticEdgesDirty = true;
  private staticShadowsDirty = true;
  private wheelGestureUntil = 0;
  private wheelGestureIsTrackpad = false;
  private wheelZoomRafId: number | null = null;
  private wheelZoomTarget: { cursorX: number; cursorY: number; zoom: number } | null = null;
  private panRafId: number | null = null;
  private pendingPanWorld: { x: number; y: number } | null = null;
  private pendingNodeDragPos: { x: number; y: number } | null = null;
  private bakeClock = 0;
  private notesByFile = new Map<string, string>();
  private diagnosticsByFile = new Map<string, FileDiagnosticsPayload>();
  private changedLinesByFile = new Map<string, ChangedLine[]>();
  private diffRowsByFile = new Map<string, DiffRow[]>();
  private changedLineTimers = new Map<string, number>();
  private foldedPaths = new Set<string>();
  private collapsedFolders = new Set<string>();
  private globalFold = false;
  private maxCardLines: number | null = null;
  private scrollOffsets = new Map<string, number>();
  private draggingNode: {
    view: NodeView;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null = null;
  private nodeViews: NodeView[] = [];
  private nodeViewByPath = new Map<string, NodeView>();
  private sectionViews: SectionView[] = [];
  private activePulses = new Map<string, ActivePulse>();
  private diffBadges = new Map<string, Text>();

  private zoom = 1;
  private currentTier: ZoomTier = 'MESO';
  private showEdges = true;
  private edgeMode: EdgeMode = 'always';
  private navMode: NavMode = 'auto';
  private theme: ThemeMode = 'dark';
  private pulseLayerDirty = false;
  private movedCards = false;
  private hoveredPath: string | null = null;
  private hoveredLine: number | null = null;
  private selectedPath: string | null = null;
  private lastTapAt = 0;
  private lastTapPath: string | null = null;
  private lastTapX = 0;
  private lastTapY = 0;
  private focusedNeighborPath: string | null = null;
  private onWindowPointerMove: ((e: PointerEvent) => void) | null = null;
  private onWindowPointerUp: (() => void) | null = null;
  private onWindowBlur: (() => void) | null = null;
  private onWindowKeyDown: ((e: KeyboardEvent) => void) | null = null;
  private onWindowKeyUp: ((e: KeyboardEvent) => void) | null = null;
  private spacePanActive = false;
  private onContextLost: ((e: Event) => void) | null = null;
  private onContextRestored: (() => void) | null = null;
  private reducedMotionQuery: MediaQueryList | null = null;
  private onReducedMotionChange: ((e: MediaQueryListEvent) => void) | null = null;
  private prefersReducedMotion = false;
  private contextLost = false;
  private bakeRafId: number | null = null;
  private lspOverlay: {
    sourcePath: string;
    sourceLine: number;
    links: { targetPath: string; targetLine: number; kind: 'definition' | 'reference' }[];
  } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private tracedPaths = new Set<string>();
  private traceMode: 'forward' | 'blast' = 'forward';
  private activeFilter: QuickFilter = 'none';
  private languageFilter: string | null = null;
  private heatmapMode = false;
  private hotspotMode = false;
  private agentHeatmapMode = false;
  private agentActivityByFile = new Map<
    string,
    { reads: number; edits: number; retries: number; isRuleFile: boolean }
  >();
  private prChangedFiles = new Set<string>();
  private prBlastFiles = new Set<string>();
  private prOverlayActive = false;
  private scrollCardWithoutShift = false;
  private showLenses = false;
  private maxZoom = MAX_ZOOM;
  private searchQuery = '';
  private flowPhase = 0;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private worldStartX = 0;
  private worldStartY = 0;
  private mounted = false;
  private cullScheduled = false;
  private crispTimer: number | null = null;
  private cameraAnimId: number | null = null;
  private savedCamera: { x: number; y: number; zoom: number } | null = null;
  private savedCameraBeforeTrace: { x: number; y: number; zoom: number } | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: CanvasCallbacks
  ) {}

  public async init(): Promise<void> {
    if (this.mounted) {
      return;
    }

    await Promise.all([
      preloadSymbolIcons(),
      this.app.init({
        resizeTo: this.host,
        autoStart: false,
        backgroundAlpha: 1,
        backgroundColor: getCanvasPalette(this.theme).bgDeepNum,
        antialias: true,
        powerPreference: 'low-power',
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      }),
    ]);

    this.host.appendChild(this.app.canvas);
    this.buildDotGrid();
    if (this.dotGrid) {
      this.app.stage.addChild(this.dotGrid);
    }
    this.world.addChild(
      this.sectionLayer,
      this.shadowLayer,
      this.edgeLayer,
      this.nodeLayer,
      this.sectionLabelLayer,
      this.hoverLineLayer,
      this.activeEdgeLayer,
      this.lspEdgeLayer,
      this.pulseLayer
    );
    this.app.stage.addChild(this.world);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.dotGrid) {
        this.dotGrid.width = this.host.clientWidth || 800;
        this.dotGrid.height = this.host.clientHeight || 600;
      }
      this.scheduleCull();
    });
    this.resizeObserver.observe(this.host);

    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.prefersReducedMotion = mq.matches;
      this.reducedMotionQuery = mq;
      this.onReducedMotionChange = (e) => {
        this.prefersReducedMotion = e.matches;
        this.updateTickerState();
      };
      mq.addEventListener?.('change', this.onReducedMotionChange);
    }

    this.onContextLost = (e) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestored = () => {
      this.contextLost = false;
      this.buildDotGrid();
      this.renderScene();
    };
    this.app.canvas.addEventListener('webglcontextlost', this.onContextLost, false);
    this.app.canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);

    this.app.ticker.add(() => this.tickPulses());
    this.app.ticker.stop();
    this.tickerRunning = false;
    this.bindInteractions();
    this.mounted = true;
    this.requestRender();
  }

  private getMinZoom(): number {
    if (!this.layout) {
      return MIN_ZOOM;
    }
    const { minX, minY, maxX, maxY } = this.layout.bounds;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const availW = Math.max(100, viewW - 84);
    const availH = Math.max(100, viewH - 114);
    const fitZoom = Math.min(availW / contentW, availH / contentH);
    return Math.max(ABS_MIN_ZOOM, Math.min(MIN_ZOOM, fitZoom * 0.85));
  }

  private currentFoldState(): FoldState {
    let extraVisualLinesByPath: Map<string, number> | undefined;
    if (this.diffRowsByFile.size > 0) {
      extraVisualLinesByPath = new Map();
      const wrapChars = Math.max(
        24,
        Math.min(CARD_WRAP_CHARS, Math.floor((468 - (GUTTER_X + 10) - 14) / 6.2))
      );
      for (const [rel, rows] of this.diffRowsByFile.entries()) {
        let extra = 0;
        for (const dr of rows) {
          if (dr.kind === 'del') {
            extra += wrapCodeLine(dr.text, wrapChars).length;
          }
        }
        if (extra > 0) {
          extraVisualLinesByPath.set(rel, extra);
        }
      }
    }
    return {
      globalFold: this.globalFold,
      foldedPaths: this.foldedPaths,
      maxPreviewLines: this.maxCardLines,
      extraVisualLinesByPath,
    };
  }

  private requestRender(): void {
    if (!this.mounted || !this.hostVisible || this.contextLost || this.renderScheduled) {
      return;
    }
    this.renderScheduled = true;
    requestAnimationFrame(() => {
      this.renderScheduled = false;
      if (!this.mounted || !this.hostVisible || this.contextLost) {
        return;
      }
      const t0 = performance.now();
      this.app.renderer.render(this.app.stage);
      const t1 = performance.now();
      this.lastFrameMs = t1 - t0;
      if (this.lastFrameTs > 0) {
        const dt = t1 - this.lastFrameTs;
        if (dt > 0 && dt < 1000) {
          const instFps = 1000 / dt;
          this.smoothedFps = this.smoothedFps === 0 ? instFps : this.smoothedFps * 0.85 + instFps * 0.15;
        }
      }
      this.lastFrameTs = t1;
    });
  }

  private updateTickerState(): void {
    const needsAnim =
      this.hostVisible &&
      (this.activePulses.size > 0 ||
        (this.tracedPaths.size > 0 && this.showEdges && !this.prefersReducedMotion));
    if (needsAnim && !this.tickerRunning && this.mounted) {
      this.tickerRunning = true;
      this.app.ticker.start();
    } else if (!needsAnim && this.tickerRunning && this.mounted) {
      this.tickerRunning = false;
      this.app.ticker.stop();
      if (this.pulseLayerDirty) {
        this.pulseLayer.clear();
        this.pulseLayerDirty = false;
        this.requestRender();
      }
    }
  }

  public setHostVisible(visible: boolean): void {
    if (this.hostVisible === visible) {
      return;
    }
    this.hostVisible = visible;
    if (!visible) {
      this.updateTickerState();
      if (this.bakeRafId !== null) {
        cancelAnimationFrame(this.bakeRafId);
        this.bakeRafId = null;
      }
      for (const nv of this.nodeViews) {
        if (nv.detailTextures.length > 0) {
          this.destroyDetailTextures(nv);
          if (nv.macroReady) {
            nv.macroSprite.visible = true;
          }
          nv.detailContainer.visible = false;
        }
      }
    } else {
      this.updateTickerState();
      this.scheduleCull();
      this.scheduleCrispRerender();
    }
  }

  public getPerfStats(): CanvasPerfStats {
    return {
      fps: Math.round(this.smoothedFps),
      frameMs: Math.round(this.lastFrameMs * 10) / 10,
      visibleCards: this.visibleNodeViews.length,
      totalCards: this.nodeViews.length,
      detailTextures: this.activeDetailTextureCount,
      estimatedVramMb: Math.round((this.totalDetailVramBytes / (1024 * 1024)) * 10) / 10,
    };
  }

  private buildDotGrid(): void {
    if (!this.app.stage) {
      return;
    }
    const pal = getCanvasPalette(this.theme);
    const tileSize = 24;
    const canvas = this.dotGridCanvas ?? document.createElement('canvas');
    canvas.width = tileSize;
    canvas.height = tileSize;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, tileSize, tileSize);
    ctx.fillStyle = this.theme === 'light' ? 'rgba(24, 24, 27, 0.12)' : 'rgba(237, 237, 237, 0.08)';
    ctx.beginPath();
    ctx.arc(1, 1, 1, 0, Math.PI * 2);
    ctx.fill();
    this.dotGridCanvas = canvas;

    if (this.dotGridTexture) {
      this.dotGridTexture.destroy(true);
    }
    this.dotGridTexture = Texture.from(canvas);
    this.app.renderer.background.color = pal.bgDeepNum;
    this.app.renderer.background.alpha = 1;

    const w = this.host.clientWidth || 800;
    const h = this.host.clientHeight || 600;
    if (!this.dotGrid) {
      this.dotGrid = new TilingSprite({ texture: this.dotGridTexture, width: w, height: h });
      this.dotGrid.eventMode = 'none';
      this.app.stage.addChildAt(this.dotGrid, 0);
    } else {
      this.dotGrid.texture = this.dotGridTexture;
      this.dotGrid.width = w;
      this.dotGrid.height = h;
    }
    this.updateDotGrid();
  }

  private updateDotGrid(): void {
    if (!this.dotGrid) {
      return;
    }
    const gridStep = Math.max(12, Math.min(48, 24 * this.zoom));
    const scale = gridStep / 24;
    this.dotGrid.tileScale.set(scale, scale);
    this.dotGrid.tilePosition.set(this.world.position.x, this.world.position.y);
  }

  private zeroCanvas(c: HTMLCanvasElement | null | undefined): void {
    if (!c) {
      return;
    }
    c.width = 0;
    c.height = 0;
  }

  private destroyDetailTextures(nv: NodeView): void {
    if (nv.detailBytes > 0) {
      this.totalDetailVramBytes = Math.max(0, this.totalDetailVramBytes - nv.detailBytes);
      nv.detailBytes = 0;
    }
    this.activeDetailTextureCount = Math.max(
      0,
      this.activeDetailTextureCount - nv.detailTextures.length
    );
    for (const tex of nv.detailTextures) {
      tex.destroy(true);
    }
    for (const c of nv.detailCanvases) {
      this.zeroCanvas(c);
    }
    nv.detailContainer.removeChildren().forEach((c) => c.destroy());
    nv.detailTextures = [];
    nv.detailCanvases = [];
    nv.detailSprites = [];
    nv.detailTileKeys.clear();
    nv.detailDirty = true;
    nv.visualRowLines = [];
    nv.sourceLineToVisualRow.clear();
  }

  private destroyMacroTexture(nv: NodeView): void {
    if (nv.macroTexture && nv.macroTexture !== PLACEHOLDER_MACRO_TEXTURE) {
      nv.macroTexture.destroy(true);
    }
    this.zeroCanvas(nv.macroCanvas);
    nv.macroCanvas = null;
    nv.macroTexture = PLACEHOLDER_MACRO_TEXTURE;
    nv.macroReady = false;
  }

  private evictDetailVramIfNeeded(): void {
    if (this.totalDetailVramBytes <= MAX_DETAIL_VRAM_BYTES) {
      return;
    }
    const candidates = this.nodeViews
      .filter((nv) => nv.detailBytes > 0 && !nv.container.visible)
      .sort((a, b) => a.lastDetailUsedAt - b.lastDetailUsedAt);
    for (const nv of candidates) {
      if (this.totalDetailVramBytes <= MAX_DETAIL_VRAM_BYTES) {
        break;
      }
      this.destroyDetailTextures(nv);
      if (nv.macroReady) {
        nv.macroSprite.visible = true;
      }
      nv.detailContainer.visible = false;
    }
    if (this.totalDetailVramBytes > MAX_DETAIL_VRAM_BYTES && this.currentTier === 'MACRO') {
      for (const nv of this.nodeViews) {
        if (this.totalDetailVramBytes <= MAX_DETAIL_VRAM_BYTES) {
          break;
        }
        if (nv.detailBytes > 0) {
          this.destroyDetailTextures(nv);
          if (nv.macroReady) {
            nv.macroSprite.visible = true;
          }
          nv.detailContainer.visible = false;
        }
      }
    }
  }

  private destroyNodeViewTextures(nv: NodeView): void {
    this.destroyDetailTextures(nv);
    this.destroyMacroTexture(nv);
  }

  private rebuildSpatialGrid(): void {
    this.spatialGrid.clear();
    for (const nv of this.nodeViews) {
      const n = nv.node;
      const x0 = Math.floor(n.x / SPATIAL_CELL_SIZE);
      const y0 = Math.floor(n.y / SPATIAL_CELL_SIZE);
      const x1 = Math.floor((n.x + n.width) / SPATIAL_CELL_SIZE);
      const y1 = Math.floor((n.y + n.height) / SPATIAL_CELL_SIZE);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const key = (gx + 32768) * 65536 + (gy + 32768);
          let bucket = this.spatialGrid.get(key);
          if (!bucket) {
            bucket = [];
            this.spatialGrid.set(key, bucket);
          }
          bucket.push(nv);
        }
      }
    }
  }

  public hasSavedCamera(): boolean {
    return this.savedCamera !== null;
  }

  public hasTrace(): boolean {
    return this.tracedPaths.size > 0;
  }

  public hasFocusedNeighbors(): boolean {
    return this.focusedNeighborPath !== null;
  }

  public clearFocusedNeighbors(): void {
    if (!this.focusedNeighborPath) {
      return;
    }
    this.focusedNeighborPath = null;
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
  }

  public setTheme(mode: ThemeMode): void {
    if (this.theme === mode) {
      return;
    }
    this.theme = mode;
    this.palette = getCanvasPalette(mode);
    this.buildDotGrid();
    this.renderSections();
    for (const nv of this.nodeViews) {
      this.destroyMacroTexture(nv);
      this.destroyDetailTextures(nv);
      if (nv.container.visible) {
        this.ensureMacroTexture(nv);
      }
    }
    this.staticEdgesDirty = true;
    this.staticShadowsDirty = true;
    this.applyHighlightState(true);
    this.cullViewport();
    this.scheduleCrispRerender();
  }

  public resetWorkspaceState(): void {
    this.cancelCameraAnimation();
    this.savedCamera = null;
    this.movedCards = false;
    this.foldedPaths.clear();
    this.collapsedFolders.clear();
    this.scrollOffsets.clear();
    this.activePulses.clear();
    this.lspOverlay = null;
    this.lspEdgeLayer.clear();
    this.focusedNeighborPath = null;
    this.tracedPaths.clear();
    this.savedCameraBeforeTrace = null;
    this.hoverLineLayer.clear();
    this.hoveredPath = null;
    this.hoveredLine = null;
    this.changedLinesByFile.clear();
    this.diffRowsByFile.clear();
    for (const timer of this.changedLineTimers.values()) {
      window.clearTimeout(timer);
    }
    this.changedLineTimers.clear();
  }

  private cancelCameraAnimation(): void {
    if (this.cameraAnimId !== null) {
      cancelAnimationFrame(this.cameraAnimId);
      this.cameraAnimId = null;
    }
  }

  public destroy(): void {
    this.cancelCameraAnimation();
    if (this.crispTimer !== null) {
      window.clearTimeout(this.crispTimer);
      this.crispTimer = null;
    }
    if (this.bakeRafId !== null) {
      cancelAnimationFrame(this.bakeRafId);
      this.bakeRafId = null;
    }
    if (this.wheelZoomRafId !== null) {
      cancelAnimationFrame(this.wheelZoomRafId);
      this.wheelZoomRafId = null;
    }
    if (this.panRafId !== null) {
      cancelAnimationFrame(this.panRafId);
      this.panRafId = null;
    }
    if (this.dotGridTexture) {
      this.dotGridTexture.destroy(true);
      this.dotGridTexture = null;
    }
    this.zeroCanvas(this.dotGridCanvas);
    this.dotGridCanvas = null;
    if (this.reducedMotionQuery && this.onReducedMotionChange) {
      this.reducedMotionQuery.removeEventListener?.('change', this.onReducedMotionChange);
    }
    if (this.mounted && this.onContextLost) {
      this.app.canvas.removeEventListener('webglcontextlost', this.onContextLost, false);
    }
    if (this.mounted && this.onContextRestored) {
      this.app.canvas.removeEventListener('webglcontextrestored', this.onContextRestored, false);
    }
    for (const timer of this.changedLineTimers.values()) {
      window.clearTimeout(timer);
    }
    this.changedLineTimers.clear();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.onWindowPointerMove) {
      window.removeEventListener('pointermove', this.onWindowPointerMove);
    }
    if (this.onWindowPointerUp) {
      window.removeEventListener('pointerup', this.onWindowPointerUp);
      window.removeEventListener('pointercancel', this.onWindowPointerUp);
    }
    if (this.onWindowBlur) {
      window.removeEventListener('blur', this.onWindowBlur);
    }
    if (this.onWindowKeyDown) {
      window.removeEventListener('keydown', this.onWindowKeyDown);
    }
    if (this.onWindowKeyUp) {
      window.removeEventListener('keyup', this.onWindowKeyUp);
    }
    for (const nv of this.nodeViews) {
      this.destroyNodeViewTextures(nv);
    }
    if (this.mounted) {
      this.app.destroy(true, { children: true });
      this.mounted = false;
    }
  }

  public setGraph(
    nodes: GraphNode[],
    edges: GraphEdge[],
    routes: HttpEndpoint[] = [],
    options?: { preserveCamera?: boolean }
  ): void {
    const preserve = options?.preserveCamera === true && this.layout !== null;
    this.rawNodes = nodes;
    this.rawNodesByPath = new Map(nodes.map((n) => [n.file.relativePath, n]));
    this.rawEdges = edges;
    this.routeCallTargets.clear();
    for (const e of edges) {
      if (e.kind === 'routeCall') {
        this.routeCallTargets.add(e.target);
      }
    }
    this.routesByFile.clear();
    for (const r of routes) {
      const list = this.routesByFile.get(r.filePath);
      if (list) {
        list.push(r);
      } else {
        this.routesByFile.set(r.filePath, [r]);
      }
    }
    this.layout = computeGraphLayout(
      nodes,
      edges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.rebuildLayoutEdgeIndex();
    this.hoveredPath = null;
    this.hoveredLine = null;
    this.hoverLineLayer.clear();
    if (!preserve) {
      this.movedCards = false;
      this.lspOverlay = null;
      this.lspEdgeLayer.clear();
    }
    if (preserve) {
      if (this.selectedPath && !this.layout.nodeByPath.has(this.selectedPath)) {
        this.selectedPath = null;
        this.callbacks.onSelectFile?.(null);
      }
      if (this.focusedNeighborPath && !this.layout.nodeByPath.has(this.focusedNeighborPath)) {
        this.focusedNeighborPath = null;
      }
      this.renderScene();
    } else {
      this.focusedNeighborPath = null;
      this.renderScene();
      this.fitToView();
    }
  }

  public setLayoutMode(mode: LayoutMode): void {
    if (this.layoutMode === mode) {
      return;
    }
    const prevMode = this.layoutMode;
    this.layoutMode = mode;
    this.movedCards = false;
    this.savedCamera = null;
    if (this.rawNodes.length === 0) {
      return;
    }
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      mode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.rebuildLayoutEdgeIndex();
    const needsFullScene =
      (this.collapsedFolders.size > 0 && (mode === 'groups' || prevMode === 'groups')) ||
      mode === 'treemap' ||
      prevMode === 'treemap';
    if (needsFullScene) {
      this.renderScene();
    } else {
      this.renderSections();
      for (const nv of this.nodeViews) {
        const updated = this.layout.nodeByPath.get(nv.node.data.file.relativePath);
        if (updated) {
          nv.node = updated;
          nv.container.position.set(updated.x, updated.y);
          nv.container.hitArea = new Rectangle(0, 0, updated.width, updated.height);
          nv.macroSprite.width = updated.width;
          nv.macroSprite.height = updated.height;
        }
      }
      this.rebuildSpatialGrid();
      this.staticEdgesDirty = true;
      this.staticShadowsDirty = true;
      this.applyHighlightState(true);
      this.cullViewport();
    }
    this.fitToView();
  }

  private rebuildLayoutEdgeIndex(): void {
    this.neighborsByPath.clear();
    this.edgesByPath.clear();
    const edgeSource = this.layout ? this.layout.edges : this.rawEdges;
    for (const e of edgeSource) {
      let srcSet = this.neighborsByPath.get(e.source);
      if (!srcSet) {
        srcSet = new Set();
        this.neighborsByPath.set(e.source, srcSet);
      }
      srcSet.add(e.target);
      let dstSet = this.neighborsByPath.get(e.target);
      if (!dstSet) {
        dstSet = new Set();
        this.neighborsByPath.set(e.target, dstSet);
      }
      dstSet.add(e.source);
      let srcEdges = this.edgesByPath.get(e.source);
      if (!srcEdges) {
        srcEdges = [];
        this.edgesByPath.set(e.source, srcEdges);
      }
      srcEdges.push(e);
      if (e.target !== e.source) {
        let dstEdges = this.edgesByPath.get(e.target);
        if (!dstEdges) {
          dstEdges = [];
          this.edgesByPath.set(e.target, dstEdges);
        }
        dstEdges.push(e);
      }
    }
  }

  private findCollapsedFolderNodeForPath(relativePath: string): LayoutNode | null {
    if (!this.layout || this.collapsedFolders.size === 0) {
      return null;
    }
    for (const n of this.layout.nodes) {
      if (n.isFolder && n.folderDescendantPaths?.includes(relativePath)) {
        return n;
      }
    }
    return null;
  }

  private anchorForFolderToggle(folderPath: string): { cx: number; cy: number; sx: number; sy: number } | null {
    if (!this.layout) {
      return null;
    }
    const collapsedNode = this.layout.nodeByPath.get(`__folder__:${folderPath}`);
    if (collapsedNode) {
      const cx = collapsedNode.x + collapsedNode.width / 2;
      const cy = collapsedNode.y + collapsedNode.height / 2;
      return { cx, cy, sx: cx * this.zoom + this.world.position.x, sy: cy * this.zoom + this.world.position.y };
    }
    const sec = this.layout.sections.find((s) => s.folderPath === folderPath);
    if (sec) {
      const cx = sec.x + sec.width / 2;
      const cy = sec.y + sec.height / 2;
      return { cx, cy, sx: cx * this.zoom + this.world.position.x, sy: cy * this.zoom + this.world.position.y };
    }
    return null;
  }

  private restoreFolderAnchor(folderPath: string, anchor: { sx: number; sy: number } | null): void {
    if (!anchor || !this.layout) {
      return;
    }
    const collapsedNode = this.layout.nodeByPath.get(`__folder__:${folderPath}`);
    if (collapsedNode) {
      const ncx = collapsedNode.x + collapsedNode.width / 2;
      const ncy = collapsedNode.y + collapsedNode.height / 2;
      this.world.position.set(anchor.sx - ncx * this.zoom, anchor.sy - ncy * this.zoom);
      return;
    }
    const sec = this.layout.sections.find((s) => s.folderPath === folderPath);
    if (sec) {
      const ncx = sec.x + sec.width / 2;
      const ncy = sec.y + sec.height / 2;
      this.world.position.set(anchor.sx - ncx * this.zoom, anchor.sy - ncy * this.zoom);
    }
  }

  public getCollapsedFolders(): string[] {
    return Array.from(this.collapsedFolders);
  }

  public setCollapsedFolders(folders: string[]): void {
    this.collapsedFolders = new Set(folders);
  }

  public toggleFolderCollapse(folderPath: string): void {
    const anchor = this.anchorForFolderToggle(folderPath);
    const willCollapse = !this.collapsedFolders.has(folderPath);
    if (willCollapse) {
      this.collapsedFolders.add(folderPath);
    } else {
      this.collapsedFolders.delete(folderPath);
    }
    this.callbacks.onCollapsedFoldersChange?.(Array.from(this.collapsedFolders));
    if (this.rawNodes.length === 0) {
      return;
    }
    // Clear selection if selected file is now hidden inside the newly collapsed folder
    if (
      willCollapse &&
      this.selectedPath &&
      !this.selectedPath.startsWith('__folder__:') &&
      (this.selectedPath === folderPath || this.selectedPath.startsWith(`${folderPath}/`))
    ) {
      this.selectedPath = null;
      this.callbacks.onSelectFile?.(null);
    }
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.rebuildLayoutEdgeIndex();
    this.restoreFolderAnchor(folderPath, anchor);
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.hoveredPath = null;
    this.renderScene();
    this.emitMinimap();
  }

  public collapseAllFolders(): void {
    if (this.rawNodes.length === 0) {
      return;
    }
    const targets = getCollapsibleTopLevelFolderPaths(this.rawNodes);
    this.collapsedFolders = new Set(targets);
    this.callbacks.onCollapsedFoldersChange?.(Array.from(this.collapsedFolders));
    if (this.selectedPath && !this.selectedPath.startsWith('__folder__:')) {
      const hidden = targets.some(
        (fp) => this.selectedPath === fp || this.selectedPath!.startsWith(`${fp}/`)
      );
      if (hidden) {
        this.selectedPath = null;
        this.callbacks.onSelectFile?.(null);
      }
    }
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.rebuildLayoutEdgeIndex();
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.hoveredPath = null;
    this.renderScene();
    this.fitToView();
  }

  public expandAllFolders(): void {
    if (this.collapsedFolders.size === 0 || this.rawNodes.length === 0) {
      return;
    }
    this.collapsedFolders.clear();
    this.callbacks.onCollapsedFoldersChange?.([]);
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.rebuildLayoutEdgeIndex();
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.hoveredPath = null;
    this.renderScene();
    this.fitToView();
  }

  public expandFolderRecursive(folderPath: string): void {
    let changed = false;
    for (const fp of Array.from(this.collapsedFolders)) {
      if (fp === folderPath || fp.startsWith(`${folderPath}/`)) {
        this.collapsedFolders.delete(fp);
        changed = true;
      }
    }
    if (!changed || this.rawNodes.length === 0) {
      return;
    }
    this.callbacks.onCollapsedFoldersChange?.(Array.from(this.collapsedFolders));
    const anchor = this.anchorForFolderToggle(folderPath);
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.rebuildLayoutEdgeIndex();
    this.restoreFolderAnchor(folderPath, anchor);
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.hoveredPath = null;
    this.renderScene();
    this.emitMinimap();
  }

  public collapseSiblingFolders(folderPath: string): void {
    if (this.rawNodes.length === 0) {
      return;
    }
    const all = getAllFolderPaths(this.rawNodes);
    const parentPrefix = folderPath.includes('/')
      ? folderPath.slice(0, folderPath.lastIndexOf('/'))
      : '';
    const targets = parentPrefix
      ? all.filter(
          (p) =>
            p !== folderPath &&
            p.startsWith(`${parentPrefix}/`) &&
            !p.slice(parentPrefix.length + 1).includes('/')
        )
      : getCollapsibleTopLevelFolderPaths(this.rawNodes).filter((p) => p !== folderPath);
    if (targets.length === 0) {
      return;
    }
    for (const t of targets) {
      this.collapsedFolders.add(t);
    }
    this.callbacks.onCollapsedFoldersChange?.(Array.from(this.collapsedFolders));
    const anchor = this.anchorForFolderToggle(folderPath);
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.rebuildLayoutEdgeIndex();
    this.restoreFolderAnchor(folderPath, anchor);
    this.renderScene();
    this.emitMinimap();
  }

  private focusSectionBounds(sec: { x: number; y: number; width: number; height: number }): void {
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const pad = 72;
    const targetZoom = Math.max(
      this.getMinZoom(),
      Math.min(
        1.05,
        Math.min(
          Math.max(120, viewW - pad * 2) / Math.max(1, sec.width),
          Math.max(120, viewH - pad * 2) / Math.max(1, sec.height)
        )
      )
    );
    const tx = viewW / 2 - (sec.x + sec.width / 2) * targetZoom;
    const ty = viewH / 2 - (sec.y + sec.height / 2) * targetZoom;
    this.animateCameraTo(tx, ty, targetZoom, 240);
  }

  public focusFolder(folderPath: string): void {
    if (!this.layout) {
      return;
    }
    const collapsed = this.layout.nodeByPath.get(`__folder__:${folderPath}`);
    if (collapsed) {
      this.fitPaths([collapsed.data.file.relativePath]);
      return;
    }
    const sec = this.layout.sections.find((s) => s.folderPath === folderPath);
    if (!sec) {
      return;
    }
    this.focusSectionBounds(sec);
  }

  public areAllFoldersCollapsed(): boolean {
    if (this.rawNodes.length === 0) {
      return false;
    }
    const targets = getCollapsibleTopLevelFolderPaths(this.rawNodes);
    return targets.length > 0 && targets.every((fp) => this.collapsedFolders.has(fp));
  }

  public collapseTopLevelFolders(nodes: GraphNode[]): void {
    const targets = getCollapsibleTopLevelFolderPaths(nodes);
    if (targets.length > 0) {
      this.collapsedFolders = new Set(targets);
      this.callbacks.onCollapsedFoldersChange?.(Array.from(this.collapsedFolders));
    }
  }

  private renderSections(): void {
    this.sectionLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.sectionLabelLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.sectionViews = [];
    if (!this.layout) {
      return;
    }

    const palette = getCanvasPalette(this.theme);
    const labelStyle = {
      fontFamily: CODE_FONT,
      fontSize: 13,
      fontWeight: '500' as const,
      fill: palette.sectionLabelNum,
    };

    for (const s of this.layout.sections) {
      const sectionContainer = new Container();
      const g = new Graphics();
      if (s.style === 'zone') {
        const depth = s.depth ?? 0;
        const isOrphans = s.variant === 'orphans';
        const isIsland = s.variant === 'island';
        const fillAlpha = isOrphans ? 0.22 : Math.min(0.68, 0.34 + depth * 0.08);
        const strokeColor = isOrphans
          ? palette.hairlineNum
          : isIsland
            ? palette.accentNum
            : palette.sectionZoneStroke[Math.min(depth, palette.sectionZoneStroke.length - 1)];
        const strokeAlpha = isOrphans ? 0.75 : isIsland ? 0.28 : 1;
        g.roundRect(s.x, s.y, s.width, s.height, RADIUS_LG);
        g.fill({ color: palette.sectionZoneFillNum, alpha: fillAlpha });
        g.stroke({
          color: strokeColor,
          width: isOrphans ? 1 : depth === 0 ? 1.5 : 1,
          alpha: strokeAlpha,
          pixelLine: true,
        });
      } else {
        // Subtle column underline header for Flow mode (zero noisy boxes!)
        g.moveTo(s.x + 28, s.y + 30);
        g.lineTo(s.x + s.width - 28, s.y + 30);
        g.stroke({ color: palette.sectionHeaderRuleNum, width: 1, pixelLine: true });
      }
      sectionContainer.addChild(g);

      const countSuffix =
        s.style === 'zone' &&
        s.directCount !== undefined &&
        s.childFolderCount !== undefined &&
        s.childFolderCount > 0 &&
        s.directCount > 0
          ? `${s.directCount}/${s.count}`
          : `${s.count}`;
      let healthSuffix = '';
      if (s.variant === 'island' && s.descendantPaths) {
        let errCount = 0;
        let cycCount = 0;
        let modCount = 0;
        for (const dp of s.descendantPaths) {
          errCount += this.diagnosticsByFile.get(dp)?.errorCount ?? 0;
          const rn = this.rawNodesByPath.get(dp);
          if (rn?.inCycle) cycCount++;
          if (rn?.gitStatus !== null && rn?.gitStatus !== undefined) modCount++;
        }
        const bits: string[] = [];
        if (errCount > 0) bits.push(`${errCount} err`);
        if (cycCount > 0) bits.push(`${cycCount} cyc`);
        if (modCount > 0) bits.push(`${modCount} mod`);
        if (bits.length > 0) {
          healthSuffix = `  ·  ${bits.join(' · ')}`;
        }
      }
      const maxLabelChars = Math.max(12, Math.floor((s.width - (s.style === 'zone' ? 76 : 56)) / 7.8));
      const fullLabel = `${s.label}  ·  ${countSuffix}${healthSuffix}`;
      const displayLabel =
        fullLabel.length > maxLabelChars ? `${fullLabel.slice(0, maxLabelChars - 1)}…` : fullLabel;

      const label = new BitmapText({
        text: displayLabel,
        style: labelStyle,
      });
      label.position.set(s.style === 'zone' ? s.x + 18 : s.x + 28, s.y + 11);
      if (s.style === 'zone') {
        label.eventMode = 'static';
        label.cursor = 'pointer';
        const secBounds = { x: s.x, y: s.y, width: s.width, height: s.height };
        label.on('pointerdown', (e) => e.stopPropagation());
        label.on('pointertap', (e) => {
          e.stopPropagation();
          this.focusSectionBounds(secBounds);
        });
      }
      this.sectionLabelLayer.addChild(label);

      // Interactive zoom-invariant collapse toggle button on Groups folder headers
      let collapseBtn: Graphics | undefined;
      if (s.style === 'zone' && s.folderPath) {
        const btnSize = 20;
        const btn = new Graphics();
        const drawBtn = (hovered: boolean) => {
          btn.clear();
          btn.roundRect(0, 0, btnSize, btnSize, RADIUS_SM);
          btn.fill({
            color: hovered ? palette.cardRaisedNum : palette.sectionBtnFillNum,
            alpha: hovered ? 1 : 0.92,
          });
          btn.stroke({
            color: hovered ? palette.selectedBorderNum : palette.sectionBtnStrokeNum,
            width: 1,
            pixelLine: true,
          });
          btn.moveTo(5.5, btnSize / 2);
          btn.lineTo(btnSize - 5.5, btnSize / 2);
          btn.stroke({
            color: hovered ? palette.accentNum : palette.sectionBtnIconNum,
            width: 1.5,
          });
        };
        drawBtn(false);
        btn.position.set(s.x + s.width - btnSize - 14, s.y + 10);
        btn.eventMode = 'static';
        btn.cursor = 'pointer';
        const fp = s.folderPath;
        btn.on('pointerover', () => {
          drawBtn(true);
          this.requestRender();
        });
        btn.on('pointerout', () => {
          drawBtn(false);
          this.requestRender();
        });
        btn.on('pointerdown', (e) => {
          e.stopPropagation();
        });
        btn.on('pointertap', (e) => {
          e.stopPropagation();
          this.toggleFolderCollapse(fp);
        });
        this.sectionLabelLayer.addChild(btn);
        collapseBtn = btn;
      }

      this.sectionLayer.addChild(sectionContainer);
      this.sectionViews.push({
        container: sectionContainer,
        label,
        collapseBtn,
        folderPath: s.folderPath,
        descendantPaths: s.descendantPaths,
        style: s.style,
        depth: s.depth ?? 0,
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
      });
    }
  }

  public setShowEdges(show: boolean): void {
    this.edgeMode = show ? 'always' : 'off';
    this.showEdges = show;
    this.staticEdgesDirty = true;
    this.updateTickerState();
    this.redrawEdges();
    this.requestRender();
  }

  public setNavMode(mode: NavMode): void {
    this.navMode = mode;
  }

  public getBreadcrumbForViewport(): string | null {
    if (!this.layout || this.layout.nodes.length === 0) {
      return null;
    }
    const target = this.selectedPath
      ? this.layout.nodeByPath.get(this.selectedPath)
      : (() => {
          const viewW = this.host.clientWidth || 800;
          const viewH = this.host.clientHeight || 600;
          const cx = (viewW / 2 - this.world.position.x) / this.zoom;
          const cy = (viewH / 2 - this.world.position.y) / this.zoom;
          let best: LayoutNode | undefined;
          let bestDist = Infinity;
          for (const n of this.layout!.nodes) {
            const d = Math.hypot(n.x + n.width / 2 - cx, n.y + n.height / 2 - cy);
            if (d < bestDist) {
              bestDist = d;
              best = n;
            }
          }
          return best;
        })();
    if (!target) {
      return null;
    }
    const modeLabel =
      this.layoutMode === 'flow'
        ? 'Flow'
        : this.layoutMode === 'groups'
          ? 'Groups'
          : this.layoutMode === 'auto'
            ? 'Auto'
            : 'Map';
    if (target.isFolder) {
      return `${modeLabel} › ${target.folderPath ?? target.data.file.name} (${target.folderFileCount ?? 0} files)`;
    }
    const dir = target.data.file.directory ? `${target.data.file.directory} › ` : '';
    return `${modeLabel} › ${dir}${target.data.file.name}`;
  }

  public setEdgeMode(mode: EdgeMode): void {
    this.edgeMode = mode;
    this.showEdges = mode !== 'off';
    this.staticEdgesDirty = true;
    this.updateTickerState();
    this.redrawEdges();
    this.requestRender();
  }

  public exportCanvasAsPng(): string | null {
    if (!this.mounted || this.contextLost) {
      return null;
    }
    const prevBgColor = this.app.renderer.background.color;
    try {
      this.app.renderer.background.color = getCanvasPalette(this.theme).bgDeepNum;
      this.app.renderer.background.alpha = 1;
      const extractor = this.app.renderer.extract;
      let dataUrl: string;
      if (extractor && typeof extractor.canvas === 'function') {
        const extracted = extractor.canvas({
          target: this.app.stage,
          clearColor: getCanvasPalette(this.theme).bgDeepNum,
        });
        dataUrl = (extracted as HTMLCanvasElement).toDataURL('image/png');
      } else {
        this.app.renderer.render(this.app.stage);
        dataUrl = this.app.canvas.toDataURL('image/png');
      }
      this.app.renderer.background.color = prevBgColor;
      this.app.renderer.background.alpha = 0;
      this.app.renderer.render(this.app.stage);
      return dataUrl;
    } catch {
      this.app.renderer.background.color = prevBgColor;
      this.app.renderer.background.alpha = 0;
      return null;
    }
  }

  public isolateConnectedIsland(startPath: string): string[] {
    if (!this.layout) {
      return [];
    }
    const adj = new Map<string, Set<string>>();
    const add = (a: string, b: string) => {
      let s = adj.get(a);
      if (!s) {
        s = new Set();
        adj.set(a, s);
      }
      s.add(b);
    };
    for (const e of this.layout.edges) {
      add(e.source, e.target);
      add(e.target, e.source);
    }
    const seen = new Set<string>([startPath]);
    const queue = [startPath];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const nxt of adj.get(curr) ?? []) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    const list = Array.from(seen);
    this.setTracedPaths(list, 'forward');
    this.fitPaths(list);
    return list;
  }

  public resetCardPositions(): void {
    if (!this.movedCards || this.rawNodes.length === 0) {
      return;
    }
    this.movedCards = false;
    this.reflowPreservingTextures();
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
  }

  public getSearchMatches(): string[] {
    if (!this.layout || !this.searchQuery) {
      return [];
    }
    const matches: string[] = [];
    for (const n of this.layout.nodes) {
      if (n.isFolder) {
        const descendants = n.folderDescendantPaths ?? [];
        for (const p of descendants) {
          const raw = this.rawNodesByPath.get(p);
          if (raw && this.matchesSearch(raw)) {
            matches.push(p);
          }
        }
      } else if (this.matchesSearch(n.data)) {
        matches.push(n.data.file.relativePath);
      }
    }
    return matches;
  }

  public focusMatchAt(index: number): string | null {
    const matches = this.getSearchMatches();
    if (matches.length === 0) {
      return null;
    }
    const wrapped = ((index % matches.length) + matches.length) % matches.length;
    const target = matches[wrapped];
    this.focusNode(target);
    return target;
  }

  public setActiveFilter(filter: QuickFilter): void {
    this.activeFilter = filter;
    this.applyHighlightState();
    this.redrawEdges();
  }

  public setLanguageFilter(language: string | null): void {
    this.languageFilter = language;
    this.applyHighlightState();
    this.redrawEdges();
  }

  public getHealthCounts(): {
    errors: number;
    cycles: number;
    backwards: number;
    modified: number;
    routes: number;
    unused: number;
  } {
    let errors = 0;
    let cycles = 0;
    let backwards = 0;
    let modified = 0;
    let routes = 0;
    let unused = 0;
    for (const d of this.rawNodes) {
      if ((this.diagnosticsByFile.get(d.file.relativePath)?.errorCount ?? 0) > 0) {
        errors++;
      }
      if (d.inCycle) {
        cycles++;
      }
      if ((d.backwardsCount ?? 0) > 0) {
        backwards++;
      }
      if (d.gitStatus !== null) {
        modified++;
      }
      if ((this.routesByFile.get(d.file.relativePath)?.length ?? 0) > 0) {
        routes++;
      }
      if (d.isUnreferenced) {
        unused++;
      }
    }
    return { errors, cycles, backwards, modified, routes, unused };
  }

  public matchesActiveFilter(node: GraphNode): boolean {
    if (this.languageFilter && node.file.language !== this.languageFilter) {
      return false;
    }
    switch (this.activeFilter) {
      case 'changed':
        return node.gitStatus !== null;
      case 'errors':
        return (this.diagnosticsByFile.get(node.file.relativePath)?.errorCount ?? 0) > 0;
      case 'cycles':
        return node.inCycle;
      case 'backwards':
        return (node.backwardsCount ?? 0) > 0;
      case 'rules':
        return (node.ruleViolationCount ?? 0) > 0;
      case 'deadcode': {
        const routes = this.routesByFile.get(node.file.relativePath) ?? [];
        const hasIncomingRouteCall = this.routeCallTargets.has(node.file.relativePath);
        const unreachableRoute = routes.length > 0 && !hasIncomingRouteCall && node.incomingCount === 0;
        return node.isUnreferenced || unreachableRoute;
      }
      case 'routes':
        return (this.routesByFile.get(node.file.relativePath)?.length ?? 0) > 0;
      case 'unused':
        return node.isUnreferenced;
      case 'none':
      default:
        return true;
    }
  }

  private matchesLayoutNodeFilter(n: LayoutNode): boolean {
    if (n.isFolder && n.folderDescendantPaths) {
      return n.folderDescendantPaths.some((p) => {
        const raw = this.rawNodesByPath.get(p);
        return raw ? this.matchesActiveFilter(raw) : false;
      });
    }
    return this.matchesActiveFilter(n.data);
  }

  private matchesLayoutNodeSearch(n: LayoutNode): boolean {
    if (!this.searchQuery) {
      return true;
    }
    if (n.isFolder && n.folderDescendantPaths) {
      return n.folderDescendantPaths.some((p) => {
        const raw = this.rawNodesByPath.get(p);
        return raw ? this.matchesSearch(raw) : false;
      });
    }
    return this.matchesSearch(n.data);
  }

  private layoutNodeTouchesPrOverlay(n: LayoutNode): { touched: boolean; changed: boolean } {
    if (n.isFolder && n.folderDescendantPaths) {
      let changed = false;
      let touched = false;
      for (const p of n.folderDescendantPaths) {
        if (this.prChangedFiles.has(p)) {
          changed = true;
          touched = true;
          break;
        }
        if (this.prBlastFiles.has(p)) {
          touched = true;
        }
      }
      return { touched, changed };
    }
    const p = n.data.file.relativePath;
    const changed = this.prChangedFiles.has(p);
    return { touched: changed || this.prBlastFiles.has(p), changed };
  }

  public getFilterMatchCount(): number {
    if (!this.layout) {
      return 0;
    }
    let count = 0;
    for (const n of this.layout.nodes) {
      if (n.isFolder && n.folderDescendantPaths) {
        for (const p of n.folderDescendantPaths) {
          const raw = this.rawNodesByPath.get(p);
          if (raw && this.matchesActiveFilter(raw)) {
            count++;
          }
        }
      } else if (this.matchesActiveFilter(n.data)) {
        count++;
      }
    }
    return count;
  }

  public fitPaths(paths: string[]): void {
    if (!this.layout || paths.length === 0) {
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = 0;
    for (const p of paths) {
      const n = this.layout.nodeByPath.get(p);
      if (!n) {
        continue;
      }
      found++;
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    if (found === 0) {
      return;
    }
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const padTop = 76;
    const padBottom = 86;
    const padX = 56;
    const availW = Math.max(160, viewW - padX * 2);
    const availH = Math.max(160, viewH - padTop - padBottom);
    const targetZoom = Math.max(
      this.getMinZoom(),
      Math.min(1.05, Math.min(availW / contentW, availH / contentH))
    );
    const targetX = (viewW - contentW * targetZoom) / 2 - minX * targetZoom;
    const targetY = padTop + (availH - contentH * targetZoom) / 2 - minY * targetZoom;
    this.animateCameraTo(targetX, targetY, targetZoom, 280);
  }

  public zoomBy(factor: number): void {
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const cx = viewW / 2;
    const cy = viewH / 2;
    const worldBeforeX = (cx - this.world.position.x) / this.zoom;
    const worldBeforeY = (cy - this.world.position.y) / this.zoom;
    const nextZoom = Math.max(this.getMinZoom(), Math.min(this.maxZoom, this.zoom * factor));
    const targetX = cx - worldBeforeX * nextZoom;
    const targetY = cy - worldBeforeY * nextZoom;
    this.animateCameraTo(targetX, targetY, nextZoom, 140);
  }

  public resetZoom(): void {
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const cx = viewW / 2;
    const cy = viewH / 2;
    const worldBeforeX = (cx - this.world.position.x) / this.zoom;
    const worldBeforeY = (cy - this.world.position.y) / this.zoom;
    this.animateCameraTo(cx - worldBeforeX, cy - worldBeforeY, 1, 180);
  }

  public setTracedPaths(paths: string[], mode: 'forward' | 'blast' = 'forward'): void {
    const enteringTrace = this.tracedPaths.size === 0 && paths.length > 0;
    if (enteringTrace) {
      this.savedCameraBeforeTrace = {
        x: this.world.position.x,
        y: this.world.position.y,
        zoom: this.zoom,
      };
    }
    this.tracedPaths = new Set(paths);
    this.activeTraceEdgesLayout = null;
    this.traceMode = mode;
    this.focusedNeighborPath = null;
    this.hoverLineLayer.clear();
    this.hoveredPath = null;
    this.hoveredLine = null;
    this.reflowPreservingTextures();
    this.staticEdgesDirty = true;
    this.updateTickerState();
    this.redrawEdges();
    this.emitMinimap();
    this.requestRender();
  }

  public setScrollCardWithoutShift(enabled: boolean): void {
    if (this.scrollCardWithoutShift === enabled) {
      return;
    }
    this.scrollCardWithoutShift = enabled;
    if (this.maxCardLines !== null) {
      for (const nv of this.nodeViews) {
        if (!nv.node.isFolder && nv.detailTextures.length > 0) {
          this.rebakeSingleNode(nv.node.data.file.relativePath);
        }
      }
    }
  }

  public setMaxCardLines(limit: number | null): void {
    const normalized =
      limit !== null && Number.isFinite(limit) && limit > 0
        ? Math.max(10, Math.min(5000, Math.round(limit)))
        : null;
    if (this.maxCardLines === normalized) {
      return;
    }
    this.maxCardLines = normalized;
    if (normalized === null) {
      this.scrollOffsets.clear();
    }
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    if (this.rawNodes.length === 0) {
      return;
    }
    this.reflowPreservingTextures();
    for (const nv of this.nodeViews) {
      if (!nv.node.isFolder) {
        this.rebakeSingleNode(nv.node.data.file.relativePath);
      }
    }
    this.cullViewport();
  }

  public setShowLenses(enabled: boolean): void {
    if (this.showLenses === enabled) {
      return;
    }
    this.showLenses = enabled;
    for (const nv of this.nodeViews) {
      if (!nv.node.isFolder) {
        this.rebakeSingleNode(nv.node.data.file.relativePath);
      }
    }
  }

  public setMaxZoom(maxZoom: number): void {
    this.maxZoom = Math.max(1.2, Math.min(5, maxZoom));
    if (this.zoom > this.maxZoom) {
      this.zoom = this.maxZoom;
      this.world.scale.set(this.zoom);
      this.updateLodTier();
    }
  }

  public panBy(dx: number, dy: number): void {
    this.cancelCameraAnimation();
    this.savedCamera = null;
    this.world.position.set(this.world.position.x + dx, this.world.position.y + dy);
    this.scheduleCull();
    this.emitMinimap();
  }

  public selectNextNode(delta: number): string | null {
    if (!this.layout || this.layout.nodes.length === 0) {
      return null;
    }
    const list = this.layout.nodes.filter(
      (n) => !n.isFolder && this.matchesActiveFilter(n.data)
    );
    if (list.length === 0) {
      return null;
    }
    const currentIdx = this.selectedPath
      ? list.findIndex((n) => n.data.file.relativePath === this.selectedPath)
      : -1;
    const nextIdx =
      currentIdx < 0
        ? delta >= 0
          ? 0
          : list.length - 1
        : (currentIdx + delta + list.length) % list.length;
    const targetPath = list[nextIdx].data.file.relativePath;
    this.setSelectedPath(targetPath);
    this.focusNode(targetPath);
    return targetPath;
  }

  public setHeatmapMode(enabled: boolean): void {
    if (this.heatmapMode === enabled) {
      return;
    }
    this.heatmapMode = enabled;
    if (this.layoutMode === 'treemap') {
      for (const nv of this.nodeViews) {
        if (!nv.node.isFolder) {
          this.rebakeSingleNode(nv.node.data.file.relativePath);
        }
      }
    }
    this.applyHighlightState();
  }

  public getDiagnostics(relativePath: string): FileDiagnosticsPayload | undefined {
    return this.diagnosticsByFile.get(relativePath);
  }

  public setHotspotMode(enabled: boolean): void {
    if (this.hotspotMode === enabled) {
      return;
    }
    this.hotspotMode = enabled;
    this.applyHighlightState();
  }

  public setAgentHeatmapMode(enabled: boolean): void {
    if (this.agentHeatmapMode === enabled) {
      return;
    }
    this.agentHeatmapMode = enabled;
    this.applyHighlightState();
  }

  public recordAgentActivity(ev: {
    filePath: string;
    action: 'read' | 'edit' | 'retry';
    isRuleFile: boolean;
  }): void {
    const prev = this.agentActivityByFile.get(ev.filePath) ?? {
      reads: 0,
      edits: 0,
      retries: 0,
      isRuleFile: false,
    };
    if (ev.action === 'read') prev.reads++;
    else if (ev.action === 'edit') prev.edits++;
    else prev.retries++;
    if (ev.isRuleFile) prev.isRuleFile = true;
    this.agentActivityByFile.set(ev.filePath, prev);
    if (this.agentHeatmapMode) {
      this.applyHighlightState();
    }
  }

  public setPrOverlay(changedFiles: string[]): void {
    if (changedFiles.length === 0) {
      this.prOverlayActive = false;
      this.prChangedFiles.clear();
      this.prBlastFiles.clear();
      this.applyHighlightState();
      this.redrawEdges();
      return;
    }
    this.prOverlayActive = true;
    this.prChangedFiles = new Set(changedFiles);
    this.prBlastFiles = new Set();
    // 1-hop reverse blast radius
    for (const e of this.rawEdges) {
      if (e.kind === 'cochange') continue;
      if (this.prChangedFiles.has(e.target) && !this.prChangedFiles.has(e.source)) {
        this.prBlastFiles.add(e.source);
      }
    }
    this.applyHighlightState();
    this.redrawEdges();
  }

  public setLspLinks(
    sourcePath: string,
    sourceLine: number,
    links: { targetPath: string; targetLine: number; kind: 'definition' | 'reference' }[]
  ): void {
    this.lspOverlay = { sourcePath, sourceLine, links };
    this.redrawLspEdges();
  }

  public clearLspLinks(): void {
    if (!this.lspOverlay) {
      return;
    }
    this.lspOverlay = null;
    this.lspEdgeLayer.clear();
  }

  public hasLspLinks(): boolean {
    return this.lspOverlay !== null && this.lspOverlay.links.length > 0;
  }

  private redrawLspEdges(): void {
    this.lspEdgeLayer.clear();
    if (!this.layout || !this.lspOverlay) {
      return;
    }
    const src = this.layout.nodeByPath.get(this.lspOverlay.sourcePath);
    if (!src) {
      return;
    }
    const lineCap = this.maxCardLines ?? Number.MAX_SAFE_INTEGER;
    const srcView = this.nodeViewByPath.get(this.lspOverlay.sourcePath);
    const srcY = srcView && srcView.sourceLineToVisualRow.has(this.lspOverlay.sourceLine)
      ? Math.min(
          src.y + src.height - CARD_FOOTER_HEIGHT - 8,
          src.y + srcView.codeTop + CARD_PAD_Y + (srcView.sourceLineToVisualRow.get(this.lspOverlay.sourceLine)! + 0.5) * CARD_LINE_HEIGHT
        )
      : Math.min(
          src.y + src.height - CARD_FOOTER_HEIGHT - 8,
          src.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + (Math.min(this.lspOverlay.sourceLine, lineCap) - 0.5) * CARD_LINE_HEIGHT
        );

    for (const link of this.lspOverlay.links) {
      const dst = this.layout.nodeByPath.get(link.targetPath);
      if (!dst || link.targetPath === this.lspOverlay.sourcePath) {
        continue;
      }
      const dstView = this.nodeViewByPath.get(link.targetPath);
      const dstY = dstView && dstView.sourceLineToVisualRow.has(link.targetLine)
        ? Math.min(
            dst.y + dst.height - CARD_FOOTER_HEIGHT - 8,
            dst.y + dstView.codeTop + CARD_PAD_Y + (dstView.sourceLineToVisualRow.get(link.targetLine)! + 0.5) * CARD_LINE_HEIGHT
          )
        : Math.min(
            dst.y + dst.height - CARD_FOOTER_HEIGHT - 8,
            dst.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + (Math.min(link.targetLine, lineCap) - 0.5) * CARD_LINE_HEIGHT
          );
      const goingRight = dst.x + dst.width / 2 >= src.x + src.width / 2;
      const x1 = goingRight ? src.x + src.width : src.x;
      const x2 = goingRight ? dst.x : dst.x + dst.width;
      const curve = Math.max(60, Math.abs(x2 - x1) * 0.45);
      const cx1 = goingRight ? x1 + curve : x1 - curve;
      const cx2 = goingRight ? x2 - curve : x2 + curve;
      const palette = getCanvasPalette(this.theme);
      const color = link.kind === 'definition' ? palette.positiveNum : palette.incomingNum;

      // Dashed bezier wire rendered via sampled segments
      const steps = 18;
      for (let i = 0; i < steps; i += 2) {
        const p0 = evalCubicBezier(i / steps, x1, srcY, cx1, srcY, cx2, dstY, x2, dstY);
        const p1 = evalCubicBezier(Math.min(1, (i + 1.2) / steps), x1, srcY, cx1, srcY, cx2, dstY, x2, dstY);
        this.lspEdgeLayer.moveTo(p0.x, p0.y);
        this.lspEdgeLayer.lineTo(p1.x, p1.y);
      }
      this.lspEdgeLayer.stroke({ color, width: 2, alpha: 0.92 });
      this.lspEdgeLayer.circle(x2, dstY, 3.5);
      this.lspEdgeLayer.fill({ color, alpha: 0.95 });
    }
  }

  public clearTrace(): void {
    if (this.tracedPaths.size === 0) {
      return;
    }
    this.tracedPaths.clear();
    this.reflowPreservingTextures();
    this.staticEdgesDirty = true;
    this.updateTickerState();
    this.redrawEdges();
    if (this.savedCameraBeforeTrace) {
      const cam = this.savedCameraBeforeTrace;
      this.savedCameraBeforeTrace = null;
      this.animateCameraTo(cam.x, cam.y, cam.zoom, 180);
    }
    this.emitMinimap();
    this.requestRender();
  }

  private computeCurrentLayout(): CanvasLayout {
    if (this.tracedPaths.size > 0) {
      const nodes = this.rawNodes.filter((n) => this.tracedPaths.has(n.file.relativePath));
      const edges = this.rawEdges.filter(
        (e) => this.tracedPaths.has(e.source) && this.tracedPaths.has(e.target)
      );
      const traceMode: LayoutMode = this.layoutMode === 'groups' ? 'groups' : 'flow';
      return computeGraphLayout(nodes, edges, traceMode, new Set(), this.currentFoldState());
    }
    return computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
  }

  private reflowPreservingTextures(): void {
    if (this.rawNodes.length === 0) {
      return;
    }
    this.layout = this.computeCurrentLayout();
    this.renderSections();
    for (const nv of this.nodeViews) {
      const updated = this.layout.nodeByPath.get(nv.node.data.file.relativePath);
      if (updated) {
        nv.node = updated;
        nv.container.position.set(updated.x, updated.y);
        nv.container.hitArea = new Rectangle(0, 0, updated.width, updated.height);
        nv.macroSprite.width = updated.width;
        nv.macroSprite.height = updated.height;
        nv.container.visible = true;
      } else {
        nv.container.visible = false;
      }
    }
    this.rebuildSpatialGrid();
    this.staticEdgesDirty = true;
    this.staticShadowsDirty = true;
    this.applyHighlightState(true);
    this.cullViewport();
  }

  public toggleFoldNode(relativePath: string): boolean {
    if (this.foldedPaths.has(relativePath)) {
      this.foldedPaths.delete(relativePath);
    } else {
      this.foldedPaths.add(relativePath);
    }
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.reflowPreservingTextures();
    this.rebakeSingleNode(relativePath);
    return this.foldedPaths.has(relativePath);
  }

  public setGlobalFold(folded: boolean): void {
    this.globalFold = folded;
    if (!folded) {
      this.foldedPaths.clear();
    }
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.reflowPreservingTextures();
    for (const nv of this.nodeViews) {
      if (!nv.node.isFolder) {
        this.rebakeSingleNode(nv.node.data.file.relativePath);
      }
    }
  }

  public navigateToWorld(worldX: number, worldY: number): void {
    this.cancelCameraAnimation();
    this.savedCamera = null;
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    this.world.position.set(viewW / 2 - worldX * this.zoom, viewH / 2 - worldY * this.zoom);
    this.scheduleCull();
    this.emitMinimap();
  }

  private emitMinimap(): void {
    if (!this.callbacks.onMinimapUpdate) {
      return;
    }
    const errorPaths = new Set<string>();
    for (const [p, d] of this.diagnosticsByFile.entries()) {
      if (d.errorCount > 0) {
        errorPaths.add(p);
      }
    }
    const livePaths = new Set<string>(this.activePulses.keys());
    const searchMatchPaths = this.searchQuery ? new Set<string>(this.getSearchMatches()) : undefined;
    this.callbacks.onMinimapUpdate({
      layout: this.layout,
      zoom: this.zoom,
      worldX: this.world.position.x,
      worldY: this.world.position.y,
      viewW: this.host.clientWidth || 800,
      viewH: this.host.clientHeight || 600,
      errorPaths,
      livePaths,
      tracedPaths: this.tracedPaths,
      searchMatchPaths,
      selectedPath: this.selectedPath,
      theme: this.theme,
    });
  }

  private isNodeFolded(relativePath: string): boolean {
    return this.globalFold || this.foldedPaths.has(relativePath);
  }

  public toggleFocusNeighbors(relativePath: string): boolean {
    if (this.focusedNeighborPath === relativePath) {
      this.focusedNeighborPath = null;
    } else {
      this.focusedNeighborPath = relativePath;
      this.tracedPaths.clear();
    }
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
    return this.focusedNeighborPath === relativePath;
  }

  public setChangedLinesBatch(
    entries: { relativePath: string; changedLines: ChangedLine[]; diffRows?: DiffRow[] }[]
  ): void {
    let needsReflow = false;
    for (const entry of entries) {
      if (entry.changedLines.length > 0) {
        this.changedLinesByFile.set(entry.relativePath, entry.changedLines);
      } else {
        this.changedLinesByFile.delete(entry.relativePath);
      }
      if (entry.diffRows && entry.diffRows.length > 0) {
        this.diffRowsByFile.set(entry.relativePath, entry.diffRows);
      } else {
        this.diffRowsByFile.delete(entry.relativePath);
      }
      const nv = this.nodeViewByPath.get(entry.relativePath);
      if (nv && !nv.node.isFolder && !this.isNodeFolded(entry.relativePath)) {
        const nextH = this.measureNodeHeightWithDiff(nv.node.data, entry.relativePath);
        if (Math.abs(nextH - nv.node.height) > 1) {
          needsReflow = true;
        }
      }
    }
    if (needsReflow && this.layoutMode !== 'treemap') {
      this.reflowPreservingTextures();
    }
    for (const entry of entries) {
      this.rebakeSingleNode(entry.relativePath);
    }
    if (needsReflow) {
      this.redrawEdges();
      this.emitMinimap();
    }
  }

  private measureNodeHeightWithDiff(data: GraphNode, relativePath: string): number {
    const baseH = measureCardHeight(data, this.currentFoldState());
    const diffRows = this.diffRowsByFile.get(relativePath);
    if (!diffRows || diffRows.length === 0 || this.isNodeFolded(relativePath)) {
      return baseH;
    }
    const maxLines = this.maxCardLines;
    const wrapChars = Math.max(
      24,
      Math.min(CARD_WRAP_CHARS, Math.floor((468 - (GUTTER_X + 10) - 14) / 6.2))
    );
    let visualLines = 0;
    for (const dr of diffRows) {
      visualLines += wrapCodeLine(dr.text, wrapChars).length;
      if (maxLines !== null && visualLines >= maxLines) {
        visualLines = maxLines;
        break;
      }
    }
    const count = maxLines !== null ? Math.max(4, Math.min(maxLines, visualLines)) : Math.max(4, visualLines);
    return Math.round(
      CARD_HEADER_HEIGHT + CARD_PAD_Y * 2 + count * CARD_LINE_HEIGHT + CARD_FOOTER_HEIGHT
    );
  }

  public markLiveEdit(
    relativePath: string,
    addedLines: number,
    removedLines: number,
    content?: string,
    changedLines: ChangedLine[] = [],
    diffRows?: DiffRow[]
  ): void {
    this.activePulses.set(relativePath, {
      kind: 'edit',
      addedLines,
      removedLines,
      startedAt: performance.now(),
      pulseDurationMs: PULSE_DURATION_MS,
    });
    this.updateTickerState();

    const prevTimer = this.changedLineTimers.get(relativePath);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      this.changedLineTimers.delete(relativePath);
    }
    if (changedLines.length > 0) {
      this.changedLinesByFile.set(relativePath, changedLines);
    } else if (addedLines === 0 && removedLines === 0) {
      this.changedLinesByFile.delete(relativePath);
    }
    if (diffRows && diffRows.length > 0) {
      this.diffRowsByFile.set(relativePath, diffRows);
    } else if (addedLines === 0 && removedLines === 0) {
      this.diffRowsByFile.delete(relativePath);
    }

    if (content !== undefined) {
      const nv = this.nodeViewByPath.get(relativePath);
      if (nv) {
        const lines = content.split('\n');
        nv.node.data.file.lineCount = lines.length;
        nv.node.data.previewLines = lines.slice(0, 10_000).map((l) => {
          const expanded = l.replace(/\t/g, '  ');
          return expanded.length > 140 ? expanded.slice(0, 140) : expanded;
        });
        const newH = this.measureNodeHeightWithDiff(nv.node.data, relativePath);
        if (Math.abs(newH - nv.node.height) > 1 && this.layoutMode !== 'treemap') {
          this.reflowPreservingTextures();
          this.redrawEdges();
        }
        this.rebakeSingleNode(relativePath);
      } else {
        const collapsedFolder = this.findCollapsedFolderNodeForPath(relativePath);
        if (collapsedFolder) {
          const folderKey = collapsedFolder.data.file.relativePath;
          this.activePulses.set(folderKey, {
            kind: 'edit',
            addedLines,
            removedLines,
            startedAt: performance.now(),
            pulseDurationMs: PULSE_DURATION_MS,
          });
          this.rebakeSingleNode(folderKey);
        }
      }
    }
    this.emitMinimap();
  }

  public markRuntimeHit(relativePath: string, status: number, durationMs: number): void {
    this.activePulses.set(relativePath, {
      kind: 'runtime',
      addedLines: 0,
      removedLines: 0,
      status,
      durationMs,
      startedAt: performance.now(),
      pulseDurationMs: PULSE_DURATION_MS,
    });
    this.updateTickerState();
    this.emitMinimap();
  }

  public setSelectedPath(relativePath: string | null): void {
    if (this.selectedPath === relativePath) {
      return;
    }
    this.selectedPath = relativePath;
    if (relativePath) {
      const nv = this.nodeViewByPath.get(relativePath);
      if (nv) {
        // Bring selected node to the front of nodeLayer
        this.nodeLayer.addChild(nv.container);
      }
    }
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
    this.callbacks.onSelectFile?.(relativePath);
  }

  public getNodeData(relativePath: string): GraphNode | null {
    return this.layout?.nodeByPath.get(relativePath)?.data ?? null;
  }

  public getRoutesForFile(relativePath: string): HttpEndpoint[] {
    return this.routesByFile.get(relativePath) ?? [];
  }

  public getDiagnosticsForFile(relativePath: string): FileDiagnosticsPayload | null {
    return this.diagnosticsByFile.get(relativePath) ?? null;
  }

  public getConnectedFiles(relativePath: string): { incoming: GraphEdge[]; outgoing: GraphEdge[] } {
    if (!this.layout) {
      return { incoming: [], outgoing: [] };
    }
    return {
      incoming: this.layout.edges.filter((e) => e.target === relativePath),
      outgoing: this.layout.edges.filter((e) => e.source === relativePath),
    };
  }

  public isFileFolded(relativePath: string): boolean {
    return this.isNodeFolded(relativePath);
  }

  public isFileFocused(relativePath: string): boolean {
    return this.focusedNeighborPath === relativePath;
  }

  public setNotes(notes: Record<string, string>): void {
    const changed = new Set<string>();
    for (const [k, v] of this.notesByFile.entries()) {
      if (notes[k] !== v) {
        changed.add(k);
      }
    }
    for (const [k, v] of Object.entries(notes)) {
      if (this.notesByFile.get(k) !== v) {
        changed.add(k);
      }
    }
    this.notesByFile.clear();
    for (const [k, v] of Object.entries(notes)) {
      this.notesByFile.set(k, v);
    }
    for (const p of changed) {
      this.rebakeSingleNode(p);
    }
  }

  public setDiagnostics(entries: FileDiagnosticsPayload[]): void {
    const nextByPath = new Map<string, FileDiagnosticsPayload>();
    for (const entry of entries) {
      nextByPath.set(entry.relativePath, entry);
    }
    const affected = new Set<string>();
    const allPaths = new Set<string>([...this.diagnosticsByFile.keys(), ...nextByPath.keys()]);
    for (const p of allPaths) {
      const prev = this.diagnosticsByFile.get(p);
      const next = nextByPath.get(p);
      if (prev === next) {
        continue;
      }
      if (!prev || !next) {
        affected.add(p);
        continue;
      }
      if (
        prev.errorCount !== next.errorCount ||
        prev.warningCount !== next.warningCount ||
        prev.lines.length !== next.lines.length
      ) {
        affected.add(p);
        continue;
      }
      for (let i = 0; i < prev.lines.length; i++) {
        const a = prev.lines[i];
        const b = next.lines[i];
        if (a.line !== b.line || a.severity !== b.severity || a.message !== b.message) {
          affected.add(p);
          break;
        }
      }
    }
    this.diagnosticsByFile = nextByPath;
    if (affected.size === 0) {
      return;
    }
    const rebakeFolders = new Set<string>();
    for (const path of affected) {
      this.rebakeSingleNode(path);
      const cf = this.findCollapsedFolderNodeForPath(path);
      if (cf) {
        rebakeFolders.add(cf.data.file.relativePath);
      }
    }
    for (const folderKey of rebakeFolders) {
      this.rebakeSingleNode(folderKey);
    }
    this.applyHighlightState(true);
    this.emitMinimap();
    this.requestRender();
  }

  private getViewportWorldRect(): { minX: number; minY: number; maxX: number; maxY: number } {
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const margin = 200 / Math.max(0.02, this.zoom);
    return {
      minX: -this.world.position.x / this.zoom - margin,
      minY: -this.world.position.y / this.zoom - margin,
      maxX: (viewW - this.world.position.x) / this.zoom + margin,
      maxY: (viewH - this.world.position.y) / this.zoom + margin,
    };
  }

  private ensureMacroTexture(nv: NodeView): void {
    if (nv.macroReady) {
      return;
    }
    const { node } = nv;
    const isFolder = node.isFolder === true;
    const isTreemap = !isFolder && this.layoutMode === 'treemap';
    const dpr = isFolder
      ? Math.max(1, Math.min(3, this.desiredRasterScale(node.width, node.height)))
      : isTreemap
        ? Math.min(
            this.desiredRasterScale(node.width, node.height),
            4096 / Math.max(1, node.width),
            4096 / Math.max(1, node.height)
          )
        : 0.5;
    const built = isFolder
      ? this.renderCollapsedFolderTexture(node, dpr)
      : isTreemap
        ? this.renderTreemapTileTexture(node, dpr)
        : this.renderMacroTileTexture(node);
    nv.macroTexture = built.texture;
    nv.macroCanvas = built.canvas;
    nv.macroSprite.texture = built.texture;
    nv.macroSprite.width = node.width;
    nv.macroSprite.height = node.height;
    nv.macroReady = true;
    if (isTreemap) {
      nv.rasterScale = dpr;
    }
  }

  private ensureDetailTextures(nv: NodeView, dprOverride?: number): void {
    if (nv.node.isFolder || this.layoutMode === 'treemap') {
      return;
    }
    const target = dprOverride ?? this.desiredRasterScale(nv.node.width, nv.node.height);
    const vp = this.getViewportWorldRect();
    const visibleMinY = Math.max(0, vp.minY - nv.node.y);
    const visibleMaxY = Math.min(nv.node.height, vp.maxY - nv.node.y);
    const baked = this.renderCardTiles(nv.node, target, visibleMinY, visibleMaxY);
    this.destroyDetailTextures(nv);
    let bytes = 0;
    for (const tile of baked.tiles) {
      const sp = new Sprite(tile.texture);
      sp.position.set(0, tile.y);
      sp.width = nv.node.width;
      sp.height = tile.height;
      nv.detailContainer.addChild(sp);
      nv.detailSprites.push(sp);
      nv.detailTextures.push(tile.texture);
      nv.detailCanvases.push(tile.canvas);
      nv.detailTileKeys.add(`${Math.round(tile.y)}:${Math.round(tile.height)}`);
      bytes += tile.canvas.width * tile.canvas.height * 4;
    }
    nv.detailBytes = bytes;
    this.totalDetailVramBytes += bytes;
    this.activeDetailTextureCount += baked.tiles.length;
    nv.lastDetailUsedAt = ++this.bakeClock;
    nv.rasterScale = target;
    nv.detailDirty = false;
    nv.codeTop = baked.codeTop;
    nv.visualRowLines = baked.visualRowLines;
    nv.sourceLineToVisualRow = baked.sourceLineToVisualRow;
    this.evictDetailVramIfNeeded();
  }

  private rebakeSingleNode(relativePath: string, detailOnly = false): void {
    const nv = this.nodeViewByPath.get(relativePath);
    if (!nv) {
      return;
    }
    if (nv.node.isFolder) {
      const folderDpr = Math.max(1, Math.min(3, this.desiredRasterScale(nv.node.width, nv.node.height)));
      const folderBuilt = this.renderCollapsedFolderTexture(nv.node, folderDpr);
      this.destroyMacroTexture(nv);
      nv.macroTexture = folderBuilt.texture;
      nv.macroCanvas = folderBuilt.canvas;
      nv.macroSprite.texture = folderBuilt.texture;
      nv.macroSprite.width = nv.node.width;
      nv.macroSprite.height = nv.node.height;
      nv.macroSprite.visible = true;
      nv.macroReady = true;
      nv.detailContainer.visible = false;
      nv.detailDirty = false;
      this.requestRender();
      return;
    }
    const isTreemap = this.layoutMode === 'treemap';
    if (isTreemap) {
      const target = Math.min(
        this.desiredRasterScale(nv.node.width, nv.node.height),
        4096 / Math.max(1, nv.node.width),
        4096 / Math.max(1, nv.node.height)
      );
      const treemapBuilt = this.renderTreemapTileTexture(nv.node, target);
      this.destroyMacroTexture(nv);
      this.destroyDetailTextures(nv);
      nv.macroTexture = treemapBuilt.texture;
      nv.macroCanvas = treemapBuilt.canvas;
      nv.macroSprite.texture = treemapBuilt.texture;
      nv.macroSprite.width = nv.node.width;
      nv.macroSprite.height = nv.node.height;
      nv.macroSprite.visible = true;
      nv.macroReady = true;
      nv.detailContainer.visible = false;
      nv.rasterScale = target;
      nv.detailDirty = false;
      nv.showingMacro = false;
      nv.codeTop = nv.node.height;
      nv.visualRowLines = [];
      nv.sourceLineToVisualRow = new Map();
      this.requestRender();
      return;
    }

    if (!detailOnly) {
      this.destroyMacroTexture(nv);
      if (nv.container.visible) {
        this.ensureMacroTexture(nv);
      }
    }

    this.destroyDetailTextures(nv);
    const useMacro = this.currentTier === 'MACRO';
    nv.showingMacro = useMacro;
    if (!useMacro && nv.container.visible) {
      this.ensureDetailTextures(nv);
      nv.macroSprite.visible = false;
      nv.detailContainer.visible = true;
    } else {
      if (nv.container.visible) {
        this.ensureMacroTexture(nv);
      }
      nv.macroSprite.visible = true;
      nv.detailContainer.visible = false;
    }
    this.requestRender();
  }

  public getNodeScreenRect(relativePath: string): ScreenRect | null {
    const node = this.layout?.nodeByPath.get(relativePath);
    if (!node) {
      return null;
    }
    return {
      left: node.x * this.zoom + this.world.position.x,
      top: node.y * this.zoom + this.world.position.y,
      width: node.width * this.zoom,
      height: node.height * this.zoom,
    };
  }

  public expandToNode(relativePath: string): ScreenRect | null {
    if (!this.layout) {
      return null;
    }
    const node = this.layout.nodeByPath.get(relativePath);
    if (!node) {
      return null;
    }

    if (!this.savedCamera) {
      this.savedCamera = {
        x: this.world.position.x,
        y: this.world.position.y,
        zoom: this.zoom,
      };
    }

    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const padTop = 68;
    const padX = 28;
    const padBottom = 24;
    const availW = Math.max(200, viewW - padX * 2);
    const availH = Math.max(200, viewH - padTop - padBottom);

    const fitZoom = Math.min(availW / Math.max(1, node.width), availH / Math.max(1, node.height));
    const isTallCard = fitZoom < 0.7 && node.height > node.width * 1.4;
    const targetZoom = isTallCard
      ? Math.max(this.getMinZoom(), Math.min(this.maxZoom, 1.25, availW / (node.width * 1.15)))
      : Math.max(this.getMinZoom(), Math.min(this.maxZoom, 2.2, fitZoom));
    const targetX = viewW / 2 - (node.x + node.width / 2) * targetZoom;
    const targetY = isTallCard
      ? padTop + 12 - node.y * targetZoom
      : padTop + (availH - node.height * targetZoom) / 2 - node.y * targetZoom;

    this.animateCameraTo(targetX, targetY, targetZoom, 220);
    return {
      left: node.x * targetZoom + targetX,
      top: node.y * targetZoom + targetY,
      width: node.width * targetZoom,
      height: node.height * targetZoom,
    };
  }

  public restoreCamera(): void {
    if (!this.savedCamera) {
      return;
    }
    const { x, y, zoom } = this.savedCamera;
    this.savedCamera = null;
    this.animateCameraTo(x, y, zoom, 240);
  }

  private animateCameraTo(
    targetX: number,
    targetY: number,
    targetZoom: number,
    durationMs: number
  ): void {
    if (this.cameraAnimId !== null) {
      cancelAnimationFrame(this.cameraAnimId);
      this.cameraAnimId = null;
    }

    const reducedMotion = this.prefersReducedMotion;
    if (reducedMotion || durationMs <= 0) {
      this.zoom = targetZoom;
      this.world.scale.set(this.zoom);
      this.world.position.set(targetX, targetY);
      this.updateLodTier();
      return;
    }

    const startX = this.world.position.x;
    const startY = this.world.position.y;
    const startZoom = this.zoom;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const rawT = Math.min(1, elapsed / durationMs);
      const t = 1 - Math.pow(1 - rawT, 3);

      this.zoom = startZoom + (targetZoom - startZoom) * t;
      this.world.scale.set(this.zoom);
      this.world.position.set(
        startX + (targetX - startX) * t,
        startY + (targetY - startY) * t
      );
      this.updateLodTier();

      if (rawT < 1) {
        this.cameraAnimId = requestAnimationFrame(step);
      } else {
        this.cameraAnimId = null;
      }
    };

    this.cameraAnimId = requestAnimationFrame(step);
  }

  public focusNode(relativePath: string): void {
    if (!this.layout) {
      return;
    }
    let node = this.layout.nodeByPath.get(relativePath);
    if (!node && this.collapsedFolders.size > 0) {
      // Auto-expand any collapsed folder/group containing this file while keeping the current layout mode
      let expanded = false;
      for (const folder of Array.from(this.collapsedFolders)) {
        if (relativePath === folder || relativePath.startsWith(`${folder}/`)) {
          this.collapsedFolders.delete(folder);
          expanded = true;
        }
      }
      if (expanded && this.rawNodes.length > 0) {
        this.layout = computeGraphLayout(
          this.rawNodes,
          this.rawEdges,
          this.layoutMode,
          this.collapsedFolders,
          this.currentFoldState()
        );
        this.renderScene();
        node = this.layout.nodeByPath.get(relativePath);
      }
    }
    if (!node) {
      return;
    }
    if (!this.savedCamera) {
      this.savedCamera = {
        x: this.world.position.x,
        y: this.world.position.y,
        zoom: this.zoom,
      };
    }
    const nv = this.nodeViewByPath.get(relativePath);
    if (nv) {
      // Ensure the focused node is drawn in front of overlapping neighbors
      this.nodeLayer.addChild(nv.container);
    }
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const padTop = 76;
    const padBottom = 64;
    const padLeft = 48;
    let padRight = 48;
    const inspector = document.querySelector<HTMLElement>('.inspector');
    if (inspector && !inspector.classList.contains('hidden')) {
      const inspRect = inspector.getBoundingClientRect();
      if (inspRect.width > 0 && inspRect.width < viewW * 0.75) {
        padRight = inspRect.width + 12 + 32;
      }
    }
    const availW = Math.max(200, viewW - padLeft - padRight);
    const availH = Math.max(200, viewH - padTop - padBottom);
    const fitZoom = Math.min(availW / Math.max(1, node.width), availH / Math.max(1, node.height));
    const isTallCard = fitZoom < 0.7 && node.height > node.width * 1.4;
    const targetZoom = isTallCard
      ? Math.max(this.getMinZoom(), Math.min(this.maxZoom, 1.15, availW / (node.width * 1.15)))
      : Math.max(this.getMinZoom(), Math.min(this.maxZoom, 1.65, fitZoom));
    const targetX = padLeft + (availW - node.width * targetZoom) / 2 - node.x * targetZoom;
    const targetY = isTallCard
      ? padTop + 12 - node.y * targetZoom
      : padTop + (availH - node.height * targetZoom) / 2 - node.y * targetZoom;
    this.animateCameraTo(targetX, targetY, targetZoom, 260);
  }

  public focusFirstMatch(): void {
    if (!this.layout || !this.searchQuery) {
      return;
    }
    const match = this.layout.nodes.find((n) => this.matchesSearch(n.data));
    if (match) {
      this.focusNode(match.data.file.relativePath);
    }
  }

  public fitToView(): void {
    if (!this.layout || !this.mounted) {
      return;
    }
    this.cancelCameraAnimation();
    this.savedCamera = null;
    const { minX, minY, maxX, maxY } = this.layout.bounds;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const padTop = 72;
    const padBottom = 56;
    const pad = 42;

    const availW = Math.max(100, viewW - pad * 2);
    const availH = Math.max(100, viewH - padTop - padBottom);
    const rawFitZoom = Math.min(availW / contentW, availH / contentH);
    const targetZoom = Math.max(this.getMinZoom(), Math.min(1.0, rawFitZoom));

    this.zoom = targetZoom;
    this.world.scale.set(this.zoom);
    this.world.position.set(
      (viewW - contentW * this.zoom) / 2 - minX * this.zoom,
      padTop + (availH - contentH * this.zoom) / 2 - minY * this.zoom
    );
    this.updateLodTier();
  }

  private computeTier(zoom: number): ZoomTier {
    if (zoom < MACRO_THRESHOLD) {
      return 'MACRO';
    }
    if (zoom < MICRO_THRESHOLD) {
      return 'MESO';
    }
    return 'MICRO';
  }

  private updateLodTier(): void {
    const prevTier = this.currentTier;
    this.currentTier = this.computeTier(this.zoom);
    if (prevTier !== this.currentTier && (prevTier === 'MACRO' || this.currentTier === 'MACRO')) {
      const useMacro = this.currentTier === 'MACRO';
      for (const nv of this.nodeViews) {
        if (nv.node.isFolder || this.layoutMode === 'treemap') {
          continue;
        }
        if (nv.showingMacro !== useMacro) {
          nv.showingMacro = useMacro;
          if (useMacro) {
            if (nv.container.visible) {
              this.ensureMacroTexture(nv);
            }
            nv.macroSprite.visible = true;
            nv.detailContainer.visible = false;
          } else if (nv.container.visible) {
            if (!nv.detailDirty && nv.detailTextures.length > 0) {
              nv.macroSprite.visible = false;
              nv.detailContainer.visible = true;
            } else {
              // Keep macro visible until time-sliced baker finishes the card
              if (!nv.macroReady) {
                this.ensureMacroTexture(nv);
              }
              nv.macroSprite.visible = true;
              nv.detailContainer.visible = false;
            }
          }
        }
      }
    }
    this.updateDotGrid();
    this.callbacks.onZoomChange(this.zoom, this.currentTier);
    if (this.hoveredPath) {
      const rect = this.getNodeScreenRect(this.hoveredPath);
      if (rect) {
        this.callbacks.onHoverFile?.(this.hoveredPath, rect);
      }
    }
    this.scheduleCull();
    this.scheduleCrispRerender();
  }

  private scheduleCrispRerender(): void {
    if (this.crispTimer !== null) {
      window.clearTimeout(this.crispTimer);
    }
    this.crispTimer = window.setTimeout(() => {
      this.crispTimer = null;
      this.refreshVisibleTextures();
    }, 60);
  }

  private desiredRasterScale(width: number, _height: number): number {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const raw = dpr * Math.max(1, this.zoom);
    // Bucket into crisp steps (2x, 3x, 4x); vertical tiling keeps each strip <= MAX_TILE_PIXELS
    const bucketed = raw <= 2.2 ? 2 : raw <= 3.2 ? 3 : 4;
    const maxScaleForWidth = 4096 / Math.max(1, width);
    return Math.min(Math.max(1.5, bucketed), maxScaleForWidth);
  }

  private refreshVisibleTextures(): void {
    if (!this.layout || !this.mounted || !this.hostVisible || this.contextLost) {
      return;
    }
    const useMacro = this.currentTier === 'MACRO';
    if (useMacro || this.layoutMode === 'treemap') {
      return;
    }
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const cx = (viewW / 2 - this.world.position.x) / this.zoom;
    const cy = (viewH / 2 - this.world.position.y) / this.zoom;
    const vp = this.getViewportWorldRect();

    const needsBake: Array<{ nv: NodeView; dist: number; target: number }> = [];
    for (const nv of this.visibleNodeViews) {
      if (nv.showingMacro || nv.node.isFolder) {
        continue;
      }
      const target = this.desiredRasterScale(nv.node.width, nv.node.height);
      const isTall = nv.node.height > 1400;
      const missingVisibleTile = isTall && nv.detailTextures.length > 0 && !this.hasCoverageForViewport(nv, vp.minY, vp.maxY);
      const overScaled =
        this.totalDetailVramBytes > MAX_DETAIL_VRAM_BYTES * 0.8 &&
        nv.rasterScale >= target + 1.25;
      if (nv.detailDirty || target > nv.rasterScale + 0.25 || missingVisibleTile || overScaled) {
        const dist = Math.hypot(nv.node.x + nv.node.width / 2 - cx, nv.node.y + nv.node.height / 2 - cy);
        needsBake.push({ nv, dist, target });
      }
    }

    if (needsBake.length === 0) {
      return;
    }
    // Bake cards closest to viewport center first so what you're looking at turns crisp immediately
    needsBake.sort((a, b) => a.dist - b.dist);
    const MAX_BAKES_PER_FRAME = 3;
    const batch = needsBake.slice(0, MAX_BAKES_PER_FRAME);
    for (const { nv, target } of batch) {
      this.ensureDetailTextures(nv, target);
      nv.macroSprite.visible = false;
      nv.detailContainer.visible = true;
    }
    this.requestRender();

    if (needsBake.length > MAX_BAKES_PER_FRAME && this.bakeRafId === null) {
      this.bakeRafId = requestAnimationFrame(() => {
        this.bakeRafId = null;
        this.refreshVisibleTextures();
      });
    }
  }

  private hasCoverageForViewport(nv: NodeView, vpMinY: number, vpMaxY: number): boolean {
    const localMin = Math.max(0, vpMinY - nv.node.y);
    const localMax = Math.min(nv.node.height, vpMaxY - nv.node.y);
    if (localMax <= localMin) {
      return true;
    }
    for (const sp of nv.detailSprites) {
      if (sp.position.y <= localMin + 2 && sp.position.y + sp.height >= localMax - 2) {
        return true;
      }
    }
    // Check contiguous coverage across sprites
    let covered = localMin;
    const sorted = [...nv.detailSprites].sort((a, b) => a.position.y - b.position.y);
    for (const sp of sorted) {
      if (sp.position.y > covered + 4) {
        return false;
      }
      if (sp.position.y + sp.height > covered) {
        covered = sp.position.y + sp.height;
      }
      if (covered >= localMax - 4) {
        return true;
      }
    }
    return false;
  }

  private rebuildStaticShadows(): void {
    this.staticShadowsDirty = false;
    this.shadowLayer.clear();
    if (!this.layout) {
      return;
    }
    const shadowAlpha = getCanvasPalette(this.theme).shadowAlpha;
    const hasTraceIsolate = this.tracedPaths.size > 0;
    for (const nv of this.nodeViews) {
      const n = nv.node;
      if (hasTraceIsolate && !this.tracedPaths.has(n.data.file.relativePath)) {
        continue;
      }
      this.shadowLayer.roundRect(n.x + 2, n.y + 8, n.width, n.height, CARD_RADIUS + 2);
      this.shadowLayer.fill({ color: 0x000000, alpha: shadowAlpha * nv.container.alpha });
    }
  }

  private scheduleCull(): void {
    if (this.cullScheduled || !this.hostVisible) {
      return;
    }
    this.cullScheduled = true;
    requestAnimationFrame(() => {
      this.cullScheduled = false;
      this.cullViewport();
    });
  }

  private cullViewport(): void {
    if (!this.layout || !this.mounted || !this.hostVisible) {
      return;
    }
    const vp = this.getViewportWorldRect();
    const { minX, minY, maxX, maxY } = vp;

    this.updateDotGrid();

    const useMacro = this.currentTier === 'MACRO';
    const isTreemap = this.layoutMode === 'treemap';

    // Explicit viewport culling + Figma-style zoom-invariant container labels with screen-space collision culling
    const labelScale = Math.max(0.35, Math.min(200, 1 / Math.max(0.005, this.zoom)));
    const labelLiftAbove = this.zoom < 0.65;
    const labelCullPad = 28 * labelScale;
    const labelCandidates: Array<{
      sv: SectionView;
      lx: number;
      ly: number;
      area: number;
      screenW: number;
    }> = [];
    for (const sv of this.sectionViews) {
      const visible =
        sv.x + sv.width >= minX &&
        sv.x <= maxX &&
        sv.y + sv.height >= minY &&
        sv.y - labelCullPad <= maxY;
      sv.container.visible = visible;
      sv.label.visible = false;
      if (sv.collapseBtn) {
        sv.collapseBtn.visible = false;
      }
      if (!visible) {
        continue;
      }

      const screenW = sv.width * this.zoom;
      if (sv.style === 'zone' && screenW < (sv.depth === 0 ? 18 : 36)) {
        continue;
      }

      const lx =
        sv.style === 'zone'
          ? labelLiftAbove
            ? sv.x
            : sv.x + 18
          : sv.x + 28;
      const ly = labelLiftAbove ? sv.y - 18 * labelScale : sv.y + 11;
      labelCandidates.push({ sv, lx, ly, area: sv.width * sv.height, screenW });
    }

    // Prioritize column headers, then shallower depth, then larger sections
    labelCandidates.sort((a, b) => {
      if (a.sv.style !== b.sv.style) {
        return a.sv.style === 'column' ? -1 : 1;
      }
      if (a.sv.depth !== b.sv.depth) {
        return a.sv.depth - b.sv.depth;
      }
      return b.area - a.area;
    });

    const placedLabelRects: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const wx = this.world.position.x;
    const wy = this.world.position.y;
    for (const { sv, lx, ly } of labelCandidates) {
      sv.label.scale.set(labelScale);
      sv.label.position.set(lx, ly);

      const sx1 = lx * this.zoom + wx - 6;
      const sy1 = ly * this.zoom + wy - 2;
      const sx2 = sx1 + sv.label.width * this.zoom + 12;
      const sy2 = sy1 + sv.label.height * this.zoom + 4;

      let collides = false;
      for (const r of placedLabelRects) {
        if (sx1 < r.x2 && sx2 > r.x1 && sy1 < r.y2 && sy2 > r.y1) {
          collides = true;
          break;
        }
      }
      if (collides) {
        continue;
      }

      sv.label.visible = true;
      if (sv.collapseBtn) {
        sv.collapseBtn.visible = true;
        sv.collapseBtn.scale.set(labelScale);
        const btnX = labelLiftAbove
          ? lx + sv.label.width + 6 * labelScale
          : sv.x + sv.width - 34;
        const btnY = labelLiftAbove ? ly - 2 * labelScale : sv.y + 10;
        sv.collapseBtn.position.set(btnX, btnY);
      }
      placedLabelRects.push({
        x1: sx1,
        y1: sy1,
        x2: sv.collapseBtn && labelLiftAbove ? sx2 + 28 : sx2,
        y2: sy2,
      });
    }

    // Hide previously visible views, then reveal only views intersecting the spatial grid cells
    for (const prev of this.visibleNodeViews) {
      prev.container.visible = false;
    }
    const nextVisible: NodeView[] = [];
    const seen = new Set<NodeView>();
    const hasTraceIsolate = this.tracedPaths.size > 0;
    const gx0 = Math.floor(minX / SPATIAL_CELL_SIZE);
    const gy0 = Math.floor(minY / SPATIAL_CELL_SIZE);
    const gx1 = Math.floor(maxX / SPATIAL_CELL_SIZE);
    const gy1 = Math.floor(maxY / SPATIAL_CELL_SIZE);

    let needsAsyncBake = false;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const bucket = this.spatialGrid.get((gx + 32768) * 65536 + (gy + 32768));
        if (!bucket) {
          continue;
        }
        for (const nv of bucket) {
          if (seen.has(nv)) {
            continue;
          }
          seen.add(nv);
          const n = nv.node;
          if (hasTraceIsolate && !this.tracedPaths.has(n.data.file.relativePath)) {
            continue;
          }
          if (n.x + n.width < minX || n.x > maxX || n.y + n.height < minY || n.y > maxY) {
            continue;
          }
          nv.container.visible = true;
          nextVisible.push(nv);

          // Lazily build macro texture only when node enters viewport
          if (!nv.macroReady) {
            this.ensureMacroTexture(nv);
          }

          if (!n.isFolder && !isTreemap) {
            nv.showingMacro = useMacro;
            if (useMacro) {
              nv.macroSprite.visible = true;
              nv.detailContainer.visible = false;
            } else if (!nv.detailDirty && nv.detailTextures.length > 0) {
              nv.lastDetailUsedAt = ++this.bakeClock;
              nv.macroSprite.visible = false;
              nv.detailContainer.visible = true;
              for (const sp of nv.detailSprites) {
                const ty = n.y + sp.position.y;
                sp.visible = ty + sp.height >= minY && ty <= maxY;
              }
              if (n.height > 1400 && !this.hasCoverageForViewport(nv, minY, maxY)) {
                needsAsyncBake = true;
              }
            } else {
              // Keep macro tile visible while time-sliced baker builds detail tiles
              nv.macroSprite.visible = true;
              nv.detailContainer.visible = false;
              needsAsyncBake = true;
            }
          }
        }
      }
    }
    this.visibleNodeViews = nextVisible;

    if (this.staticShadowsDirty) {
      this.rebuildStaticShadows();
    }
    if (this.staticEdgesDirty) {
      this.rebuildStaticEdges();
    }
    if (needsAsyncBake && this.bakeRafId === null) {
      this.bakeRafId = requestAnimationFrame(() => {
        this.bakeRafId = null;
        this.refreshVisibleTextures();
      });
    }

    this.evictDetailVramIfNeeded();
    this.emitMinimap();
    this.requestRender();
  }

  private matchesSearch(node: GraphNode): boolean {
    if (!this.searchQuery) {
      return true;
    }
    const q = this.searchQuery;
    if (node.file.relativePath.toLowerCase().includes(q)) {
      return true;
    }
    return node.symbols.some((s) => s.name.toLowerCase().includes(q));
  }

  private isConnectedTo(anchor: string, path: string): boolean {
    if (path === anchor) {
      return true;
    }
    return this.neighborsByPath.get(anchor)?.has(path) ?? false;
  }

  private renderScene(): void {
    for (const nv of this.nodeViews) {
      this.destroyNodeViewTextures(nv);
    }
    this.diffBadges.clear();
    this.nodeLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.shadowLayer.clear();
    this.edgeLayer.clear();
    this.activeEdgeLayer.clear();
    this.nodeViews = [];
    this.nodeViewByPath.clear();
    this.visibleNodeViews = [];
    this.lastHighlightedPaths.clear();
    this.staticEdgesDirty = true;
    this.staticShadowsDirty = true;

    if (!this.layout) {
      this.spatialGrid.clear();
      this.requestRender();
      return;
    }

    for (const node of this.layout.nodes) {
      const view = this.createCodeCardView(node);
      this.nodeViews.push(view);
      this.nodeViewByPath.set(node.data.file.relativePath, view);
      this.nodeLayer.addChild(view.container);
    }

    this.rebuildSpatialGrid();
    this.renderSections();
    this.applyHighlightState(true);
    this.cullViewport();
  }

  private createCodeCardView(node: LayoutNode): NodeView {
    const { data, width, height } = node;
    const isFolder = node.isFolder === true;
    const isTreemap = !isFolder && this.layoutMode === 'treemap';
    const showingMacro = !isFolder && !isTreemap && this.currentTier === 'MACRO';
    const macroSprite = new Sprite(PLACEHOLDER_MACRO_TEXTURE);
    macroSprite.width = width;
    macroSprite.height = height;

    const detailContainer = new Container();
    detailContainer.visible = false;

    const border = new Graphics();
    const container = new Container();
    container.position.set(node.x, node.y);
    container.visible = false;
    container.eventMode = 'static';
    container.interactiveChildren = false;
    container.hitArea = new Rectangle(0, 0, width, height);
    container.cursor = 'pointer';
    container.addChild(macroSprite, detailContainer, border);

    const view: NodeView = {
      node,
      container,
      macroSprite,
      detailContainer,
      detailSprites: [],
      detailTextures: [],
      detailCanvases: [],
      detailTileKeys: new Set(),
      detailBytes: 0,
      lastDetailUsedAt: 0,
      border,
      macroTexture: PLACEHOLDER_MACRO_TEXTURE,
      macroCanvas: null,
      macroReady: false,
      rasterScale: 1,
      detailDirty: !isFolder && !isTreemap,
      showingMacro,
      codeTop: isTreemap ? height : CARD_HEADER_HEIGHT,
      visualRowLines: [],
      sourceLineToVisualRow: new Map(),
      cachedTotalVisualRows: null,
      cachedTotalVisualWrapChars: 0,
      cachedTotalVisualDiffRef: undefined,
    };
    this.drawBorder(view, false, false, false);

    let folderExpandHover: Graphics | null = null;
    if (node.isFolder) {
      folderExpandHover = new Graphics();
      const pal = getCanvasPalette(this.theme);
      folderExpandHover.roundRect(width - 36, 11, 22, 22, RADIUS_SM);
      folderExpandHover.fill({ color: pal.accentNum, alpha: 0.16 });
      folderExpandHover.stroke({ color: pal.accentNum, width: 1.5, pixelLine: true });
      folderExpandHover.visible = false;
      container.addChild(folderExpandHover);
    }

    container.on('pointerover', (e) => {
      if (this.isDragging || !this.isCanvasTarget(e.nativeEvent)) {
        return;
      }
      this.hoveredPath = data.file.relativePath;
      if (!node.isFolder) {
        const rect = this.getNodeScreenRect(data.file.relativePath);
        if (rect) {
          this.callbacks.onHoverFile?.(data.file.relativePath, rect);
        }
      }
      this.applyHighlightState();
      this.redrawEdges();
    });
    container.on('pointermove', (e) => {
      if (!this.isCanvasTarget(e.nativeEvent)) {
        if (folderExpandHover) folderExpandHover.visible = false;
        this.clearHover();
        return;
      }
      const local = e.getLocalPosition(container);
      if (node.isFolder) {
        const onExpandBtn = local.x >= view.node.width - 42 && local.y <= 44;
        container.cursor = onExpandBtn ? 'pointer' : local.y <= 44 ? 'grab' : 'pointer';
        if (folderExpandHover && folderExpandHover.visible !== onExpandBtn) {
          folderExpandHover.visible = onExpandBtn;
          this.requestRender();
        }
      } else {
        container.cursor = local.y <= CARD_HEADER_HEIGHT ? 'grab' : 'pointer';
      }
      if (this.isDragging || this.hoveredPath !== data.file.relativePath) {
        return;
      }
      let nextLine: number | null = null;
      if (
        !node.isFolder &&
        !view.showingMacro &&
        this.layoutMode !== 'treemap' &&
        local.y > view.codeTop + CARD_PAD_Y &&
        local.y < view.node.height - CARD_FOOTER_HEIGHT
      ) {
        const idx = Math.floor((local.y - view.codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT);
        if (idx >= 0 && idx < view.visualRowLines.length) {
          nextLine = view.visualRowLines[idx];
        }
      }
      if (nextLine !== this.hoveredLine) {
        const prevLine = this.hoveredLine;
        this.hoveredLine = nextLine;
        this.drawHoverLine(view, nextLine);
        const fileEdges = this.edgesByPath.get(data.file.relativePath);
        const diag = this.diagnosticsByFile.get(data.file.relativePath);
        const hasLineHit =
          (fileEdges?.some((ed) => ed.source === data.file.relativePath && (ed.line === nextLine || ed.line === prevLine)) ?? false) ||
          (diag?.lines.some((dl) => dl.line === nextLine || dl.line === prevLine) ?? false);
        if (hasLineHit) {
          this.redrawEdges();
        } else {
          this.requestRender();
        }
      }
    });
    container.on('pointerout', () => {
      if (this.hoveredPath === data.file.relativePath) {
        this.clearHover();
      }
    });
    container.on('pointerdown', (e) => {
      if (e.button !== 0 || this.spacePanActive) {
        return;
      }
      const local = e.getLocalPosition(container);
      const onFolderExpandBtn =
        node.isFolder && local.x >= view.node.width - 42 && local.y <= 44;
      if (local.y <= CARD_HEADER_HEIGHT && !onFolderExpandBtn) {
        e.stopPropagation();
        this.hoverLineLayer.clear();
        this.hoveredLine = null;
        const nativeEv = e.nativeEvent as PointerEvent | undefined;
        this.draggingNode = {
          view,
          startClientX: nativeEv?.clientX ?? e.global.x,
          startClientY: nativeEv?.clientY ?? e.global.y,
          origX: view.node.x,
          origY: view.node.y,
          moved: false,
        };
      }
    });

    container.on('pointertap', (e) => {
      if (e.button !== 0 || this.isDragging || this.draggingNode?.moved) {
        return;
      }
      e.stopPropagation();
      const rect = this.getNodeScreenRect(data.file.relativePath);
      if (!rect) {
        return;
      }
      const local = e.getLocalPosition(container);

      // Single-click the '+' badge on collapsed folder cards to expand immediately
      if (node.isFolder && node.folderPath && local.x >= view.node.width - 42 && local.y <= 44) {
        this.toggleFolderCollapse(node.folderPath);
        return;
      }

      let line: number | undefined;
      if (
        !node.isFolder &&
        !view.showingMacro &&
        this.layoutMode !== 'treemap' &&
        local.y > view.codeTop + CARD_PAD_Y &&
        local.y < view.node.height - CARD_FOOTER_HEIGHT
      ) {
        const idx = Math.floor((local.y - view.codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT);
        if (idx >= 0 && idx < view.visualRowLines.length) {
          line = view.visualRowLines[idx];
        }
      }
      const nativeEv = e.nativeEvent as PointerEvent | undefined;
      const tapX = nativeEv?.clientX ?? e.global.x;
      const tapY = nativeEv?.clientY ?? e.global.y;
      const now = performance.now();
      const dist = Math.hypot(tapX - this.lastTapX, tapY - this.lastTapY);
      const isDoubleTap =
        this.lastTapPath === data.file.relativePath &&
        now - this.lastTapAt < 340 &&
        dist < 16;
      if (isDoubleTap) {
        this.lastTapAt = 0;
        this.lastTapPath = null;
      } else {
        this.lastTapAt = now;
        this.lastTapPath = data.file.relativePath;
        this.lastTapX = tapX;
        this.lastTapY = tapY;
      }

      if (isDoubleTap) {
        if (node.isFolder && node.folderPath) {
          this.toggleFolderCollapse(node.folderPath);
        } else {
          this.callbacks.onOpenFile(data.file.relativePath, rect, line);
        }
      } else {
        this.setSelectedPath(data.file.relativePath);
        if (!node.isFolder) {
          this.focusNode(data.file.relativePath);
        }
      }
    });

    container.on('rightclick', (e) => {
      e.stopPropagation();
      const nativeEv = e.nativeEvent as MouseEvent | undefined;
      if (node.isFolder && node.folderPath) {
        this.callbacks.onFolderContextMenu?.(
          node.folderPath,
          nativeEv?.clientX ?? e.global.x,
          nativeEv?.clientY ?? e.global.y
        );
        return;
      }
      this.setSelectedPath(data.file.relativePath);
      this.callbacks.onContextMenu?.(
        data.file.relativePath,
        nativeEv?.clientX ?? e.global.x,
        nativeEv?.clientY ?? e.global.y
      );
    });

    return view;
  }

  private renderCollapsedFolderTexture(node: LayoutNode, dpr: number): { texture: Texture; canvas: HTMLCanvasElement } {
    const { width, height } = node;
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * dpr);
    offscreen.height = Math.round(height * dpr);
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(dpr, dpr);

    const pal = getCanvasPalette(this.theme);
    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    ctx.fillStyle = pal.cardChrome;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = pal.cardRaised;
    ctx.fillRect(0, 0, width, 44);
    ctx.strokeStyle = pal.hairline;
    ctx.beginPath();
    ctx.moveTo(0, 44.5);
    ctx.lineTo(width, 44.5);
    ctx.stroke();

    // Clean flat folder glyph
    ctx.fillStyle = pal.textSecondary;
    ctx.beginPath();
    ctx.moveTo(16, 15);
    ctx.lineTo(24, 15);
    ctx.lineTo(27, 19);
    ctx.lineTo(36, 19);
    ctx.lineTo(36, 30);
    ctx.lineTo(16, 30);
    ctx.closePath();
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.textPrimary;
    ctx.font = '600 14px ui-sans-serif, system-ui, -apple-system, sans-serif';
    // Truncate long compressed folder names so they never collide with the `+` button
    const maxTitleW = width - 46 - 48;
    let title = node.data.file.name;
    if (ctx.measureText(title).width > maxTitleW) {
      while (title.length > 1 && ctx.measureText(`${title}…`).width > maxTitleW) {
        title = title.slice(0, -1);
      }
      title = `${title}…`;
    }
    ctx.fillText(title, 46, 23);

    // Expand `+` badge on right (single-click target)
    const bx = width - 36;
    ctx.fillStyle = pal.cardBody;
    roundRectPath(ctx, bx, 11, 22, 22, RADIUS_SM);
    ctx.fill();
    ctx.strokeStyle = pal.hairlineStrong;
    ctx.stroke();
    ctx.strokeStyle = pal.textPrimary;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx + 6, 22);
    ctx.lineTo(bx + 16, 22);
    ctx.moveTo(bx + 11, 17);
    ctx.lineTo(bx + 11, 27);
    ctx.stroke();

    const files = node.folderFileCount ?? 0;
    const lines = node.folderTotalLines ?? 0;
    const mod = node.folderModifiedCount ?? 0;
    const cyc = node.folderCycleCount ?? 0;
    const descendants = node.folderDescendantPaths ?? [];
    let errCount = 0;
    for (const dp of descendants) {
      errCount += this.diagnosticsByFile.get(dp)?.errorCount ?? 0;
    }

    const parts = [`${files} ${files === 1 ? 'file' : 'files'}`, `${lines.toLocaleString()} lines`];
    ctx.fillStyle = pal.textSecondary;
    ctx.font = `400 12px ${CODE_FONT}`;
    ctx.fillText(parts.join('  ·  '), 16, 66);

    // Compact status pills row (modified, errors, cycles)
    let pillX = 16;
    const pillY = 82;
    const drawMiniPill = (text: string, fg: string, bg: string, border: string) => {
      ctx.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
      const pw = Math.ceil(ctx.measureText(text).width) + 12;
      if (pillX + pw > width - 16) return;
      ctx.fillStyle = bg;
      roundRectPath(ctx, pillX, pillY, pw, 18, 4);
      ctx.fill();
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.fillText(text, pillX + pw / 2, pillY + 9.5);
      ctx.textAlign = 'left';
      pillX += pw + 6;
    };
    if (errCount > 0) {
      drawMiniPill(
        `${errCount} ${errCount === 1 ? 'error' : 'errors'}`,
        pal.negativeText,
        pal.negativeSoft,
        pal.negativeBorder
      );
    }
    if (cyc > 0) {
      drawMiniPill(
        `${cyc} ${cyc === 1 ? 'cycle' : 'cycles'}`,
        pal.cycle,
        pal.cycleSoft,
        pal.cycle
      );
    }
    if (mod > 0) {
      drawMiniPill(`${mod} modified`, pal.positive, pal.positiveSoft, pal.positive);
    }

    // Hint text on right if pills leave room
    ctx.fillStyle = pal.textMuted;
    ctx.font = '400 10.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
    if (pillX < width - 170) {
      ctx.textAlign = 'right';
      ctx.fillText('Click + or double-click', width - 16, pillY + 9.5);
      ctx.textAlign = 'left';
    }

    // Mini language composition bar along bottom edge
    const langs = node.folderLanguages ?? [];
    if (langs.length > 0 && files > 0) {
      const barY = height - 6;
      let bxBar = 0;
      const langPalette = [pal.accent, pal.positive, pal.warning, pal.incoming, pal.route];
      langs.slice(0, 5).forEach((entry, idx) => {
        const segW = (entry.count / files) * width;
        ctx.fillStyle = langPalette[idx % langPalette.length];
        ctx.globalAlpha = 0.72;
        ctx.fillRect(bxBar, barY, Math.ceil(segW), 6);
        bxBar += segW;
      });
      ctx.globalAlpha = 1;
    }

    ctx.restore();
    return { texture: Texture.from(offscreen), canvas: offscreen };
  }

  /**
   * Clean architectural summary tile shown at MACRO zoom (< 0.42) so large repos
   * stay readable instead of shrinking wrapped code into 2px noise.
   */
  /**
   * Dedicated area-weighted Treemap tile renderer for Map view:
   * clean role/churn tint, bold filename, line count, summary (when space allows),
   * and health badges — zero cramped code previews.
   */
  private renderTreemapTileTexture(node: LayoutNode, dpr: number): { texture: Texture; canvas: HTMLCanvasElement } {
    const { data, width, height } = node;
    const safeDpr = Math.min(
      dpr,
      4096 / Math.max(1, width),
      4096 / Math.max(1, height)
    );
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(1, Math.round(width * safeDpr));
    offscreen.height = Math.max(1, Math.round(height * safeDpr));
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(offscreen.width / Math.max(1, width), offscreen.height / Math.max(1, height));

    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    const pal = getCanvasPalette(this.theme);
    const diag = this.diagnosticsByFile.get(data.file.relativePath);
    const hasErr = (diag?.errorCount ?? 0) > 0;
    const routes = this.routesByFile.get(data.file.relativePath) ?? [];
    const noteText = this.notesByFile.get(data.file.relativePath);
    const accentHex = hexNumToCss(getRoleAccent(data.file.category, this.theme));
    const tintHex = hasErr
      ? pal.negative
      : data.inCycle
        ? pal.cycle
        : this.heatmapMode && data.churnCount > 0
          ? data.churnCount >= 6
            ? pal.heatHigh
            : data.churnCount >= 3
              ? pal.heatMed
              : pal.heatLow
          : accentHex;

    // Theme-aware surface with soft role/status wash
    ctx.fillStyle = pal.cardBody;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = tintHex;
    ctx.globalAlpha =
      this.heatmapMode && data.churnCount > 0
        ? this.theme === 'light'
          ? 0.14
          : 0.18
        : this.theme === 'light'
          ? 0.08
          : 0.11;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;

    // Crisp 3px top accent strip
    ctx.fillStyle = tintHex;
    ctx.globalAlpha = 0.88;
    ctx.fillRect(0, 0, width, 3);
    ctx.globalAlpha = 1;

    const padX = 16;
    const padY = 14;
    const innerW = Math.max(40, width - padX * 2);
    const isTiny = height < 96 || width < 170;

    // Top row: language icon + role pill (right-aligned when space permits)
    const iconSize = isTiny ? 16 : width > 320 && height > 150 ? 28 : 22;
    drawLanguageIcon(ctx, data.file.language, padX, padY, iconSize, this.theme);

    const roleText = ROLE_LABELS[data.file.category];
    ctx.font = `600 9.5px ${CODE_FONT}`;
    const roleW = ctx.measureText(roleText).width + 12;
    if (width >= 150) {
      const rx = width - padX - roleW;
      ctx.fillStyle = pal.pillBg;
      roundRectPath(ctx, rx, padY + 1, roleW, 18, 4);
      ctx.fill();
      ctx.strokeStyle = pal.pillBorder;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = pal.pillText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roleText, rx + roleW / 2, padY + 10);
    }

    // Center-top: bold filename + parent directory
    const titleY = padY + iconSize + (height > 150 ? 18 : 10);
    const titleSize = width > 380 && height > 200 ? 18 : width > 240 && height > 130 ? 15 : 13;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = pal.textPrimary;
    ctx.font = `600 ${titleSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    ctx.fillText(truncateCanvasText(ctx, data.file.name, innerW), padX, titleY);

    let cursorY = titleY + titleSize + 5;
    if (height >= 115) {
      ctx.fillStyle = pal.textMuted;
      ctx.font = `400 10.5px ${CODE_FONT}`;
      ctx.fillText(truncateCanvasTextStart(ctx, data.file.directory ? `${data.file.directory}/` : '/', innerW), padX, cursorY);
      cursorY += 18;
    }

    // Optional wrapped summary on roomy tiles
    if (data.summary && height >= 165 && width >= 220) {
      ctx.fillStyle = pal.textSecondary;
      ctx.font = '400 11.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
      const maxChars = Math.max(24, Math.floor(innerW / 6.3));
      const sumLines = wrapCodeLine(data.summary, maxChars).slice(0, height >= 260 ? 3 : 2);
      for (const sl of sumLines) {
        if (cursorY + 16 > height - 42) {
          break;
        }
        ctx.fillText(truncateCanvasText(ctx, sl.trim(), innerW), padX, cursorY + 4);
        cursorY += 16;
      }
      cursorY += 6;
    }

    // Syntax-highlighted code preview (or symbol outline fallback) inside roomy Map tiles
    const contentTop = cursorY + 6;
    const contentBottom = height - 40;
    const availContentH = contentBottom - contentTop;
    if (availContentH >= 40 && width >= 220) {
      // Subtle divider between header/summary and code area
      ctx.strokeStyle = pal.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, contentTop + 0.5);
      ctx.lineTo(width - padX, contentTop + 0.5);
      ctx.stroke();

      const fontSize = width >= 560 && availContentH >= 240 ? 11 : 9.8;
      const lineH = Math.round(fontSize * 1.42);
      const maxRows = Math.max(1, Math.floor((availContentH - 10) / lineH));
      const gutterW = width >= 360 ? 38 : 28;
      const codeX = padX + gutterW + 10;
      const maxCodeX = width - padX;

      ctx.font = `400 ${fontSize}px ${CODE_FONT}`;
      ctx.textBaseline = 'top';

      if (data.previewLines.length > 0) {
        const totalLines = data.previewLines.length;
        const rowsToDraw = Math.min(maxRows, totalLines);
        for (let r = 0; r < rowsToDraw; r++) {
          const y = contentTop + 8 + r * lineH;
          ctx.fillStyle = pal.textGutter;
          ctx.textAlign = 'right';
          ctx.fillText(String(r + 1), padX + gutterW, y);

          ctx.textAlign = 'left';
          let x = codeX;
          for (const tok of tokenizeLine(data.previewLines[r], data.file.language, this.theme)) {
            if (x >= maxCodeX) {
              break;
            }
            ctx.fillStyle = tok.color;
            ctx.fillText(tok.text, x, y);
            x += ctx.measureText(tok.text).width;
          }
        }

        if (totalLines > rowsToDraw) {
          const remaining = totalLines - rowsToDraw;
          const fadeH = Math.min(34, availContentH * 0.35);
          const grad = ctx.createLinearGradient(0, contentBottom - fadeH, 0, contentBottom);
          grad.addColorStop(0, pal.fadeStopZero);
          grad.addColorStop(1, pal.fadeStopFull);
          ctx.fillStyle = grad;
          ctx.fillRect(padX, contentBottom - fadeH, innerW, fadeH);

          ctx.fillStyle = pal.textGutterFade;
          ctx.font = `500 9.5px ${CODE_FONT}`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`↓ ${remaining} more lines`, width - padX, contentBottom - 4);
        }
      } else if (data.symbols.length > 0) {
        const rowsToDraw = Math.min(maxRows, data.symbols.length);
        for (let r = 0; r < rowsToDraw; r++) {
          const sym = data.symbols[r];
          const y = contentTop + 8 + r * lineH;
          ctx.fillStyle = pal.textGutter;
          ctx.textAlign = 'right';
          ctx.fillText(String(sym.startLine), padX + gutterW, y);

          ctx.textAlign = 'left';
          ctx.fillStyle = pal.textSecondary;
          ctx.fillText(truncateCanvasText(ctx, `${sym.kind} ${sym.name}`, maxCodeX - codeX), codeX, y);
        }
      }
    }

    // Bottom row: line count + graph degree + health badges
    if (height >= 88) {
      const footY = height - 24;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `500 11px ${CODE_FONT}`;
      ctx.fillStyle = pal.textPrimary;
      const linesLabel = `${data.file.lineCount}L`;
      ctx.fillText(linesLabel, padX, footY);
      const lw = ctx.measureText(linesLabel).width;

      ctx.fillStyle = pal.textMuted;
      ctx.font = `400 10px ${CODE_FONT}`;
      ctx.fillText(`  ←${data.incomingCount} ${data.outgoingCount}→`, padX + lw, footY);

      // Right-aligned compact status pills
      const pills: { label: string; color: string; bg: string }[] = [];
      if (hasErr) {
        pills.push({ label: `${diag!.errorCount} err`, color: pal.negativeText, bg: pal.negativeSoft });
      }
      if (data.inCycle) {
        pills.push({ label: 'Cycle', color: pal.cycle, bg: pal.cycleSoft });
      }
      if (data.isUnreferenced) {
        pills.push({ label: 'Unused', color: pal.unusedText, bg: pal.unusedBg });
      }
      if (routes.length > 0) {
        pills.push({ label: `${routes.length} route${routes.length > 1 ? 's' : ''}`, color: pal.routeText, bg: pal.routeSoft });
      }
      if (noteText) {
        pills.push({ label: 'Note', color: pal.accent, bg: pal.accentSoft });
      }
      if (data.gitStatus) {
        pills.push({ label: data.gitStatus, color: pal.positive, bg: pal.positiveSoft });
      }

      let px = width - padX;
      ctx.font = `600 9.5px ${CODE_FONT}`;
      for (const p of pills) {
        const pw = ctx.measureText(p.label).width + 10;
        if (px - pw < padX + lw + 60) {
          break;
        }
        px -= pw;
        ctx.fillStyle = p.bg;
        roundRectPath(ctx, px, footY - 9, pw, 18, 4);
        ctx.fill();
        ctx.fillStyle = p.color;
        ctx.textAlign = 'center';
        ctx.fillText(p.label, px + pw / 2, footY);
        px -= 5;
      }
    }

    ctx.restore();
    return { texture: Texture.from(offscreen), canvas: offscreen };
  }

  private renderMacroTileTexture(node: LayoutNode): { texture: Texture; canvas: HTMLCanvasElement } {
    const { data, width, height } = node;
    // Macro tiles are only shown at zoom < 0.42; clamp height <= 2048px for huge full-file cards
    const dpr = 0.5;
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(64, Math.round(width * dpr));
    offscreen.height = Math.min(MAX_TILE_PIXELS, Math.max(48, Math.round(height * dpr)));
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(offscreen.width / Math.max(1, width), offscreen.height / Math.max(1, height));

    const pal = getCanvasPalette(this.theme);
    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    ctx.fillStyle = pal.cardChrome;
    ctx.fillRect(0, 0, width, height);

    const accentHex = hexNumToCss(getRoleAccent(data.file.category, this.theme));
    ctx.fillStyle = accentHex;
    ctx.globalAlpha = 0.92;
    ctx.fillRect(0, 0, width, 12);
    ctx.globalAlpha = 1;

    const centerY = height / 2;
    drawLanguageIcon(ctx, data.file.language, 24, Math.max(20, centerY - 46), 44, this.theme);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const shortName = data.file.name.length > 22 ? `${data.file.name.slice(0, 20)}…` : data.file.name;
    ctx.fillStyle = pal.textPrimary;
    ctx.font = '600 28px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.fillText(shortName, 82, Math.max(32, centerY - 26));

    const parentDir = data.file.directory ? `${data.file.directory}/` : '/';
    const dirShort = parentDir.length > 34 ? `…${parentDir.slice(-32)}` : parentDir;
    ctx.fillStyle = pal.textMuted;
    ctx.font = `400 18px ${CODE_FONT}`;
    ctx.fillText(dirShort, 82, Math.max(62, centerY + 12));

    const diag = this.diagnosticsByFile.get(data.file.relativePath);
    const routes = this.routesByFile.get(data.file.relativePath) ?? [];
    const metaParts = [
      ROLE_LABELS[data.file.category],
      `${data.incomingCount} in`,
      `${data.outgoingCount} out`,
    ];
    if (routes.length > 0) {
      metaParts.push(`${routes.length} routes`);
    }
    if (diag && diag.errorCount > 0) {
      metaParts.push(`${diag.errorCount} err`);
    }
    ctx.fillStyle = pal.textSecondary;
    ctx.font = `500 17px ${CODE_FONT}`;
    ctx.fillText(metaParts.join('  ·  '), 82, Math.min(height - 22, Math.max(88, centerY + 46)));

    ctx.restore();
    return { texture: Texture.from(offscreen), canvas: offscreen };
  }

  private renderCardTiles(
    node: LayoutNode,
    dpr: number,
    visibleMinY?: number,
    visibleMaxY?: number
  ): {
    tiles: { texture: Texture; canvas: HTMLCanvasElement; y: number; height: number }[];
    codeTop: number;
    visualRowLines: number[];
    sourceLineToVisualRow: Map<number, number>;
  } {
    const { data, width, height } = node;
    const folded = this.isNodeFolded(data.file.relativePath);
    const isCompact = !folded && (width < 320 || height < 140);
    const pal = getCanvasPalette(this.theme);
    const visualRowLines: number[] = [];
    const sourceLineToVisualRow = new Map<number, number>();

    if (isCompact) {
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.round(width * dpr);
      offscreen.height = Math.round(height * dpr);
      const ctx = offscreen.getContext('2d')!;
      ctx.scale(dpr, dpr);
      ctx.save();
      roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
      ctx.clip();
      ctx.fillStyle = pal.cardBody;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = pal.cardChrome;
      ctx.fillRect(0, 0, width, CARD_HEADER_HEIGHT);
      ctx.strokeStyle = pal.topSheen;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, 0.5);
      ctx.lineTo(width, 0.5);
      ctx.stroke();
      ctx.strokeStyle = pal.hairline;
      ctx.beginPath();
      ctx.moveTo(0, CARD_HEADER_HEIGHT + 0.5);
      ctx.lineTo(width, CARD_HEADER_HEIGHT + 0.5);
      ctx.stroke();
      drawLanguageIcon(ctx, data.file.language, 10, 10, 20, this.theme);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pal.textPrimary;
      ctx.font = '600 12px ui-sans-serif, system-ui, -apple-system, sans-serif';
      const maxTitleW = Math.max(40, width - 44);
      ctx.fillText(truncateCanvasText(ctx, data.file.name, maxTitleW), 36, 16);
      ctx.fillStyle = pal.textMuted;
      ctx.font = `400 9.5px ${CODE_FONT}`;
      ctx.fillText(truncateCanvasText(ctx, data.file.directory || '/', maxTitleW), 36, 30);

      const meta = `${ROLE_LABELS[data.file.category]} · ${data.file.lineCount}L · ←${data.incomingCount} ${data.outgoingCount}→`;
      ctx.fillStyle = pal.textSecondary;
      ctx.font = `500 10px ${CODE_FONT}`;
      ctx.fillText(truncateCanvasText(ctx, meta, Math.max(40, width - 20)), 12, Math.min(height - 16, CARD_HEADER_HEIGHT + 22));
      ctx.restore();
      return {
        tiles: [{ texture: Texture.from(offscreen), canvas: offscreen, y: 0, height }],
        codeTop: CARD_HEADER_HEIGHT,
        visualRowLines,
        sourceLineToVisualRow,
      };
    }

    const noteText = this.notesByFile.get(data.file.relativePath);
    const diag = this.diagnosticsByFile.get(data.file.relativePath);
    const roleText = ROLE_LABELS[data.file.category];
    const currentOffset = this.scrollOffsets.get(data.file.relativePath) ?? 0;
    const hasSummaryBand = !folded && currentOffset > 0 && Boolean(data.summary);
    const codeTop = CARD_HEADER_HEIGHT + (hasSummaryBand ? CARD_SUMMARY_HEIGHT : 0);
    const codeBottom = height - CARD_FOOTER_HEIGHT;

    const fileRoutes = this.routesByFile.get(data.file.relativePath) ?? [];
    const routeLineSet = new Set<number>(fileRoutes.map((r) => r.line));
    const exportLineSet = new Set<number>(
      data.symbols.filter((s) => s.exported).map((s) => s.startLine)
    );
    const diagByLine = new Map<number, 'error' | 'warning'>();
    if (diag) {
      for (const dl of diag.lines) {
        if (diagByLine.get(dl.line) !== 'error') {
          diagByLine.set(dl.line, dl.severity);
        }
      }
    }
    const changedByLine = new Map<number, 'added' | 'modified' | 'deleted'>();
    for (const cl of this.changedLinesByFile.get(data.file.relativePath) ?? []) {
      changedByLine.set(cl.line, cl.kind);
    }

    const codeStartX = GUTTER_X + 10;
    const wrapChars = Math.max(24, Math.min(CARD_WRAP_CHARS, Math.floor((width - codeStartX - 14) / 6.2)));
    const maxVisibleRows = Math.max(
      1,
      Math.floor((codeBottom - codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT)
    );

    // Precompute visible row model once across all vertical tiles
    let totalVisualRows = 0;
    let offset = 0;
    let visualRows: {
      lineNo: number;
      text: string;
      isFirst: boolean;
      diffKind?: 'context' | 'del' | 'add';
      span?: [number, number];
    }[] = [];
    const foldedRows: {
      row: number;
      isImports: boolean;
      lineNo: number;
      rawSig: string;
    }[] = [];

    if (folded) {
      let row = 0;
      if (data.imports.length > 0 && row < maxVisibleRows) {
        visualRowLines.push(1);
        foldedRows.push({ row, isImports: true, lineNo: 1, rawSig: '' });
        row++;
      }
      for (const sym of data.symbols) {
        if (row >= maxVisibleRows) {
          break;
        }
        visualRowLines.push(sym.startLine);
        if (!sourceLineToVisualRow.has(sym.startLine)) {
          sourceLineToVisualRow.set(sym.startLine, row);
        }
        const rawSig = (data.previewLines[sym.startLine - 1] ?? `${sym.kind} ${sym.name}`).trim();
        foldedRows.push({ row, isImports: false, lineNo: sym.startLine, rawSig });
        row++;
      }
    } else {
      const diffRows = this.diffRowsByFile.get(data.file.relativePath);
      const allWrappedRows: {
        lineNo: number;
        text: string;
        isFirst: boolean;
        diffKind?: 'context' | 'del' | 'add';
        span?: [number, number];
      }[] = [];
      if (diffRows && diffRows.length > 0) {
        for (const dr of diffRows) {
          const displayLine = dr.kind === 'del' ? (dr.oldLine ?? 1) : (dr.newLine ?? 1);
          const wrapped = wrapCodeLine(dr.text, wrapChars);
          let cursor = 0;
          for (let w = 0; w < wrapped.length; w++) {
            const chunk = wrapped[w];
            // Map the character span of the original line onto this wrapped chunk
            let chunkSpan: [number, number] | undefined;
            if (dr.span) {
              const trimChunk = w === 0 ? chunk : chunk.trimStart();
              const leadSpaces = chunk.length - trimChunk.length;
              const srcStart = dr.text.indexOf(trimChunk, cursor);
              const matchStart = srcStart >= 0 ? srcStart : cursor;
              const s0 = Math.max(dr.span[0], matchStart);
              const s1 = Math.min(dr.span[1], matchStart + trimChunk.length);
              if (s1 > s0) {
                chunkSpan = [leadSpaces + (s0 - matchStart), leadSpaces + (s1 - matchStart)];
              }
              cursor = matchStart + trimChunk.length;
            }
            allWrappedRows.push({
              lineNo: displayLine,
              text: chunk,
              isFirst: w === 0,
              diffKind: dr.kind,
              span: chunkSpan,
            });
          }
        }
      } else {
        for (let i = 0; i < data.previewLines.length; i++) {
          const lineNo = i + 1;
          const wrapped = wrapCodeLine(data.previewLines[i], wrapChars);
          for (let w = 0; w < wrapped.length; w++) {
            allWrappedRows.push({ lineNo, text: wrapped[w], isFirst: w === 0 });
          }
        }
      }
      totalVisualRows = allWrappedRows.length;
      offset = Math.max(
        0,
        Math.min(
          this.scrollOffsets.get(data.file.relativePath) ?? 0,
          Math.max(0, totalVisualRows - maxVisibleRows)
        )
      );
      visualRows = allWrappedRows.slice(offset, offset + maxVisibleRows);
      for (let r = 0; r < visualRows.length; r++) {
        const vr = visualRows[r];
        if (vr.diffKind !== 'del' && vr.isFirst && !sourceLineToVisualRow.has(vr.lineNo)) {
          sourceLineToVisualRow.set(vr.lineNo, r);
        }
        visualRowLines.push(vr.lineNo);
      }
    }

    // Even CSS-pixel tile height ensures exact integer pixel boundaries at 1.5x/2x/3x/4x DPR
    const tileCssH = Math.max(256, Math.floor(MAX_TILE_PIXELS / dpr / 2) * 2);
    const tiles: { texture: Texture; canvas: HTMLCanvasElement; y: number; height: number }[] = [];
    const footerY = height - CARD_FOOTER_HEIGHT;
    const isTallCard = height > tileCssH * 2;
    const sliceMinY = isTallCard && visibleMinY !== undefined ? Math.max(0, visibleMinY - tileCssH) : 0;
    const sliceMaxY = isTallCard && visibleMaxY !== undefined ? Math.min(height, visibleMaxY + tileCssH) : height;

    // Precompute lens depth counts once per card instead of symbols.filter() per line
    let lensDepthByLine: Uint8Array | null = null;
    if (this.showLenses && data.symbols.length > 0 && data.file.lineCount > 0) {
      lensDepthByLine = new Uint8Array(Math.min(data.file.lineCount + 2, 10_002));
      for (const s of data.symbols) {
        const s0 = Math.max(1, s.startLine);
        const s1 = Math.min(lensDepthByLine.length - 1, s.endLine);
        for (let ln = s0; ln <= s1; ln++) {
          if (lensDepthByLine[ln] < 3) {
            lensDepthByLine[ln]++;
          }
        }
      }
    }

    for (let tileY = 0; tileY < height; tileY += tileCssH) {
      const tileH = Math.min(tileCssH, height - tileY);
      const tileEnd = tileY + tileH;
      if (isTallCard && (tileEnd < sliceMinY || tileY > sliceMaxY)) {
        continue;
      }
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.round(width * dpr);
      offscreen.height = Math.max(1, Math.round(tileH * dpr));
      const ctx = offscreen.getContext('2d')!;
      ctx.scale(dpr, dpr);
      ctx.translate(0, -tileY);

      ctx.save();
      roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
      ctx.clip();

      // Body surface for this slice
      ctx.fillStyle = pal.cardBody;
      ctx.fillRect(0, tileY, width, tileH);

      // Header surface & chrome (top tile only)
      if (tileY < CARD_HEADER_HEIGHT + 1) {
        ctx.fillStyle = pal.cardChrome;
        ctx.fillRect(0, 0, width, CARD_HEADER_HEIGHT);

        ctx.strokeStyle = pal.topSheen;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, 0.5);
        ctx.lineTo(width, 0.5);
        ctx.stroke();

        ctx.strokeStyle = pal.hairline;
        ctx.beginPath();
        ctx.moveTo(0, CARD_HEADER_HEIGHT + 0.5);
        ctx.lineTo(width, CARD_HEADER_HEIGHT + 0.5);
        ctx.stroke();

        ctx.font = `700 8.5px ${CODE_FONT}`;
        const pillW = ctx.measureText(roleText).width + 12;
        let rightCursorX = width - 12;

        const pillX = rightCursorX - pillW;
        ctx.fillStyle = pal.pillBg;
        roundRectPath(ctx, pillX, 11, pillW, 18, 4);
        ctx.fill();
        ctx.strokeStyle = pal.pillBorder;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = pal.pillText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(roleText, pillX + pillW / 2, 20.5);
        rightCursorX = pillX - 6;

        if (diag && (diag.errorCount > 0 || diag.warningCount > 0)) {
          const isErr = diag.errorCount > 0;
          const dLabel = isErr ? `● ${diag.errorCount}` : `● ${diag.warningCount}`;
          ctx.font = `700 8.5px ${CODE_FONT}`;
          const dw = ctx.measureText(dLabel).width + 10;
          const dx = rightCursorX - dw;
          ctx.fillStyle = isErr ? pal.negativeSoft : pal.warningSoft;
          roundRectPath(ctx, dx, 11, dw, 18, 4);
          ctx.fill();
          ctx.strokeStyle = isErr ? pal.negativeBorder : pal.warningBorder;
          ctx.stroke();
          ctx.fillStyle = isErr ? pal.negativeText : pal.warningText;
          ctx.textAlign = 'center';
          ctx.fillText(dLabel, dx + dw / 2, 20.5);
          rightCursorX = dx - 6;
        }

        if (noteText) {
          const nLabel = '● NOTE';
          ctx.font = `700 8.5px ${CODE_FONT}`;
          const nw = ctx.measureText(nLabel).width + 10;
          const nx = rightCursorX - nw;
          ctx.fillStyle = pal.accentSoft;
          roundRectPath(ctx, nx, 11, nw, 18, 4);
          ctx.fill();
          ctx.strokeStyle = pal.accent;
          ctx.globalAlpha = 0.45;
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = pal.accent;
          ctx.textAlign = 'center';
          ctx.fillText(nLabel, nx + nw / 2, 20.5);
          rightCursorX = nx - 6;
        }

        drawLanguageIcon(ctx, data.file.language, 11, 9, 22, this.theme);
        const maxNameW = Math.max(60, rightCursorX - 44);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = pal.textPrimary;
        ctx.font = '600 12.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
        ctx.fillText(truncateCanvasText(ctx, data.file.name, maxNameW), 41, 15.5);

        const parentDir = data.file.directory ? `${data.file.directory}/` : '/';
        ctx.fillStyle = pal.textMuted;
        ctx.font = `400 9.5px ${CODE_FONT}`;
        ctx.fillText(truncateCanvasTextStart(ctx, parentDir, maxNameW), 41, 29.5);
      }

      // Optional summary strip when scrolled past line 1
      if (hasSummaryBand && data.summary && tileY < codeTop + 1 && tileEnd > CARD_HEADER_HEIGHT) {
        ctx.fillStyle = pal.cardSummary;
        ctx.fillRect(0, CARD_HEADER_HEIGHT, width, CARD_SUMMARY_HEIGHT);
        ctx.strokeStyle = pal.hairline;
        ctx.beginPath();
        ctx.moveTo(0, codeTop + 0.5);
        ctx.lineTo(width, codeTop + 0.5);
        ctx.stroke();
        ctx.fillStyle = pal.textSecondary;
        ctx.font = '400 9.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateCanvasText(ctx, data.summary, width - 24), 12, CARD_HEADER_HEIGHT + CARD_SUMMARY_HEIGHT / 2 + 0.5);
      }

      // Gutter divider hairline within this slice
      const gutterStart = Math.max(codeTop, tileY);
      const gutterEnd = Math.min(codeBottom, tileEnd);
      if (gutterEnd > gutterStart) {
        ctx.strokeStyle = pal.gutterDivider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(GUTTER_X + 0.5, gutterStart);
        ctx.lineTo(GUTTER_X + 0.5, gutterEnd);
        ctx.stroke();
      }

      // Code lines (only rows intersecting this vertical tile)
      ctx.textBaseline = 'top';
      ctx.font = `400 10.3px ${CODE_FONT}`;

      if (folded) {
        for (const fr of foldedRows) {
          const y = codeTop + CARD_PAD_Y + fr.row * CARD_LINE_HEIGHT;
          if (y + CARD_LINE_HEIGHT < tileY || y > tileEnd) {
            continue;
          }
          if (fr.isImports) {
            ctx.fillStyle = pal.textGutter;
            ctx.textAlign = 'right';
            ctx.fillText('···', GUTTER_X - 8, y);
            ctx.textAlign = 'left';
            const preview = data.imports.slice(0, 3).join(', ');
            ctx.fillStyle = pal.textMuted;
            ctx.fillText(
              truncateCanvasText(ctx, `${data.imports.length} imports (${preview}${data.imports.length > 3 ? ', …' : ''})`, width - codeStartX - 12),
              codeStartX,
              y
            );
          } else {
            const isRouteLine = routeLineSet.has(fr.lineNo);
            if (isRouteLine) {
              ctx.fillStyle = pal.routeSoft;
              ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
              ctx.fillStyle = pal.route;
              ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
            }
            ctx.fillStyle = isRouteLine ? pal.routeText : pal.textGutter;
            ctx.textAlign = 'right';
            ctx.fillText(String(fr.lineNo), GUTTER_X - 8, y);
            ctx.textAlign = 'left';
            let x = codeStartX;
            for (const tok of tokenizeLine(fr.rawSig, data.file.language, this.theme)) {
              if (x > width - 14) {
                break;
              }
              ctx.fillStyle = tok.color;
              ctx.fillText(tok.text, x, y);
              x += ctx.measureText(tok.text).width;
            }
          }
        }
      } else {
        const firstRow = Math.max(0, Math.floor((tileY - codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT) - 1);
        const lastRow = Math.min(
          visualRows.length - 1,
          Math.ceil((tileEnd - codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT)
        );
        for (let r = firstRow; r <= lastRow; r++) {
          const vr = visualRows[r];
          const lineNo = vr.lineNo;
          const y = codeTop + CARD_PAD_Y + r * CARD_LINE_HEIGHT;
          const diagSev = vr.diffKind === 'del' ? undefined : diagByLine.get(lineNo);
          const changedKind = vr.diffKind ? undefined : changedByLine.get(lineNo);

          if (vr.diffKind === 'del') {
            // VS Code–style unified deleted line (red tint + bright red token span)
            ctx.fillStyle = 'rgba(248, 81, 73, 0.14)';
            ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
            ctx.fillStyle = pal.negative;
            ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
            if (vr.span) {
              const sx = codeStartX + ctx.measureText(vr.text.slice(0, vr.span[0])).width;
              const sw = Math.max(3, ctx.measureText(vr.text.slice(vr.span[0], vr.span[1])).width);
              ctx.fillStyle = 'rgba(248, 81, 73, 0.34)';
              ctx.fillRect(sx, y - 1.5, sw, CARD_LINE_HEIGHT);
            }
          } else if (vr.diffKind === 'add') {
            // VS Code–style unified added/modified line (green tint + bright green token span)
            ctx.fillStyle = 'rgba(63, 185, 80, 0.14)';
            ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
            ctx.fillStyle = pal.positive;
            ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
            if (vr.span) {
              const sx = codeStartX + ctx.measureText(vr.text.slice(0, vr.span[0])).width;
              const sw = Math.max(3, ctx.measureText(vr.text.slice(vr.span[0], vr.span[1])).width);
              ctx.fillStyle = 'rgba(63, 185, 80, 0.32)';
              ctx.fillRect(sx, y - 1.5, sw, CARD_LINE_HEIGHT);
            }
          } else if (diagSev === 'error') {
            ctx.fillStyle = pal.negativeSoft;
            ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
            ctx.fillStyle = pal.negative;
            ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
          } else if (changedKind === 'deleted') {
            // Draw the deletion divider only once above the first visual row of the anchor line
            if (vr.isFirst) {
              ctx.fillStyle = pal.negative;
              ctx.fillRect(0, y - 2, width, 2);
              ctx.fillRect(0, y - 4, 6, 6);
            }
          } else if (changedKind) {
            ctx.fillStyle =
              changedKind === 'added' ? pal.positiveSoft : pal.accentSoft;
            ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
            ctx.fillStyle = changedKind === 'added' ? pal.positive : pal.accent;
            ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
          } else if (diagSev === 'warning') {
            ctx.fillStyle = pal.warningSoft;
            ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
            ctx.fillStyle = pal.warning;
            ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
          } else if (routeLineSet.has(lineNo)) {
            ctx.fillStyle = pal.routeSoft;
            ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
            ctx.fillStyle = pal.route;
            ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
          } else if (exportLineSet.has(lineNo)) {
            ctx.fillStyle = pal.exportRowBg;
            ctx.fillRect(GUTTER_X + 1, y - 1.5, width - GUTTER_X - 1, CARD_LINE_HEIGHT);
          }

          if (vr.isFirst) {
            ctx.fillStyle =
              vr.diffKind === 'del'
                ? pal.negativeText
                : vr.diffKind === 'add'
                  ? pal.positive
                  : diagSev === 'error'
                    ? pal.negativeText
                    : changedKind === 'added'
                      ? pal.positive
                      : changedKind === 'modified'
                        ? pal.accent
                        : diagSev === 'warning'
                          ? pal.warningText
                          : routeLineSet.has(lineNo)
                            ? pal.routeText
                            : pal.textGutter;
            ctx.textAlign = 'right';
            ctx.fillText(vr.diffKind === 'del' ? `-${lineNo}` : String(lineNo), GUTTER_X - 8, y);
          }

          if (lensDepthByLine && lineNo < lensDepthByLine.length) {
            const depth = lensDepthByLine[lineNo];
            if (depth > 0) {
              const bracketColors = pal.lensColors;
              ctx.globalAlpha = 0.55;
              for (let b = 0; b < depth; b++) {
                ctx.fillStyle = bracketColors[b];
                ctx.fillRect(GUTTER_X + 2 + b * 3, y - 1.5, 1.5, CARD_LINE_HEIGHT);
              }
              ctx.globalAlpha = 1;
            }
          }

          ctx.textAlign = 'left';
          const monoCharW = ctx.measureText('M').width;
          let x = codeStartX;
          for (const tok of tokenizeLine(vr.text, data.file.language, this.theme)) {
            ctx.fillStyle = tok.color;
            ctx.fillText(tok.text, x, y);
            let isAscii = true;
            for (let ci = 0; ci < tok.text.length; ci++) {
              if (tok.text.charCodeAt(ci) > 127) {
                isAscii = false;
                break;
              }
            }
            x += isAscii ? tok.text.length * monoCharW : ctx.measureText(tok.text).width;
          }
        }

        // Bottom fade + scrollbar thumb when capped lines exceed card height
        if (totalVisualRows > maxVisibleRows) {
          const fadeH = 26;
          if (tileEnd > codeBottom - fadeH && tileY < codeBottom) {
            const grad = ctx.createLinearGradient(0, codeBottom - fadeH, 0, codeBottom);
            grad.addColorStop(0, pal.fadeStopZero);
            grad.addColorStop(1, pal.fadeStopFull);
            ctx.fillStyle = grad;
            ctx.fillRect(0, codeBottom - fadeH, width, fadeH);

            const remaining = totalVisualRows - offset - maxVisibleRows;
            if (remaining > 0) {
              ctx.fillStyle = pal.textGutterFade;
              ctx.font = `500 9px ${CODE_FONT}`;
              ctx.textAlign = 'right';
              ctx.textBaseline = 'bottom';
              const scrollCue = this.scrollCardWithoutShift ? 'Scroll' : 'Shift+scroll';
              ctx.fillText(`${scrollCue} · ↓ ${remaining} more`, width - 12, codeBottom - 5);
            }
          }

          const trackTop = codeTop + 6;
          const trackH = codeBottom - codeTop - 12;
          const thumbH = Math.max(20, (maxVisibleRows / totalVisualRows) * trackH);
          const maxOffset = Math.max(1, totalVisualRows - maxVisibleRows);
          const thumbY = trackTop + (offset / maxOffset) * (trackH - thumbH);
          if (thumbY + thumbH >= tileY && thumbY <= tileEnd) {
            ctx.fillStyle =
              this.hoveredPath === data.file.relativePath ? pal.scrollThumbHover : pal.scrollThumb;
            roundRectPath(ctx, width - 6, thumbY, 3, thumbH, 1.5);
            ctx.fill();
          }
        }
      }

      // Footer bar (bottom tile only)
      if (tileEnd > footerY - 1) {
        ctx.fillStyle = pal.cardChrome;
        ctx.fillRect(0, footerY, width, CARD_FOOTER_HEIGHT);
        ctx.strokeStyle = pal.hairline;
        ctx.beginPath();
        ctx.moveTo(0, footerY + 0.5);
        ctx.lineTo(width, footerY + 0.5);
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `500 9.5px ${CODE_FONT}`;
        ctx.fillStyle = pal.textMuted;
        const healthParts: string[] = [];
        if (data.gitStatus) {
          healthParts.push(data.gitStatus);
        }
        if (data.inCycle) {
          healthParts.push('⟳cycle');
        }
        if (data.isHub) {
          healthParts.push('◎hub');
        }
        if (data.isUnreferenced) {
          healthParts.push('∅unused');
        }
        const healthSuffix = healthParts.length > 0 ? `   ${healthParts.join(' ')}` : '';
        const statsText = `←${data.incomingCount} ${data.outgoingCount}→  ${data.symbols.length}s  ${data.file.lineCount}L${healthSuffix}`;
        ctx.fillText(statsText, 12, footerY + CARD_FOOTER_HEIGHT / 2 + 0.5);

        if (fileRoutes.length > 0) {
          const first = fileRoutes[0];
          const label =
            fileRoutes.length > 1
              ? `${first.method} ${first.rawPath} +${fileRoutes.length - 1}`
              : `${first.method} ${first.rawPath}`;
          const short = label.length > 26 ? `${label.slice(0, 24)}…` : label;
          ctx.font = `600 9px ${CODE_FONT}`;
          const rw = ctx.measureText(short).width + 12;
          const rx = width - rw - 10;
          ctx.fillStyle = pal.routeSoft;
          roundRectPath(ctx, rx, footerY + 5, rw, 16, 4);
          ctx.fill();
          ctx.strokeStyle = pal.routeBorder;
          ctx.stroke();
          ctx.fillStyle = pal.routeText;
          ctx.textAlign = 'center';
          ctx.fillText(short, rx + rw / 2, footerY + CARD_FOOTER_HEIGHT / 2 + 0.5);
        }
      }

      ctx.restore();
      tiles.push({ texture: Texture.from(offscreen), canvas: offscreen, y: tileY, height: tileH });
    }

    return {
      tiles,
      codeTop,
      visualRowLines,
      sourceLineToVisualRow,
    };
  }

  private drawHoverLine(view: NodeView, line: number | null): void {
    this.hoverLineLayer.clear();
    if (line === null) {
      return;
    }
    const visualIdx = view.sourceLineToVisualRow.get(line);
    if (visualIdx === undefined || visualIdx < 0 || visualIdx >= view.visualRowLines.length) {
      return;
    }
    const pal = getCanvasPalette(this.theme);
    const y = view.node.y + view.codeTop + CARD_PAD_Y + visualIdx * CARD_LINE_HEIGHT - 1.5;
    this.hoverLineLayer.rect(
      view.node.x + GUTTER_X + 1,
      y,
      view.node.width - GUTTER_X - 2,
      CARD_LINE_HEIGHT
    );
    this.hoverLineLayer.fill({ color: pal.hoverLineColorNum, alpha: pal.hoverLineAlpha });
  }

  private drawBorder(
    view: NodeView,
    active: boolean,
    dimmed: boolean,
    inTrace: boolean
  ): void {
    const { node, border } = view;
    const pal = getCanvasPalette(this.theme);
    const diag = this.diagnosticsByFile.get(node.data.file.relativePath);
    const hasError = (diag?.errorCount ?? 0) > 0;
    const isSelected = this.selectedPath === node.data.file.relativePath;
    const accent = getRoleAccent(node.data.file.category, this.theme);
    const traceColor = this.traceMode === 'blast' ? pal.blastNum : pal.accentNum;
    const churn = node.data.churnCount;
    const heatColor =
      churn >= 6 ? pal.heatHighNum : churn >= 3 ? pal.heatMedNum : churn >= 1 ? pal.heatLowNum : pal.heatNoneNum;
    const diagErrPenalty = Math.min(20, (diag?.errorCount ?? 0) * 10);
    const hotspot = Math.min(100, (node.data.hotspotScore ?? 0) + diagErrPenalty);
    const hotspotColor =
      hotspot >= 65 ? pal.heatHighNum : hotspot >= 35 ? pal.heatMedNum : hotspot >= 15 ? pal.heatLowNum : pal.heatNoneNum;
    const hasRuleViolation = (node.data.ruleViolationCount ?? 0) > 0;
    const agentAct = this.agentActivityByFile.get(node.data.file.relativePath);
    const agentColor = agentAct
      ? agentAct.retries > 0
        ? pal.negativeNum
        : agentAct.edits > 0
          ? pal.positiveNum
          : agentAct.isRuleFile
            ? pal.incomingNum
            : pal.accentNum
      : null;
    const isPrChanged = this.prOverlayActive && this.prChangedFiles.has(node.data.file.relativePath);
    const isPrBlast = this.prOverlayActive && this.prBlastFiles.has(node.data.file.relativePath);

    const statusColor = inTrace
      ? traceColor
      : hasError
        ? pal.negativeNum
        : hasRuleViolation
          ? pal.cycleNum
          : this.prOverlayActive
            ? isPrChanged
              ? pal.positiveNum
              : isPrBlast
                ? pal.blastNum
                : null
            : this.agentHeatmapMode && agentColor !== null
              ? agentColor
              : this.hotspotMode
                ? hotspotColor
                : this.heatmapMode
                  ? heatColor
                  : node.data.inCycle
                    ? pal.cycleNum
                    : null;

    border.clear();
    // Prominent role-colored top accent bar inset inside the rounded card corners
    const barInset = CARD_RADIUS - 2;
    border.roundRect(barInset, 0, Math.max(0, node.width - barInset * 2), 3, 1.5);
    border.fill({
      color: statusColor ?? accent,
      alpha: dimmed ? 0.18 : statusColor && isSelected ? 0.98 : 0.88,
    });

    border.roundRect(0, 0, node.width, node.height, CARD_RADIUS);
    border.stroke({
      color: isSelected
        ? pal.selectedBorderNum
        : statusColor
          ? statusColor
          : active
            ? accent
            : pal.borderRestNum,
      width: isSelected || inTrace ? 1.85 : hasError || node.data.inCycle ? 1.5 : active || this.heatmapMode ? 1.35 : 1,
      alpha: isSelected ? pal.selectedGlowAlpha : inTrace ? 0.96 : hasError ? 0.9 : active || this.heatmapMode ? 0.92 : 1,
      pixelLine: true,
    });

    // Inner status ring when selected so error/cycle/trace borders aren't completely hidden
    if (isSelected && statusColor !== null) {
      border.roundRect(1.5, 1.5, node.width - 3, node.height - 3, Math.max(2, CARD_RADIUS - 1.5));
      border.stroke({ color: statusColor, width: 1.25, alpha: 0.9, pixelLine: true });
    }
    view.container.alpha = dimmed ? 0.18 : 1;
  }

  private applyHighlightState(forceAll = false): void {
    const hasTrace = this.tracedPaths.size > 0;
    const anchor = this.focusedNeighborPath ?? this.hoveredPath;
    const hasSearch = this.searchQuery.length > 0;
    const hasFilter = this.activeFilter !== 'none' || this.languageFilter !== null;
    const hasGlobalMode = hasSearch || hasTrace || hasFilter || this.prOverlayActive;
    // Don't dim the entire canvas when hovering a standalone orphan with zero edges
    const anchorHasNoEdges =
      !hasGlobalMode &&
      anchor !== null &&
      (this.neighborsByPath.get(anchor)?.size ?? 0) === 0;
    const effectiveAnchor = anchorHasNoEdges ? null : anchor;

    if (forceAll || hasGlobalMode) {
      const nextHighlighted = new Set<string>();
      for (const view of this.nodeViews) {
        const path = view.node.data.file.relativePath;
        if (hasSearch) {
          const match = this.matchesLayoutNodeSearch(view.node);
          this.drawBorder(view, match, !match, false);
          if (match) nextHighlighted.add(path);
        } else if (hasTrace) {
          const inTrace = this.tracedPaths.has(path);
          this.drawBorder(view, inTrace, !inTrace, inTrace);
          if (inTrace) nextHighlighted.add(path);
        } else if (hasFilter) {
          const matched = this.matchesLayoutNodeFilter(view.node);
          this.drawBorder(view, matched, !matched, false);
          if (matched) nextHighlighted.add(path);
        } else if (this.prOverlayActive) {
          const { touched, changed } = this.layoutNodeTouchesPrOverlay(view.node);
          this.drawBorder(view, touched, !touched, changed);
          if (touched) nextHighlighted.add(path);
        } else if (effectiveAnchor) {
          const connected = this.isConnectedTo(effectiveAnchor, path);
          this.drawBorder(view, connected, !connected, false);
          if (connected) nextHighlighted.add(path);
        } else {
          this.drawBorder(view, false, false, false);
        }
      }
      this.updateSectionDimming(nextHighlighted, hasGlobalMode || effectiveAnchor !== null);
      this.lastHighlightedPaths = nextHighlighted;
      this.staticShadowsDirty = true;
      this.requestRender();
      return;
    }

    // Incremental hover/unhover path: touch only previously & newly affected nodes
    const wasDimming = this.lastHighlightedPaths.size > 0;
    const nowDimming = effectiveAnchor !== null;

    if (wasDimming !== nowDimming) {
      // Switching between normal <-> dimmed needs one full pass
      const nextSet = new Set<string>();
      for (const view of this.nodeViews) {
        const path = view.node.data.file.relativePath;
        if (effectiveAnchor) {
          const connected = this.isConnectedTo(effectiveAnchor, path);
          this.drawBorder(view, connected, !connected, false);
          if (connected) nextSet.add(path);
        } else {
          this.drawBorder(view, false, false, false);
        }
      }
      this.updateSectionDimming(nextSet, effectiveAnchor !== null);
      this.lastHighlightedPaths = nextSet;
    } else if (effectiveAnchor) {
      const nextSet = new Set<string>([effectiveAnchor]);
      const neighbors = this.neighborsByPath.get(effectiveAnchor);
      if (neighbors) {
        for (const nb of neighbors) {
          nextSet.add(nb);
        }
      }
      const affected = new Set<string>([...this.lastHighlightedPaths, ...nextSet]);
      for (const p of affected) {
        const view = this.nodeViewByPath.get(p);
        if (view) {
          const connected = nextSet.has(p);
          this.drawBorder(view, connected, !connected, false);
        }
      }
      this.updateSectionDimming(nextSet, true);
      this.lastHighlightedPaths = nextSet;
    } else if (this.selectedPath) {
      const sv = this.nodeViewByPath.get(this.selectedPath);
      if (sv) {
        this.drawBorder(sv, false, false, false);
      }
    }
    this.requestRender();
  }

  private updateSectionDimming(highlighted: Set<string>, dimmingActive: boolean): void {
    for (const sv of this.sectionViews) {
      if (!dimmingActive || sv.style !== 'zone' || !sv.descendantPaths) {
        sv.container.alpha = 1;
        sv.label.alpha = 1;
        if (sv.collapseBtn) sv.collapseBtn.alpha = 1;
        continue;
      }
      const hasHit = sv.descendantPaths.some((p) => highlighted.has(p));
      const a = hasHit ? 1 : 0.25;
      sv.container.alpha = a;
      sv.label.alpha = a;
      if (sv.collapseBtn) sv.collapseBtn.alpha = a;
    }
  }

  private edgeEndpoints(edge: GraphEdge, src: LayoutNode, dst: LayoutNode) {
    const srcView = this.nodeViewByPath.get(src.data.file.relativePath);
    let srcY: number;
    if (src.isFolder) {
      srcY = src.y + src.height / 2;
    } else if (srcView && srcView.sourceLineToVisualRow.has(edge.line || 1)) {
      const vRow = srcView.sourceLineToVisualRow.get(edge.line || 1)!;
      srcY = Math.min(
        src.y + src.height - CARD_FOOTER_HEIGHT - 8,
        src.y + srcView.codeTop + CARD_PAD_Y + (vRow + 0.5) * CARD_LINE_HEIGHT
      );
    } else {
      const codeTop = srcView?.codeTop ?? CARD_HEADER_HEIGHT;
      const offset = this.isNodeFolded(src.data.file.relativePath)
        ? 0
        : (this.scrollOffsets.get(src.data.file.relativePath) ?? 0);
      const visualLine = (edge.line || 1) - offset;
      const lineCap = this.maxCardLines ?? Number.MAX_SAFE_INTEGER;
      const clampedLine = Math.max(1, Math.min(visualLine, lineCap));
      srcY = Math.min(
        src.y + src.height - CARD_FOOTER_HEIGHT - 8,
        src.y + codeTop + CARD_PAD_Y + (clampedLine - 0.5) * CARD_LINE_HEIGHT
      );
    }
    const dstY = dst.isFolder ? dst.y + dst.height / 2 : dst.y + CARD_HEADER_HEIGHT / 2;

    const srcCenterX = src.x + src.width / 2;
    const dstCenterX = dst.x + dst.width / 2;
    const sameColumn =
      (this.layoutMode === 'flow' || this.layoutMode === 'groups' || this.layoutMode === 'auto') &&
      Math.abs(src.x - dst.x) < 40 &&
      src.data.file.relativePath !== dst.data.file.relativePath;

    if (sameColumn) {
      const x1 = src.x + src.width;
      const x2 = dst.x + dst.width;
      const distY = Math.abs(dstY - srcY);
      const bow = Math.min(180, Math.max(58, distY * 0.22));
      return { x1, y1: srcY, cx1: x1 + bow, cy1: srcY, cx2: x2 + bow, cy2: dstY, x2, y2: dstY };
    }

    const goingRight = dstCenterX >= srcCenterX;

    const x1 = goingRight ? src.x + src.width : src.x;
    const x2 = goingRight ? dst.x : dst.x + dst.width;
    const curve = Math.max(58, Math.abs(x2 - x1) * 0.48);
    const cx1 = goingRight ? x1 + curve : x1 - curve;
    const cx2 = goingRight ? x2 - curve : x2 + curve;

    return { x1, y1: srcY, cx1, cy1: srcY, cx2, cy2: dstY, x2, y2: dstY };
  }

  private drawSingleEdge(
    targetLayer: Graphics,
    edge: GraphEdge,
    src: LayoutNode,
    dst: LayoutNode,
    color: number,
    width: number,
    alpha: number,
    isElevated: boolean
  ) {
    const pal = getCanvasPalette(this.theme);
    const isRule = edge.isRuleViolation === true;
    const isCochange = edge.kind === 'cochange';
    const isAsync = edge.kind === 'asyncEvent';
    const ep = this.edgeEndpoints(edge, src, dst);

    // Non-hue cue for colorblind accessibility: dashed curve on cycle/backwards/rule/cochange/async edges
    if (edge.isCycleEdge || edge.isBackwardsEdge || isRule || isCochange || isAsync) {
      const steps = 20;
      for (let i = 0; i < steps; i += 2) {
        const p0 = evalCubicBezier(i / steps, ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
        const p1 = evalCubicBezier(Math.min(1, (i + 1.2) / steps), ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
        targetLayer.moveTo(p0.x, p0.y);
        targetLayer.lineTo(p1.x, p1.y);
      }
      targetLayer.stroke({ color, width, alpha });
    } else {
      targetLayer.moveTo(ep.x1, ep.y1);
      targetLayer.bezierCurveTo(ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
      targetLayer.stroke({ color, width, alpha });
    }

    targetLayer.circle(ep.x1, ep.y1, 2.5);
    targetLayer.fill({ color: pal.edgeOriginFillNum, alpha });
    targetLayer.stroke({ color, width: 1.1, alpha });

    // Directional arrowhead pointing into destination card
    const tip = { x: ep.x2, y: ep.y2 };
    const prev = evalCubicBezier(0.94, ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
    const angle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
    const ah = isElevated ? 6.5 : 5;
    targetLayer.moveTo(tip.x, tip.y);
    targetLayer.lineTo(tip.x - Math.cos(angle - 0.45) * ah, tip.y - Math.sin(angle - 0.45) * ah);
    targetLayer.lineTo(tip.x - Math.cos(angle + 0.45) * ah, tip.y - Math.sin(angle + 0.45) * ah);
    targetLayer.closePath();
    targetLayer.fill({ color, alpha });

    return ep;
  }

  private rebuildStaticEdges(): void {
    this.staticEdgesDirty = false;
    this.edgeLayer.clear();
    if (!this.layout || !this.showEdges) {
      return;
    }
    const pal = getCanvasPalette(this.theme);
    const hasTrace = this.tracedPaths.size > 0;
    const focusOnly = (this.edgeMode === 'focus' || this.layoutMode === 'treemap') && !hasTrace;
    if (focusOnly || hasTrace) {
      // Trace and focus-only modes render solely on activeEdgeLayer
      return;
    }

    const totalEdges = this.layout.edges.length;
    const baseOpacity =
      totalEdges <= 40 ? 0.52 : totalEdges <= 100 ? 0.4 : totalEdges <= 180 ? 0.3 : 0.24;

    // Fast node -> island lookup in Auto view so cross-island bridge edges stand out cleanly
    const nodeIslandMap = new Map<string, string>();
    if (this.layoutMode === 'auto') {
      for (const s of this.layout.sections) {
        if (s.variant !== 'island' || !s.descendantPaths) continue;
        for (const p of s.descendantPaths) {
          nodeIslandMap.set(p, s.id);
        }
      }
    }

    for (const edge of this.layout.edges) {
      const src = this.layout.nodeByPath.get(edge.source);
      const dst = this.layout.nodeByPath.get(edge.target);
      if (!src || !dst) {
        continue;
      }
      const isRoute = edge.kind === 'routeCall';
      const isCochange = edge.kind === 'cochange';
      const isAsync = edge.kind === 'asyncEvent';
      const isDb = edge.kind === 'dbAccess';
      const isRule = edge.isRuleViolation === true;

      const color = isRule
        ? pal.negativeNum
        : edge.isCycleEdge
          ? pal.cycleNum
          : edge.isBackwardsEdge
            ? pal.backwardsNum
            : isCochange
              ? pal.warningNum
              : isDb
                ? pal.incomingNum
                : isAsync
                  ? pal.accentNum
                  : isRoute
                    ? pal.routeNum
                    : pal.edgeRestNum;
      const isCrossFolder =
        this.layoutMode === 'groups' &&
        (src.isFolder || dst.isFolder || src.data.file.directory !== dst.data.file.directory);
      const isCrossIsland =
        this.layoutMode === 'auto' &&
        nodeIslandMap.get(edge.source) !== nodeIslandMap.get(edge.target);
      const groupAlphaScale =
        this.layoutMode === 'groups'
          ? isCrossFolder
            ? 1.15
            : 0.55
          : this.layoutMode === 'auto'
            ? isCrossIsland
              ? 1.25
              : 0.85
            : 1;
      const alpha = Math.min(
        1,
        (isRule
          ? Math.max(0.75, baseOpacity + 0.35)
          : edge.isCycleEdge
            ? Math.max(0.58, baseOpacity + 0.25)
            : edge.isBackwardsEdge
              ? Math.max(0.55, baseOpacity + 0.22)
              : isCochange || isAsync
                ? Math.max(0.48, baseOpacity + 0.12)
                : isDb
                  ? Math.max(0.52, baseOpacity + 0.16)
                  : isRoute
                    ? Math.max(0.52, baseOpacity + 0.16)
                    : baseOpacity) * groupAlphaScale
      );
      const width =
        (isRule
          ? 2.0
          : edge.isCycleEdge || edge.isBackwardsEdge
            ? 1.7
            : isCochange || isAsync || isDb
              ? 1.4
              : isRoute
                ? 1.5
                : 1.1) * (this.layoutMode === 'groups' && (src.isFolder || dst.isFolder) ? 1.2 : 1);

      this.drawSingleEdge(this.edgeLayer, edge, src, dst, color, width, alpha, false);
    }
  }

  private redrawEdges(): void {
    this.activeEdgeLayer.clear();
    this.redrawLspEdges();
    if (!this.layout) {
      this.callbacks.onEdgePill?.(null);
      return;
    }

    if (this.staticEdgesDirty) {
      this.rebuildStaticEdges();
    }

    const pal = getCanvasPalette(this.theme);
    const hasTrace = this.tracedPaths.size > 0;
    const anchor = this.focusedNeighborPath ?? this.hoveredPath ?? this.selectedPath;
    let matchedPill: EdgePillInfo | null = null;

    if (this.showEdges) {
      if (hasTrace) {
        this.edgeLayer.alpha = 0;
        for (const edge of this.layout.edges) {
          if (!this.tracedPaths.has(edge.source) || !this.tracedPaths.has(edge.target)) {
            continue;
          }
          const src = this.layout.nodeByPath.get(edge.source);
          const dst = this.layout.nodeByPath.get(edge.target);
          if (!src || !dst) {
            continue;
          }
          const isRoute = edge.kind === 'routeCall';
          const color =
            this.traceMode === 'blast' ? pal.blastNum : isRoute ? pal.routeNum : pal.accentNum;
          const width = isRoute ? 2.4 : 1.9;
          this.drawSingleEdge(this.activeEdgeLayer, edge, src, dst, color, width, 0.95, true);
        }
      } else {
        const hoverEdges =
          this.hoveredPath !== null ? this.edgesByPath.get(this.hoveredPath) : undefined;
        const isolateSingleLine =
          this.hoveredPath !== null &&
          this.hoveredLine !== null &&
          (hoverEdges?.some((e) => e.source === this.hoveredPath && e.line === this.hoveredLine) ??
            false);

        if (isolateSingleLine && this.hoveredPath !== null && this.hoveredLine !== null) {
          // Single GPU alpha dim for background edges + draw only matching line edges
          this.edgeLayer.alpha = 0.14;
          for (const edge of hoverEdges!) {
            if (edge.source !== this.hoveredPath || edge.line !== this.hoveredLine) {
              continue;
            }
            const src = this.layout.nodeByPath.get(edge.source);
            const dst = this.layout.nodeByPath.get(edge.target);
            if (!src || !dst) {
              continue;
            }
            const isRoute = edge.kind === 'routeCall';
            const color = isRoute ? pal.routeNum : pal.accentNum;
            const ep = this.drawSingleEdge(this.activeEdgeLayer, edge, src, dst, color, 2.4, 1, true);
            const mid = evalCubicBezier(0.5, ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
            matchedPill = {
              label: edge.label,
              x: mid.x * this.zoom + this.world.position.x,
              y: mid.y * this.zoom + this.world.position.y,
              variant: isRoute ? 'route' : 'default',
            };
          }
        } else if (anchor !== null) {
          this.edgeLayer.alpha = 0.14;
          const anchorEdges = this.edgesByPath.get(anchor) ?? [];
          const anchorIsFolder = anchor.startsWith('__folder__:');
          let bestAggEdge: { edge: GraphEdge; x: number; y: number; variant: 'default' | 'route' } | null = null;
          for (const edge of anchorEdges) {
            const src = this.layout.nodeByPath.get(edge.source);
            const dst = this.layout.nodeByPath.get(edge.target);
            if (!src || !dst) {
              continue;
            }
            const isRoute = edge.kind === 'routeCall';
            const color = isRoute
              ? pal.routeNum
              : edge.target === anchor
                ? pal.incomingNum
                : pal.accentNum;
            const ep = this.drawSingleEdge(this.activeEdgeLayer, edge, src, dst, color, 1.65, 0.95, true);
            if (anchorIsFolder && !bestAggEdge && edge.label) {
              const mid = evalCubicBezier(0.5, ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
              bestAggEdge = {
                edge,
                x: mid.x * this.zoom + this.world.position.x,
                y: mid.y * this.zoom + this.world.position.y,
                variant: isRoute ? 'route' : 'default',
              };
            }
          }
          if (bestAggEdge) {
            matchedPill = {
              label: bestAggEdge.edge.label,
              x: bestAggEdge.x,
              y: bestAggEdge.y,
              variant: bestAggEdge.variant,
            };
          }
        } else {
          this.edgeLayer.alpha = 1;
        }
      }
    } else {
      this.edgeLayer.alpha = 0;
    }

    if (!matchedPill && this.hoveredPath && this.hoveredLine !== null) {
      const diag = this.diagnosticsByFile.get(this.hoveredPath);
      const lineDiag = diag?.lines.find((dl) => dl.line === this.hoveredLine);
      const srcView = this.nodeViewByPath.get(this.hoveredPath);
      if (lineDiag && srcView) {
        const vRow = srcView.sourceLineToVisualRow.get(this.hoveredLine) ?? 0;
        const wy = srcView.node.y + srcView.codeTop + CARD_PAD_Y + vRow * CARD_LINE_HEIGHT;
        const wx = srcView.node.x + srcView.node.width / 2;
        const msg =
          lineDiag.message.length > 72 ? `${lineDiag.message.slice(0, 70)}…` : lineDiag.message;
        matchedPill = {
          label: `${lineDiag.severity === 'error' ? '✕' : '!'} L${lineDiag.line}: ${msg}`,
          x: wx * this.zoom + this.world.position.x,
          y: wy * this.zoom + this.world.position.y - 16,
          variant: lineDiag.severity === 'error' ? 'error' : 'warning',
        };
      }
    }

    this.callbacks.onEdgePill?.(matchedPill);
    this.requestRender();
  }

  private tickPulses(): void {
    const hasTraceAnim = this.tracedPaths.size > 0 && this.showEdges && !this.prefersReducedMotion;
    if (!this.layout || (!hasTraceAnim && this.activePulses.size === 0)) {
      if (this.pulseLayerDirty) {
        this.pulseLayer.clear();
        this.pulseLayerDirty = false;
        this.requestRender();
      }
      this.updateTickerState();
      return;
    }
    this.pulseLayerDirty = true;
    this.pulseLayer.clear();

    const pal = this.palette;
    const reducedMotion = this.prefersReducedMotion;
    if (this.tracedPaths.size > 0 && this.showEdges && !reducedMotion) {
      if (this.activeTraceEdgesLayout !== this.layout) {
        this.activeTraceEdges = this.layout.edges.filter(
          (e) => this.tracedPaths.has(e.source) && this.tracedPaths.has(e.target)
        );
        this.activeTraceEdgesLayout = this.layout;
      }
      this.flowPhase = (this.flowPhase + 0.00068 * Math.min(50, this.app.ticker.deltaMS)) % 1;
      for (const edge of this.activeTraceEdges) {
        const src = this.layout.nodeByPath.get(edge.source);
        const dst = this.layout.nodeByPath.get(edge.target);
        if (!src || !dst) {
          continue;
        }
        const ep = this.edgeEndpoints(edge, src, dst);
        const isBlast = this.traceMode === 'blast';
        const color = isBlast ? pal.blastNum : edge.kind === 'routeCall' ? pal.routeNum : pal.accentNum;
        for (let k = 0; k < 2; k++) {
          const rawT = (this.flowPhase + k * 0.5) % 1;
          const t = isBlast ? 1 - rawT : rawT;
          const pt = evalCubicBezier(t, ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
          this.pulseLayer.circle(pt.x, pt.y, 4);
          this.pulseLayer.fill({ color, alpha: 0.95 });
        }
      }
    }

    if (this.activePulses.size === 0) {
      return;
    }
    const now = performance.now();
    for (const [path, pulse] of this.activePulses.entries()) {
      const elapsed = now - pulse.startedAt;
      if (elapsed >= pulse.pulseDurationMs) {
        this.activePulses.delete(path);
        const badge = this.diffBadges.get(path);
        if (badge) {
          badge.destroy();
          this.diffBadges.delete(path);
        }
        continue;
      }
      const node = this.layout.nodeByPath.get(path);
      if (!node) {
        continue;
      }
      const t = elapsed / pulse.pulseDurationMs;
      const wave = 0.5 + 0.5 * Math.sin(elapsed * 0.012);
      const fade = 1 - t;
      const expand = 3 + wave * 10;
      const isRuntimeError = pulse.kind === 'runtime' && (pulse.status ?? 200) >= 400;
      const pulseColor =
        pulse.kind === 'runtime'
          ? isRuntimeError
            ? pal.negativeNum
            : pal.routeNum
          : pal.positiveNum;

      this.pulseLayer.roundRect(
        node.x - expand,
        node.y - expand,
        node.width + expand * 2,
        node.height + expand * 2,
        CARD_RADIUS + expand * 0.4
      );
      this.pulseLayer.stroke({
        color: pulseColor,
        width: 2.5 + wave * 1.5,
        alpha: fade * (0.45 + wave * 0.4),
      });

      let badge = this.diffBadges.get(path);
      const labelText =
        pulse.kind === 'runtime'
          ? `${pulse.status ?? 200} · ${pulse.durationMs ?? 0}ms`
          : `+${pulse.addedLines} -${pulse.removedLines}`;
      const textFill =
        pulse.kind === 'runtime'
          ? isRuntimeError
            ? pal.negativeText
            : pal.routeText
          : pal.positive;
      if (!badge || badge.destroyed) {
        badge = new Text({
          text: labelText,
          style: new TextStyle({
            fontFamily: CODE_FONT,
            fontSize: 11,
            fontWeight: '700',
            fill: textFill,
          }),
        });
        this.nodeLayer.addChild(badge);
        this.diffBadges.set(path, badge);
      } else {
        badge.text = labelText;
        badge.style.fill = textFill;
      }
      badge.position.set(node.x + node.width - badge.width - 8, node.y - 18);
      badge.alpha = fade;
    }
  }

  private recomputeLayoutBounds(): void {
    if (!this.layout || this.layout.nodes.length === 0) {
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of this.layout.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    for (const s of this.layout.sections) {
      minX = Math.min(minX, s.x);
      minY = Math.min(minY, s.y);
      maxX = Math.max(maxX, s.x + s.width);
      maxY = Math.max(maxY, s.y + s.height);
    }
    this.layout.bounds = { minX, minY, maxX, maxY };
  }

  private bindInteractions(): void {
    const canvas = this.app.canvas;
    canvas.style.cursor = 'grab';
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerleave', () => {
      if (this.hoveredPath !== null) {
        this.hoveredPath = null;
        this.hoveredLine = null;
        this.hoverLineLayer.clear();
        this.callbacks.onHoverLeave?.();
        this.callbacks.onEdgePill?.(null);
        this.applyHighlightState();
        this.redrawEdges();
      }
    });

    canvas.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();

        // Scroll inside hovered code card (Shift+Wheel by default, or plain Wheel when toggled — never hijack pinch-zoom)
        const shouldScrollCard = (this.scrollCardWithoutShift && !e.ctrlKey) || e.shiftKey;
        if (shouldScrollCard && this.hoveredPath && !this.isNodeFolded(this.hoveredPath)) {
          const nv = this.nodeViewByPath.get(this.hoveredPath);
          if (nv && !nv.showingMacro && this.layoutMode !== 'treemap') {
            const codeStartX = GUTTER_X + 10;
            const wrapChars = Math.max(
              24,
              Math.min(CARD_WRAP_CHARS, Math.floor((nv.node.width - codeStartX - 14) / 6.2))
            );
            let totalVisualRows = nv.cachedTotalVisualRows;
            if (
              totalVisualRows === null ||
              nv.cachedTotalVisualWrapChars !== wrapChars ||
              nv.cachedTotalVisualDiffRef !== this.diffRowsByFile.get(this.hoveredPath)
            ) {
              totalVisualRows = 0;
              for (const line of nv.node.data.previewLines) {
                totalVisualRows += wrapCodeLine(line, wrapChars).length;
              }
              nv.cachedTotalVisualRows = totalVisualRows;
              nv.cachedTotalVisualWrapChars = wrapChars;
              nv.cachedTotalVisualDiffRef = this.diffRowsByFile.get(this.hoveredPath);
            }
            const maxVisibleRows = Math.max(
              1,
              Math.floor(
                (nv.node.height - CARD_FOOTER_HEIGHT - nv.codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT
              )
            );
            if (totalVisualRows > maxVisibleRows) {
              const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
              if (rawDelta !== 0) {
                const maxOffset = totalVisualRows - maxVisibleRows;
                const prev = this.scrollOffsets.get(this.hoveredPath) ?? 0;
                const deltaRows = Math.sign(rawDelta) * 3;
                const next = Math.max(0, Math.min(maxOffset, prev + deltaRows));
                if (next !== prev) {
                  this.scrollOffsets.set(this.hoveredPath, next);
                  this.rebakeSingleNode(this.hoveredPath, true);
                  this.drawHoverLine(nv, this.hoveredLine);
                  this.redrawEdges();
                }
              }
              return;
            }
          }
        }

        this.cancelCameraAnimation();
        this.savedCamera = null;

        // Trackpad two-finger pan vs mouse-wheel zoom with short gesture lock so vertical
        // macOS trackpad scrolls never flip into accidental zoom mid-gesture.
        const now = performance.now();
        const isPixelMode = e.deltaMode === 0;
        const looksLikeTrackpad =
          !e.ctrlKey &&
          isPixelMode &&
          (Math.abs(e.deltaX) > 0 || (Math.abs(e.deltaY) > 0 && Math.abs(e.deltaY) < 40 && !Number.isInteger(e.deltaY)));
        let isTrackpadPan = false;
        if (!e.ctrlKey) {
          if (this.navMode === 'trackpad') {
            isTrackpadPan = true;
          } else if (this.navMode === 'auto') {
            if (now < this.wheelGestureUntil) {
              isTrackpadPan = this.wheelGestureIsTrackpad;
            } else {
              isTrackpadPan = looksLikeTrackpad;
              this.wheelGestureIsTrackpad = isTrackpadPan;
            }
            this.wheelGestureUntil = now + 140;
          }
        }
        if (isTrackpadPan) {
          this.world.position.set(
            this.world.position.x - e.deltaX,
            this.world.position.y - e.deltaY
          );
          this.callbacks.onHoverLeave?.();
          this.updateDotGrid();
          this.scheduleCull();
          return;
        }

        const rect = canvas.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;

        // Smooth proportional exponential zoom (gentle on trackpads and mice)
        const clampedDelta = Math.max(-100, Math.min(100, e.deltaY));
        const sensitivity = e.ctrlKey ? 0.006 : 0.0018;
        const factor = Math.exp(-clampedDelta * sensitivity);

        if (e.ctrlKey) {
          // Trackpad pinch-zoom stays 1:1 instant
          const worldBeforeX = (cursorX - this.world.position.x) / this.zoom;
          const worldBeforeY = (cursorY - this.world.position.y) / this.zoom;
          const nextZoom = Math.max(this.getMinZoom(), Math.min(this.maxZoom, this.zoom * factor));
          this.zoom = nextZoom;
          this.world.scale.set(this.zoom);
          this.world.position.set(
            cursorX - worldBeforeX * this.zoom,
            cursorY - worldBeforeY * this.zoom
          );
          this.updateLodTier();
        } else {
          // Light smoothing for discrete mouse-wheel zoom steps
          const baseZoom = this.wheelZoomTarget ? this.wheelZoomTarget.zoom : this.zoom;
          const nextZoom = Math.max(this.getMinZoom(), Math.min(this.maxZoom, baseZoom * factor));
          this.wheelZoomTarget = { cursorX, cursorY, zoom: nextZoom };
          if (this.wheelZoomRafId === null) {
            const stepZoom = () => {
              const target = this.wheelZoomTarget;
              if (!target) {
                this.wheelZoomRafId = null;
                return;
              }
              const diff = target.zoom - this.zoom;
              const worldBeforeX = (target.cursorX - this.world.position.x) / this.zoom;
              const worldBeforeY = (target.cursorY - this.world.position.y) / this.zoom;
              if (Math.abs(diff) < 0.0015 * target.zoom) {
                this.zoom = target.zoom;
                this.wheelZoomTarget = null;
                this.wheelZoomRafId = null;
              } else {
                this.zoom += diff * 0.35;
                this.wheelZoomRafId = requestAnimationFrame(stepZoom);
              }
              this.world.scale.set(this.zoom);
              this.world.position.set(
                target.cursorX - worldBeforeX * this.zoom,
                target.cursorY - worldBeforeY * this.zoom
              );
              this.updateLodTier();
            };
            this.wheelZoomRafId = requestAnimationFrame(stepZoom);
          }
        }
      },
      { passive: false }
    );

    let pointerDown = false;
    let movedDistance = 0;

    canvas.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) {
        return;
      }
      pointerDown = true;
      this.isDragging = false;
      movedDistance = 0;
      canvas.style.cursor = 'grabbing';
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.worldStartX = this.world.position.x;
      this.worldStartY = this.world.position.y;
    });

    const onMove = (e: PointerEvent) => {
      if (this.draggingNode) {
        const screenDx = e.clientX - this.draggingNode.startClientX;
        const screenDy = e.clientY - this.draggingNode.startClientY;
        if (Math.hypot(screenDx, screenDy) > 4) {
          this.draggingNode.moved = true;
        }
        this.pendingNodeDragPos = {
          x: this.draggingNode.origX + screenDx / this.zoom,
          y: this.draggingNode.origY + screenDy / this.zoom,
        };
        if (this.panRafId === null) {
          this.panRafId = requestAnimationFrame(() => {
            this.panRafId = null;
            if (this.draggingNode && this.pendingNodeDragPos) {
              const n = this.draggingNode.view.node;
              n.x = this.pendingNodeDragPos.x;
              n.y = this.pendingNodeDragPos.y;
              this.draggingNode.view.container.position.set(n.x, n.y);
              this.pendingNodeDragPos = null;
              // Fast drag: redraw only edges attached to the dragged card
              this.activeEdgeLayer.clear();
              const connected = this.edgesByPath.get(n.data.file.relativePath) ?? [];
              const pal = getCanvasPalette(this.theme);
              for (const edge of connected) {
                const src = this.layout?.nodeByPath.get(edge.source);
                const dst = this.layout?.nodeByPath.get(edge.target);
                if (src && dst) {
                  this.drawSingleEdge(
                    this.activeEdgeLayer,
                    edge,
                    src,
                    dst,
                    edge.kind === 'routeCall' ? pal.routeNum : pal.accentNum,
                    1.6,
                    0.95,
                    true
                  );
                }
              }
              this.requestRender();
            }
          });
        }
        return;
      }
      if (!pointerDown) {
        if (this.hoveredPath !== null && e.target !== canvas) {
          this.clearHover();
        }
        return;
      }
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      movedDistance = Math.hypot(dx, dy);
      if (movedDistance > 4 && !this.isDragging) {
        this.isDragging = true;
        this.nodeLayer.eventMode = 'none';
        this.cancelCameraAnimation();
        this.savedCamera = null;
        this.callbacks.onHoverLeave?.();
      }
      this.pendingPanWorld = { x: this.worldStartX + dx, y: this.worldStartY + dy };
      if (this.panRafId === null) {
        this.panRafId = requestAnimationFrame(() => {
          this.panRafId = null;
          if (this.pendingPanWorld) {
            this.world.position.set(this.pendingPanWorld.x, this.pendingPanWorld.y);
            this.pendingPanWorld = null;
            this.updateDotGrid();
            this.scheduleCull();
          }
        });
      }
    };

    const onUp = () => {
      const wasBackgroundClick = pointerDown && movedDistance <= 4 && !this.draggingNode;
      pointerDown = false;
      this.nodeLayer.eventMode = 'auto';
      canvas.style.cursor = 'grab';
      if (this.draggingNode) {
        const moved = this.draggingNode.moved;
        if (moved) {
          this.movedCards = true;
          this.rebuildSpatialGrid();
          this.recomputeLayoutBounds();
          this.staticEdgesDirty = true;
          this.staticShadowsDirty = true;
          this.redrawEdges();
          this.cullViewport();
          requestAnimationFrame(() => {
            this.draggingNode = null;
          });
        } else {
          this.draggingNode = null;
        }
        this.emitMinimap();
      }
      if (movedDistance > 4) {
        requestAnimationFrame(() => {
          this.isDragging = false;
        });
      } else if (wasBackgroundClick && this.hoveredPath === null && this.selectedPath !== null) {
        this.setSelectedPath(null);
      }
    };

    const onBlur = () => {
      pointerDown = false;
      this.isDragging = false;
      this.draggingNode = null;
      this.spacePanActive = false;
      canvas.style.cursor = 'grab';
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      // Allow Enter to expand a selected collapsed folder card
      if (
        e.key === 'Enter' &&
        !e.repeat &&
        this.selectedPath?.startsWith('__folder__:')
      ) {
        e.preventDefault();
        this.toggleFolderCollapse(this.selectedPath.slice('__folder__:'.length));
        return;
      }
      if (e.code !== 'Space' || e.repeat) {
        return;
      }
      this.spacePanActive = true;
      canvas.style.cursor = 'grab';
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        this.spacePanActive = false;
      }
    };

    this.onWindowPointerMove = onMove;
    this.onWindowPointerUp = onUp;
    this.onWindowBlur = onBlur;
    this.onWindowKeyDown = onKeyDown;
    this.onWindowKeyUp = onKeyUp;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  private isCanvasTarget(nativeEvent: { target?: EventTarget | null } | undefined): boolean {
    return nativeEvent?.target === this.app.canvas;
  }

  private clearHover(): void {
    if (this.hoveredPath === null && this.hoveredLine === null) {
      return;
    }
    this.hoveredPath = null;
    this.hoveredLine = null;
    this.hoverLineLayer.clear();
    this.callbacks.onHoverLeave?.();
    this.callbacks.onEdgePill?.(null);
    this.applyHighlightState();
    this.redrawEdges();
  }
}

function truncateCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) {
    return text;
  }
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function truncateCanvasTextStart(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) {
    return text;
  }
  let out = text;
  while (out.length > 1 && ctx.measureText(`…${out}`).width > maxWidth) {
    out = out.slice(1);
  }
  return `…${out}`;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function evalCubicBezier(
  t: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number
): { x: number; y: number } {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const mt3 = mt2 * mt;
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: mt3 * x0 + 3 * mt2 * t * x1 + 3 * mt * t2 * x2 + t3 * x3,
    y: mt3 * y0 + 3 * mt2 * t * y1 + 3 * mt * t2 * y2 + t3 * y3,
  };
}
