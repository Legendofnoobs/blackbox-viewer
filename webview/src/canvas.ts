import { Application, Container, Graphics, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import {
  CARD_FOOTER_HEIGHT,
  CARD_HEADER_HEIGHT,
  CARD_LINE_HEIGHT,
  CARD_PAD_Y,
  CARD_SUMMARY_HEIGHT,
  CARD_WRAP_CHARS,
  MAX_PREVIEW_LINES,
  computeGraphLayout,
  measureCardHeight,
  wrapCodeLine,
  type CanvasLayout,
  type FoldState,
  type LayoutMode,
  type LayoutNode,
} from './layout';
import { tokenizeLine } from './syntax';
import { drawLanguageIcon, preloadSymbolIcons } from './fileIcons';
import type { MinimapState } from './minimap';
import type {
  ChangedLine,
  FileCategory,
  FileDiagnosticsPayload,
  GraphEdge,
  GraphNode,
  HttpEndpoint,
} from './types';

export type ZoomTier = 'MACRO' | 'MESO' | 'MICRO';
export type EdgeMode = 'always' | 'focus' | 'off';
export type NavMode = 'auto' | 'trackpad' | 'mouse';
export type QuickFilter = 'none' | 'changed' | 'errors' | 'cycles' | 'backwards' | 'routes' | 'unused';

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
  isRoute: boolean;
}

export interface CanvasCallbacks {
  onOpenFile: (relativePath: string, originRect: ScreenRect, line?: number) => void;
  onSelectFile?: (relativePath: string | null) => void;
  onContextMenu?: (relativePath: string, clientX: number, clientY: number) => void;
  onHoverFile?: (relativePath: string, rect: ScreenRect) => void;
  onHoverLeave?: () => void;
  onEdgePill?: (pill: EdgePillInfo | null) => void;
  onMinimapUpdate?: (state: MinimapState) => void;
  onZoomChange: (zoom: number, tier: ZoomTier) => void;
}

interface NodeView {
  node: LayoutNode;
  container: Container;
  sprite: Sprite;
  border: Graphics;
  texture: Texture;
  macroTexture: Texture;
  rasterScale: number;
  showingMacro: boolean;
  codeTop: number;
  visualRowLines: number[];
  sourceLineToVisualRow: Map<number, number>;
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
const MAX_ZOOM = 3.5;
const MACRO_THRESHOLD = 0.42;
const MICRO_THRESHOLD = 0.9;
const PULSE_DURATION_MS = 4500;
const CARD_RADIUS = 10;
const GUTTER_X = 38;
const CODE_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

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

const ROLE_ACCENTS: Record<FileCategory, number> = {
  uiComponent: 0x3b82f6,
  pageOrEntry: 0x6366f1,
  apiClient: 0x06b6d4,
  routeOrRouter: 0xf59e0b,
  controllerOrHandler: 0xf97316,
  serviceOrDomain: 0x10b981,
  dataOrSchema: 0xa855f7,
  utility: 0x64748b,
  source: 0x52525b,
  config: 0x52525b,
  test: 0x22c55e,
  generated: 0x3f3f46,
  asset: 0x71717a,
  docs: 0x8b5cf6,
};

export class BlackboxCanvas {
  private app = new Application();
  private world = new Container();
  private sectionLayer = new Container();
  private shadowLayer = new Graphics();
  private edgeLayer = new Graphics();
  private activeEdgeLayer = new Graphics();
  private lspEdgeLayer = new Graphics();
  private hoverLineLayer = new Graphics();
  private pulseLayer = new Graphics();
  private nodeLayer = new Container();
  private layout: CanvasLayout | null = null;
  private rawNodes: GraphNode[] = [];
  private rawEdges: GraphEdge[] = [];
  private layoutMode: LayoutMode = 'flow';
  private routesByFile = new Map<string, HttpEndpoint[]>();
  private notesByFile = new Map<string, string>();
  private diagnosticsByFile = new Map<string, FileDiagnosticsPayload>();
  private changedLinesByFile = new Map<string, ChangedLine[]>();
  private changedLineTimers = new Map<string, number>();
  private foldedPaths = new Set<string>();
  private collapsedFolders = new Set<string>();
  private globalFold = false;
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
  private activePulses = new Map<string, ActivePulse>();
  private diffBadges = new Map<string, Text>();

  private zoom = 1;
  private currentTier: ZoomTier = 'MESO';
  private showEdges = true;
  private edgeMode: EdgeMode = 'always';
  private navMode: NavMode = 'auto';
  private theme: 'dark' | 'light' = 'dark';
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
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      }),
    ]);

    this.host.appendChild(this.app.canvas);
    this.world.addChild(
      this.sectionLayer,
      this.shadowLayer,
      this.edgeLayer,
      this.nodeLayer,
      this.hoverLineLayer,
      this.activeEdgeLayer,
      this.lspEdgeLayer,
      this.pulseLayer
    );
    this.app.stage.addChild(this.world);

    this.resizeObserver = new ResizeObserver(() => {
      this.scheduleCull();
    });
    this.resizeObserver.observe(this.host);

    this.app.ticker.add(() => this.tickPulses());
    this.bindInteractions();
    this.mounted = true;
  }

  private currentFoldState(): FoldState {
    return { globalFold: this.globalFold, foldedPaths: this.foldedPaths };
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

  public setTheme(mode: 'dark' | 'light'): void {
    if (this.theme === mode) {
      return;
    }
    this.theme = mode;
    this.renderSections();
    for (const nv of this.nodeViews) {
      if (!nv.node.isFolder) {
        this.rebakeSingleNode(nv.node.data.file.relativePath);
      }
    }
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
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
    this.hoverLineLayer.clear();
    this.hoveredPath = null;
    this.hoveredLine = null;
    this.changedLinesByFile.clear();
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
    for (const nv of this.nodeViews) {
      nv.texture.destroy(true);
      if (nv.macroTexture !== nv.texture) {
        nv.macroTexture.destroy(true);
      }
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
    this.rawEdges = edges;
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
    if (this.collapsedFolders.size > 0 || mode === 'treemap' || prevMode === 'treemap') {
      this.renderScene();
    } else {
      this.renderSections();
      for (const nv of this.nodeViews) {
        const updated = this.layout.nodeByPath.get(nv.node.data.file.relativePath);
        if (updated) {
          nv.node = updated;
          nv.container.position.set(updated.x, updated.y);
          nv.sprite.width = updated.width;
          nv.sprite.height = updated.height;
        }
      }
      this.applyHighlightState();
      this.cullViewport();
    }
    this.fitToView();
  }

  public toggleFolderCollapse(folderPath: string): void {
    if (this.collapsedFolders.has(folderPath)) {
      this.collapsedFolders.delete(folderPath);
    } else {
      this.collapsedFolders.add(folderPath);
    }
    if (this.rawNodes.length === 0) {
      return;
    }
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    this.hoveredPath = null;
    this.renderScene();
  }

  private renderSections(): void {
    this.sectionLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    if (!this.layout) {
      return;
    }

    const labelStyle = new TextStyle({
      fontFamily: CODE_FONT,
      fontSize: 12.5,
      fontWeight: '500',
      letterSpacing: 0,
      fill: 0x85858b,
    });

    for (const s of this.layout.sections) {
      const g = new Graphics();
      if (s.style === 'zone') {
        const depth = s.depth ?? 0;
        const fillAlpha = Math.min(0.045, 0.014 + depth * 0.012);
        const strokeColor = depth === 0 ? 0x2c2c38 : depth === 1 ? 0x252530 : 0x202028;
        g.roundRect(s.x, s.y, s.width, s.height, Math.max(8, 14 - depth * 2));
        g.fill({ color: 0xffffff, alpha: fillAlpha });
        g.stroke({ color: strokeColor, width: depth === 0 ? 1.25 : 1 });
      } else {
        // Subtle column underline header for Flow mode (zero noisy boxes!)
        g.moveTo(s.x + 28, s.y + 30);
        g.lineTo(s.x + s.width - 28, s.y + 30);
        g.stroke({ color: 0x22222b, width: 1 });
      }
      this.sectionLayer.addChild(g);

      const label = new Text({
        text: `${s.label}  ·  ${s.count}`,
        style: labelStyle,
      });
      label.position.set(s.style === 'zone' ? s.x + 18 : s.x + 28, s.y + 11);
      this.sectionLayer.addChild(label);

      // Interactive collapse toggle button on Groups folder headers
      if (s.style === 'zone' && s.folderPath) {
        const btnSize = 22;
        const bx = s.x + s.width - btnSize - 14;
        const by = s.y + 10;
        const btn = new Graphics();
        btn.roundRect(0, 0, btnSize, btnSize, 5);
        btn.fill({ color: 0x232325, alpha: 0.9 });
        btn.stroke({ color: 0x3a3a42, width: 1 });
        btn.moveTo(6, btnSize / 2);
        btn.lineTo(btnSize - 6, btnSize / 2);
        btn.stroke({ color: 0xa1a1a6, width: 1.5 });
        btn.position.set(bx, by);
        btn.eventMode = 'static';
        btn.cursor = 'pointer';
        const fp = s.folderPath;
        btn.on('pointertap', (e) => {
          e.stopPropagation();
          this.toggleFolderCollapse(fp);
        });
        this.sectionLayer.addChild(btn);
      }
    }
  }

  public setShowEdges(show: boolean): void {
    this.edgeMode = show ? 'always' : 'off';
    this.showEdges = show;
    this.redrawEdges();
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
    const dir = target.data.file.directory ? `${target.data.file.directory} › ` : '';
    return `${modeLabel} › ${dir}${target.data.file.name}`;
  }

  public setEdgeMode(mode: EdgeMode): void {
    this.edgeMode = mode;
    this.showEdges = mode !== 'off';
    this.redrawEdges();
  }

  public exportCanvasAsPng(): string | null {
    if (!this.mounted) {
      return null;
    }
    try {
      const bg = this.theme === 'light' ? 0xf4f4f5 : 0x0f0f10;
      this.app.renderer.background.color = bg;
      this.app.renderer.background.alpha = 1;
      this.app.renderer.render(this.app.stage);
      const dataUrl = this.app.canvas.toDataURL('image/png');
      this.app.renderer.background.alpha = 0;
      this.app.renderer.render(this.app.stage);
      return dataUrl;
    } catch {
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
    return this.layout.nodes
      .filter((n) => this.matchesSearch(n.data))
      .map((n) => n.data.file.relativePath);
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
      case 'routes':
        return (this.routesByFile.get(node.file.relativePath)?.length ?? 0) > 0;
      case 'unused':
        return node.isUnreferenced;
      case 'none':
      default:
        return true;
    }
  }

  public getFilterMatchCount(): number {
    if (!this.layout) {
      return 0;
    }
    return this.layout.nodes.filter((n) => this.matchesActiveFilter(n.data)).length;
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
      MIN_ZOOM,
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
    const nextZoom = Math.max(MIN_ZOOM, Math.min(this.maxZoom, this.zoom * factor));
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
    this.tracedPaths = new Set(paths);
    this.traceMode = mode;
    this.focusedNeighborPath = null;
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
  }

  public setScrollCardWithoutShift(enabled: boolean): void {
    this.scrollCardWithoutShift = enabled;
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
    const srcView = this.nodeViewByPath.get(this.lspOverlay.sourcePath);
    const srcY = srcView && srcView.sourceLineToVisualRow.has(this.lspOverlay.sourceLine)
      ? Math.min(
          src.y + src.height - CARD_FOOTER_HEIGHT - 8,
          src.y + srcView.codeTop + CARD_PAD_Y + (srcView.sourceLineToVisualRow.get(this.lspOverlay.sourceLine)! + 0.5) * CARD_LINE_HEIGHT
        )
      : Math.min(
          src.y + src.height - CARD_FOOTER_HEIGHT - 8,
          src.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + (Math.min(this.lspOverlay.sourceLine, MAX_PREVIEW_LINES) - 0.5) * CARD_LINE_HEIGHT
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
            dst.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + (Math.min(link.targetLine, MAX_PREVIEW_LINES) - 0.5) * CARD_LINE_HEIGHT
          );
      const goingRight = dst.x + dst.width / 2 >= src.x + src.width / 2;
      const x1 = goingRight ? src.x + src.width : src.x;
      const x2 = goingRight ? dst.x : dst.x + dst.width;
      const curve = Math.max(60, Math.abs(x2 - x1) * 0.45);
      const cx1 = goingRight ? x1 + curve : x1 - curve;
      const cx2 = goingRight ? x2 - curve : x2 + curve;
      const color = link.kind === 'definition' ? 0x4cc38a : 0xa78bfa;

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
    this.tracedPaths.clear();
    this.applyHighlightState();
    this.redrawEdges();
    this.emitMinimap();
  }

  private reflowPreservingTextures(): void {
    if (this.rawNodes.length === 0) {
      return;
    }
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      this.layoutMode,
      this.collapsedFolders,
      this.currentFoldState()
    );
    this.renderSections();
    for (const nv of this.nodeViews) {
      const updated = this.layout.nodeByPath.get(nv.node.data.file.relativePath);
      if (updated) {
        nv.node = updated;
        nv.container.position.set(updated.x, updated.y);
        nv.sprite.width = updated.width;
        nv.sprite.height = updated.height;
      }
    }
    this.applyHighlightState();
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

  public markLiveEdit(
    relativePath: string,
    addedLines: number,
    removedLines: number,
    content?: string,
    changedLines: ChangedLine[] = []
  ): void {
    this.activePulses.set(relativePath, {
      kind: 'edit',
      addedLines,
      removedLines,
      startedAt: performance.now(),
      pulseDurationMs: PULSE_DURATION_MS,
    });

    if (changedLines.length > 0) {
      this.changedLinesByFile.set(relativePath, changedLines);
      const prevTimer = this.changedLineTimers.get(relativePath);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      this.changedLineTimers.set(
        relativePath,
        window.setTimeout(() => {
          this.changedLinesByFile.delete(relativePath);
          this.changedLineTimers.delete(relativePath);
          this.rebakeSingleNode(relativePath);
        }, 15000)
      );
    }

    if (content !== undefined) {
      const nv = this.nodeViewByPath.get(relativePath);
      if (nv) {
        const lines = content.split('\n');
        nv.node.data.file.lineCount = lines.length;
        nv.node.data.previewLines = lines.slice(0, 400).map((l) => {
          const expanded = l.replace(/\t/g, '  ');
          return expanded.length > 140 ? expanded.slice(0, 140) : expanded;
        });
        const newH = measureCardHeight(nv.node.data, this.currentFoldState());
        if (Math.abs(newH - nv.node.height) > 1 && this.layoutMode !== 'treemap') {
          this.reflowPreservingTextures();
        }
        this.rebakeSingleNode(relativePath);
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
    this.emitMinimap();
  }

  public setSelectedPath(relativePath: string | null): void {
    if (this.selectedPath === relativePath) {
      return;
    }
    this.selectedPath = relativePath;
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
    const affected = new Set<string>(this.diagnosticsByFile.keys());
    this.diagnosticsByFile.clear();
    for (const entry of entries) {
      this.diagnosticsByFile.set(entry.relativePath, entry);
      affected.add(entry.relativePath);
    }
    for (const path of affected) {
      this.rebakeSingleNode(path);
    }
    this.applyHighlightState();
    this.emitMinimap();
  }

  private rebakeSingleNode(relativePath: string): void {
    const nv = this.nodeViewByPath.get(relativePath);
    if (!nv || nv.node.isFolder) {
      return;
    }
    const target = this.desiredRasterScale(nv.node.width, nv.node.height);
    const isTreemap = this.layoutMode === 'treemap';
    const baked = isTreemap
      ? {
          texture: this.renderTreemapTileTexture(nv.node, target),
          codeTop: nv.node.height,
          visualRowLines: [] as number[],
          sourceLineToVisualRow: new Map<number, number>(),
        }
      : this.renderCardTexture(nv.node, target);
    const nextMacro = isTreemap ? baked.texture : this.renderMacroTileTexture(nv.node);
    const useMacro = !isTreemap && this.currentTier === 'MACRO';
    const oldTex = nv.texture;
    const oldMacro = nv.macroTexture;
    nv.sprite.texture = useMacro ? nextMacro : baked.texture;
    nv.sprite.width = nv.node.width;
    nv.sprite.height = nv.node.height;
    oldTex.destroy(true);
    if (oldMacro !== oldTex) {
      oldMacro.destroy(true);
    }
    nv.texture = baked.texture;
    nv.macroTexture = nextMacro;
    nv.rasterScale = target;
    nv.showingMacro = useMacro;
    nv.codeTop = baked.codeTop;
    nv.visualRowLines = baked.visualRowLines;
    nv.sourceLineToVisualRow = baked.sourceLineToVisualRow;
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

    const targetZoom = Math.max(
      MIN_ZOOM,
      Math.min(this.maxZoom, 2.2, Math.min(availW / node.width, availH / node.height))
    );
    const targetX = viewW / 2 - (node.x + node.width / 2) * targetZoom;
    const targetY = padTop + (availH - node.height * targetZoom) / 2 - node.y * targetZoom;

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

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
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
    const node = this.layout.nodeByPath.get(relativePath);
    if (!node) {
      return;
    }
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const targetZoom = Math.max(0.95, this.zoom);
    const targetX = viewW / 2 - (node.x + node.width / 2) * targetZoom;
    const targetY = viewH / 2 - (node.y + Math.min(node.height / 2, 220)) * targetZoom;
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
    const pad = 42;

    const availW = Math.max(100, viewW - pad * 2);
    const availH = Math.max(100, viewH - padTop - pad);
    const targetZoom = Math.max(
      MIN_ZOOM,
      Math.min(1.0, Math.min(availW / contentW, availH / contentH))
    );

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
        if (nv.showingMacro !== useMacro) {
          nv.sprite.texture = useMacro ? nv.macroTexture : nv.texture;
          nv.showingMacro = useMacro;
        }
      }
    }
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
    }, 85);
  }

  private desiredRasterScale(width: number, height: number): number {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const raw = dpr * Math.max(1, this.zoom);
    // Bucket into crisp steps (2x, 3x, 4x) and strictly cap texture size to 4096px
    const bucketed = raw <= 2.2 ? 2 : raw <= 3.2 ? 3 : 4;
    const maxScaleForTex = Math.min(4096 / Math.max(1, width), 4096 / Math.max(1, height));
    return Math.min(Math.max(1.5, bucketed), maxScaleForTex);
  }

  private refreshVisibleTextures(): void {
    if (!this.layout || !this.mounted) {
      return;
    }
    for (const nv of this.nodeViews) {
      if (!nv.container.visible || nv.showingMacro) {
        continue;
      }
      const target = this.desiredRasterScale(nv.node.width, nv.node.height);
      if (target > nv.rasterScale + 0.25 && !nv.node.isFolder && this.layoutMode !== 'treemap') {
        const baked = this.renderCardTexture(nv.node, target);
        nv.sprite.texture = baked.texture;
        nv.texture.destroy(true);
        nv.texture = baked.texture;
        nv.rasterScale = target;
        nv.codeTop = baked.codeTop;
        nv.visualRowLines = baked.visualRowLines;
        nv.sourceLineToVisualRow = baked.sourceLineToVisualRow;
      }
    }
  }

  private scheduleCull(): void {
    if (this.cullScheduled) {
      return;
    }
    this.cullScheduled = true;
    requestAnimationFrame(() => {
      this.cullScheduled = false;
      this.cullViewport();
    });
  }

  private cullViewport(): void {
    if (!this.layout || !this.mounted) {
      return;
    }
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const margin = 200 / Math.max(0.1, this.zoom);
    const minX = -this.world.position.x / this.zoom - margin;
    const minY = -this.world.position.y / this.zoom - margin;
    const maxX = (viewW - this.world.position.x) / this.zoom + margin;
    const maxY = (viewH - this.world.position.y) / this.zoom + margin;

    const gridStep = Math.max(12, Math.min(48, 24 * this.zoom));
    this.host.style.backgroundSize = `${gridStep}px ${gridStep}px`;
    this.host.style.backgroundPosition = `${this.world.position.x}px ${this.world.position.y}px`;

    this.shadowLayer.clear();
    for (const nv of this.nodeViews) {
      const n = nv.node;
      const visible =
        n.x + n.width >= minX && n.x <= maxX && n.y + n.height >= minY && n.y <= maxY;
      nv.container.visible = visible;
      if (visible) {
        this.shadowLayer.roundRect(n.x + 2, n.y + 8, n.width, n.height, CARD_RADIUS + 2);
        this.shadowLayer.fill({ color: 0x000000, alpha: 0.42 * nv.container.alpha });
      }
    }

    this.redrawEdges();
    this.emitMinimap();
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
    if (!this.layout) {
      return false;
    }
    if (path === anchor) {
      return true;
    }
    return this.layout.edges.some(
      (e) =>
        (e.source === anchor && e.target === path) ||
        (e.target === anchor && e.source === path)
    );
  }

  private renderScene(): void {
    for (const nv of this.nodeViews) {
      nv.texture.destroy(true);
      if (nv.macroTexture !== nv.texture) {
        nv.macroTexture.destroy(true);
      }
    }
    this.diffBadges.clear();
    this.nodeLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.shadowLayer.clear();
    this.edgeLayer.clear();
    this.nodeViews = [];
    this.nodeViewByPath.clear();

    if (!this.layout) {
      return;
    }

    for (const node of this.layout.nodes) {
      const view = this.createCodeCardView(node);
      this.nodeViews.push(view);
      this.nodeViewByPath.set(node.data.file.relativePath, view);
      this.nodeLayer.addChild(view.container);
    }

    this.renderSections();
    this.applyHighlightState();
    this.cullViewport();
  }

  private createCodeCardView(node: LayoutNode): NodeView {
    const { data, width, height } = node;
    const isFolder = node.isFolder === true;
    const isTreemap = !isFolder && this.layoutMode === 'treemap';
    const rasterScale = isFolder ? 2 : this.desiredRasterScale(width, height);
    const baked = isFolder
      ? {
          texture: this.renderCollapsedFolderTexture(node, rasterScale),
          codeTop: CARD_HEADER_HEIGHT,
          visualRowLines: [] as number[],
          sourceLineToVisualRow: new Map<number, number>(),
        }
      : isTreemap
        ? {
            texture: this.renderTreemapTileTexture(node, rasterScale),
            codeTop: height,
            visualRowLines: [] as number[],
            sourceLineToVisualRow: new Map<number, number>(),
          }
        : this.renderCardTexture(node, rasterScale);
    const macroTexture = isFolder || isTreemap ? baked.texture : this.renderMacroTileTexture(node);
    const showingMacro = !isFolder && !isTreemap && this.currentTier === 'MACRO';
    const sprite = new Sprite(showingMacro ? macroTexture : baked.texture);
    sprite.width = width;
    sprite.height = height;

    const border = new Graphics();
    const container = new Container();
    container.position.set(node.x, node.y);
    container.eventMode = 'static';
    container.cursor = 'pointer';
    container.addChild(sprite, border);

    const view: NodeView = {
      node,
      container,
      sprite,
      border,
      texture: baked.texture,
      macroTexture,
      rasterScale,
      showingMacro,
      codeTop: baked.codeTop,
      visualRowLines: baked.visualRowLines,
      sourceLineToVisualRow: baked.sourceLineToVisualRow,
    };
    this.drawBorder(view, false, false, false);

    // Also show grab cursor when hovering over card headers (draggable area)
    container.on('pointermove', (e) => {
      const local = e.getLocalPosition(container);
      container.cursor = !node.isFolder && local.y <= CARD_HEADER_HEIGHT ? 'grab' : 'pointer';
    });

    container.on('pointerover', () => {
      if (node.isFolder) {
        return;
      }
      this.hoveredPath = data.file.relativePath;
      const rect = this.getNodeScreenRect(data.file.relativePath);
      if (rect) {
        this.callbacks.onHoverFile?.(data.file.relativePath, rect);
      }
      this.applyHighlightState();
      this.redrawEdges();
    });
    container.on('pointermove', (e) => {
      if (this.isDragging || this.hoveredPath !== data.file.relativePath) {
        return;
      }
      const local = e.getLocalPosition(container);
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
        this.hoveredLine = nextLine;
        this.drawHoverLine(view, nextLine);
        this.redrawEdges();
      }
    });
    container.on('pointerout', () => {
      if (this.hoveredPath === data.file.relativePath) {
        this.hoveredPath = null;
        this.hoveredLine = null;
        this.hoverLineLayer.clear();
        this.callbacks.onHoverLeave?.();
        this.callbacks.onEdgePill?.(null);
        this.applyHighlightState();
        this.redrawEdges();
      }
    });
    container.on('pointerdown', (e) => {
      if (e.button !== 0 || node.isFolder) {
        return;
      }
      const local = e.getLocalPosition(container);
      if (local.y <= CARD_HEADER_HEIGHT) {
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
      } else if (!node.isFolder) {
        this.setSelectedPath(data.file.relativePath);
      }
    });

    container.on('rightclick', (e) => {
      if (node.isFolder) {
        return;
      }
      e.stopPropagation();
      this.setSelectedPath(data.file.relativePath);
      const nativeEv = e.nativeEvent as MouseEvent | undefined;
      this.callbacks.onContextMenu?.(
        data.file.relativePath,
        nativeEv?.clientX ?? e.global.x,
        nativeEv?.clientY ?? e.global.y
      );
    });

    return view;
  }

  private renderCollapsedFolderTexture(node: LayoutNode, dpr: number): Texture {
    const { width, height } = node;
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * dpr);
    offscreen.height = Math.round(height * dpr);
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(dpr, dpr);

    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    ctx.fillStyle = '#19191b';
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#232325';
    ctx.fillRect(0, 0, width, 44);
    ctx.strokeStyle = 'rgba(237, 237, 237, 0.08)';
    ctx.beginPath();
    ctx.moveTo(0, 44.5);
    ctx.lineTo(width, 44.5);
    ctx.stroke();

    // Clean flat folder glyph
    ctx.fillStyle = '#a1a1a6';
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
    ctx.fillStyle = '#ededed';
    ctx.font = '600 14px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.fillText(node.data.file.name, 46, 23);

    // Expand `+` hint badge on right
    const bx = width - 36;
    ctx.fillStyle = '#141415';
    roundRectPath(ctx, bx, 11, 22, 22, 5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(237, 237, 237, 0.14)';
    ctx.stroke();
    ctx.strokeStyle = '#ededed';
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
    const parts = [`${files} files`, `${lines} lines`];
    if (mod > 0) {
      parts.push(`${mod} modified`);
    }
    if (cyc > 0) {
      parts.push(`${cyc} cycle`);
    }
    ctx.fillStyle = '#a1a1a6';
    ctx.font = `400 12px ${CODE_FONT}`;
    ctx.fillText(parts.join('  ·  '), 16, 72);

    ctx.fillStyle = '#85858b';
    ctx.font = '400 11px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.fillText('Double-click to expand folder', 16, 98);

    ctx.restore();
    return Texture.from(offscreen);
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
  private renderTreemapTileTexture(node: LayoutNode, dpr: number): Texture {
    const { data, width, height } = node;
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * dpr);
    offscreen.height = Math.round(height * dpr);
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(dpr, dpr);

    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    const diag = this.diagnosticsByFile.get(data.file.relativePath);
    const hasErr = (diag?.errorCount ?? 0) > 0;
    const routes = this.routesByFile.get(data.file.relativePath) ?? [];
    const noteText = this.notesByFile.get(data.file.relativePath);
    const accentHex = `#${(ROLE_ACCENTS[data.file.category] ?? 0x52525b).toString(16).padStart(6, '0')}`;
    const tintHex = hasErr
      ? '#e5484d'
      : data.inCycle
        ? '#f43f5e'
        : this.heatmapMode && data.churnCount > 0
          ? data.churnCount >= 6
            ? '#ef4444'
            : data.churnCount >= 3
              ? '#f59e0b'
              : '#38bdf8'
          : accentHex;

    // Subtle dark-mode surface with soft role/status wash
    ctx.fillStyle = '#141416';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = tintHex;
    ctx.globalAlpha = this.heatmapMode && data.churnCount > 0 ? 0.16 : 0.08;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;

    // Crisp 3px top accent strip
    ctx.fillStyle = tintHex;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(0, 0, width, 3);
    ctx.globalAlpha = 1;

    const padX = 16;
    const padY = 14;
    const innerW = Math.max(40, width - padX * 2);
    const isTiny = height < 96 || width < 170;

    // Top row: language icon + role pill (right-aligned when space permits)
    const iconSize = isTiny ? 16 : width > 320 && height > 150 ? 28 : 22;
    drawLanguageIcon(ctx, data.file.language, padX, padY, iconSize);

    const roleText = ROLE_LABELS[data.file.category];
    ctx.font = `600 9.5px ${CODE_FONT}`;
    const roleW = ctx.measureText(roleText).width + 12;
    if (width >= 150) {
      const rx = width - padX - roleW;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
      roundRectPath(ctx, rx, padY + 1, roleW, 18, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#a1a1aa';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roleText, rx + roleW / 2, padY + 10);
    }

    // Center-top: bold filename + parent directory
    const titleY = padY + iconSize + (height > 150 ? 18 : 10);
    const titleSize = width > 380 && height > 200 ? 18 : width > 240 && height > 130 ? 15 : 13;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#f4f4f5';
    ctx.font = `600 ${titleSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    ctx.fillText(truncateCanvasText(ctx, data.file.name, innerW), padX, titleY);

    let cursorY = titleY + titleSize + 5;
    if (height >= 115) {
      ctx.fillStyle = '#85858b';
      ctx.font = `400 10.5px ${CODE_FONT}`;
      ctx.fillText(truncateCanvasTextStart(ctx, data.file.directory ? `${data.file.directory}/` : '/', innerW), padX, cursorY);
      cursorY += 18;
    }

    // Optional wrapped summary on roomy tiles
    if (data.summary && height >= 165 && width >= 220) {
      ctx.fillStyle = '#a1a1a6';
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
    }

    // Bottom row: line count + graph degree + health badges
    if (height >= 88) {
      const footY = height - 24;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `500 11px ${CODE_FONT}`;
      ctx.fillStyle = '#ededed';
      const linesLabel = `${data.file.lineCount}L`;
      ctx.fillText(linesLabel, padX, footY);
      const lw = ctx.measureText(linesLabel).width;

      ctx.fillStyle = '#71717a';
      ctx.font = `400 10px ${CODE_FONT}`;
      ctx.fillText(`  ←${data.incomingCount} ${data.outgoingCount}→`, padX + lw, footY);

      // Right-aligned compact status pills
      const pills: { label: string; color: string; bg: string }[] = [];
      if (hasErr) {
        pills.push({ label: `${diag!.errorCount} err`, color: '#f87171', bg: 'rgba(229,72,77,0.18)' });
      }
      if (data.inCycle) {
        pills.push({ label: 'Cycle', color: '#fb7185', bg: 'rgba(244,63,94,0.18)' });
      }
      if (data.isUnreferenced) {
        pills.push({ label: 'Unused', color: '#a1a1aa', bg: 'rgba(255,255,255,0.08)' });
      }
      if (routes.length > 0) {
        pills.push({ label: `${routes.length} route${routes.length > 1 ? 's' : ''}`, color: '#fbbf24', bg: 'rgba(217,119,6,0.18)' });
      }
      if (noteText) {
        pills.push({ label: 'Note', color: '#38bdf8', bg: 'rgba(56,189,248,0.16)' });
      }
      if (data.gitStatus) {
        pills.push({ label: data.gitStatus, color: '#4cc38a', bg: 'rgba(76,195,138,0.16)' });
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
    return Texture.from(offscreen);
  }

  private renderMacroTileTexture(node: LayoutNode): Texture {
    const { data, width, height } = node;
    // Macro tiles are only shown at zoom < 0.42, so rasterizing at 0.5x cuts GPU VRAM ~16x
    const dpr = 0.5;
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(64, Math.round(width * dpr));
    offscreen.height = Math.max(48, Math.round(height * dpr));
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(offscreen.width / Math.max(1, width), offscreen.height / Math.max(1, height));

    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    ctx.fillStyle = '#19191b';
    ctx.fillRect(0, 0, width, height);

    const accentHex = `#${(ROLE_ACCENTS[data.file.category] ?? 0x52525b).toString(16).padStart(6, '0')}`;
    ctx.fillStyle = accentHex;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(0, 0, width, 10);
    ctx.globalAlpha = 1;

    const centerY = height / 2;
    drawLanguageIcon(ctx, data.file.language, 24, Math.max(20, centerY - 46), 44);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fileName =
      data.file.name.length > 20 ? `${data.file.name.slice(0, 18)}…` : data.file.name;
    ctx.fillStyle = '#ededed';
    ctx.font = '600 32px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.fillText(fileName, 82, Math.max(36, centerY - 24));

    const parentDir = data.file.directory ? `${data.file.directory}/` : '/';
    const dirShort = parentDir.length > 34 ? `…${parentDir.slice(-32)}` : parentDir;
    ctx.fillStyle = '#85858b';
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
    ctx.fillStyle = '#a1a1a6';
    ctx.font = `500 17px ${CODE_FONT}`;
    ctx.fillText(metaParts.join('  ·  '), 82, Math.min(height - 22, Math.max(88, centerY + 46)));

    ctx.restore();
    return Texture.from(offscreen);
  }

  private renderCardTexture(
    node: LayoutNode,
    dpr: number
  ): {
    texture: Texture;
    codeTop: number;
    visualRowLines: number[];
    sourceLineToVisualRow: Map<number, number>;
  } {
    const { data, width, height } = node;
    const folded = this.isNodeFolded(data.file.relativePath);
    const isCompact = !folded && (width < 320 || height < 140);
    const isLight = this.theme === 'light';
    const visualRowLines: number[] = [];
    const sourceLineToVisualRow = new Map<number, number>();

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * dpr);
    offscreen.height = Math.round(height * dpr);
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(dpr, dpr);

    // Clip to rounded card frame
    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    // Body surface
    ctx.fillStyle = isLight ? '#ffffff' : '#141415';
    ctx.fillRect(0, 0, width, height);

    // Header surface
    ctx.fillStyle = isLight ? '#f4f4f5' : '#19191b';
    ctx.fillRect(0, 0, width, CARD_HEADER_HEIGHT);

    // Subtle top inner highlight sheen (physical elevation)
    ctx.strokeStyle = isLight ? 'rgba(24, 24, 27, 0.06)' : 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 0.5);
    ctx.lineTo(width, 0.5);
    ctx.stroke();

    // Header bottom divider
    ctx.strokeStyle = isLight ? '#e4e4e7' : '#22222a';
    ctx.beginPath();
    ctx.moveTo(0, CARD_HEADER_HEIGHT + 0.5);
    ctx.lineTo(width, CARD_HEADER_HEIGHT + 0.5);
    ctx.stroke();

    // Compact Treemap tile layout when box is narrow/short so pills never clip or overlap
    if (isCompact) {
      drawLanguageIcon(ctx, data.file.language, 10, 10, 20);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f4f4f5';
      ctx.font = '600 12px ui-sans-serif, system-ui, -apple-system, sans-serif';
      const maxTitleW = Math.max(40, width - 44);
      ctx.fillText(truncateCanvasText(ctx, data.file.name, maxTitleW), 36, 16);
      ctx.fillStyle = '#63636e';
      ctx.font = `400 9.5px ${CODE_FONT}`;
      ctx.fillText(truncateCanvasText(ctx, data.file.directory || '/', maxTitleW), 36, 30);

      const meta = `${ROLE_LABELS[data.file.category]} · ${data.file.lineCount}L · ←${data.incomingCount} ${data.outgoingCount}→`;
      ctx.fillStyle = '#a1a1a6';
      ctx.font = `500 10px ${CODE_FONT}`;
      ctx.fillText(truncateCanvasText(ctx, meta, Math.max(40, width - 20)), 12, Math.min(height - 16, CARD_HEADER_HEIGHT + 22));
      ctx.restore();
      return {
        texture: Texture.from(offscreen),
        codeTop: CARD_HEADER_HEIGHT,
        visualRowLines,
        sourceLineToVisualRow,
      };
    }

    // Header RIGHT: flow role, diagnostic, and note pills right-to-left using measured widths
    const noteText = this.notesByFile.get(data.file.relativePath);
    const diag = this.diagnosticsByFile.get(data.file.relativePath);
    const roleText = ROLE_LABELS[data.file.category];
    ctx.font = `700 8.5px ${CODE_FONT}`;
    const pillW = ctx.measureText(roleText).width + 12;
    let rightCursorX = width - 12;

    const pillX = rightCursorX - pillW;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    roundRectPath(ctx, pillX, 11, pillW, 18, 4);
    ctx.fill();
    ctx.strokeStyle = '#2d2d36';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#a1a1aa';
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
      ctx.fillStyle = isErr ? 'rgba(239, 68, 68, 0.16)' : 'rgba(245, 158, 11, 0.16)';
      roundRectPath(ctx, dx, 11, dw, 18, 4);
      ctx.fill();
      ctx.strokeStyle = isErr ? 'rgba(239, 68, 68, 0.45)' : 'rgba(245, 158, 11, 0.45)';
      ctx.stroke();
      ctx.fillStyle = isErr ? '#f87171' : '#fbbf24';
      ctx.textAlign = 'center';
      ctx.fillText(dLabel, dx + dw / 2, 20.5);
      rightCursorX = dx - 6;
    }

    if (noteText) {
      const nLabel = '●NOTE';
      ctx.font = `700 8.5px ${CODE_FONT}`;
      const nw = ctx.measureText(nLabel).width + 8;
      const nx = rightCursorX - nw;
      ctx.fillStyle = '#38bdf8';
      ctx.textAlign = 'center';
      ctx.fillText(nLabel, nx + nw / 2, 20.5);
      rightCursorX = nx - 6;
    }

    // Header LEFT: crisp vector language icon + filename truncated to available space
    drawLanguageIcon(ctx, data.file.language, 11, 9, 22);
    const maxNameW = Math.max(60, rightCursorX - 44);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isLight ? '#18181b' : '#f4f4f5';
    ctx.font = '600 12.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.fillText(truncateCanvasText(ctx, data.file.name, maxNameW), 41, 15.5);

    const parentDir = data.file.directory ? `${data.file.directory}/` : '/';
    ctx.fillStyle = '#63636e';
    ctx.font = `400 9.5px ${CODE_FONT}`;
    ctx.fillText(truncateCanvasTextStart(ctx, parentDir, maxNameW), 41, 29.5);

    const currentOffset = this.scrollOffsets.get(data.file.relativePath) ?? 0;
    // Only show summary strip when scrolled past line 1 so top JSDoc isn't duplicated right below itself
    const hasSummaryBand = !folded && currentOffset > 0 && Boolean(data.summary);
    const codeTop = CARD_HEADER_HEIGHT + (hasSummaryBand ? CARD_SUMMARY_HEIGHT : 0);
    if (hasSummaryBand && data.summary) {
      ctx.fillStyle = '#16161a';
      ctx.fillRect(0, CARD_HEADER_HEIGHT, width, CARD_SUMMARY_HEIGHT);
      ctx.strokeStyle = '#1f1f27';
      ctx.beginPath();
      ctx.moveTo(0, codeTop + 0.5);
      ctx.lineTo(width, codeTop + 0.5);
      ctx.stroke();
      ctx.fillStyle = '#85858b';
      ctx.font = '400 9.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateCanvasText(ctx, data.summary, width - 24), 12, CARD_HEADER_HEIGHT + CARD_SUMMARY_HEIGHT / 2 + 0.5);
    }

    // Gutter divider hairline
    const codeBottom = height - CARD_FOOTER_HEIGHT;
    ctx.strokeStyle = '#1b1b22';
    ctx.beginPath();
    ctx.moveTo(GUTTER_X + 0.5, codeTop);
    ctx.lineTo(GUTTER_X + 0.5, codeBottom);
    ctx.stroke();

    // Build line highlight maps (diagnostics, live AI diffs, routes, exported symbols)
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
    const changedByLine = new Map<number, 'added' | 'modified'>();
    for (const cl of this.changedLinesByFile.get(data.file.relativePath) ?? []) {
      changedByLine.set(cl.line, cl.kind);
    }

    // Code lines (or Outline Fold view)
    ctx.textBaseline = 'top';
    ctx.font = `400 10.3px ${CODE_FONT}`;
    const codeStartX = GUTTER_X + 10;
    const wrapChars = Math.max(24, Math.min(CARD_WRAP_CHARS, Math.floor((width - codeStartX - 14) / 6.2)));

    if (folded) {
      let row = 0;
      const maxRows = Math.floor((codeBottom - codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT);
      if (data.imports.length > 0 && row < maxRows) {
        const y = codeTop + CARD_PAD_Y + row * CARD_LINE_HEIGHT;
        visualRowLines.push(1);
        ctx.fillStyle = '#52525b';
        ctx.textAlign = 'right';
        ctx.fillText('···', GUTTER_X - 8, y);
        ctx.textAlign = 'left';
        const preview = data.imports.slice(0, 3).join(', ');
        ctx.fillStyle = '#71717a';
        ctx.fillText(
          truncateCanvasText(ctx, `${data.imports.length} imports (${preview}${data.imports.length > 3 ? ', …' : ''})`, width - codeStartX - 12),
          codeStartX,
          y
        );
        row++;
      }

      for (const sym of data.symbols) {
        if (row >= maxRows) {
          break;
        }
        const y = codeTop + CARD_PAD_Y + row * CARD_LINE_HEIGHT;
        visualRowLines.push(sym.startLine);
        if (!sourceLineToVisualRow.has(sym.startLine)) {
          sourceLineToVisualRow.set(sym.startLine, row);
        }
        const isRouteLine = routeLineSet.has(sym.startLine);
        if (isRouteLine) {
          ctx.fillStyle = 'rgba(217, 119, 6, 0.12)';
          ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
          ctx.fillStyle = '#d97706';
          ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
        }
        ctx.fillStyle = isRouteLine ? '#d97706' : '#52525b';
        ctx.textAlign = 'right';
        ctx.fillText(String(sym.startLine), GUTTER_X - 8, y);
        ctx.textAlign = 'left';
        const rawSig = (data.previewLines[sym.startLine - 1] ?? `${sym.kind} ${sym.name}`).trim();
        let x = codeStartX;
        for (const tok of tokenizeLine(rawSig, data.file.language, this.theme)) {
          if (x > width - 14) {
            break;
          }
          ctx.fillStyle = tok.color;
          ctx.fillText(tok.text, x, y);
          x += ctx.measureText(tok.text).width;
        }
        row++;
      }
    } else {
      const totalPreview = data.previewLines.length;
      // Compute total wrapped visual rows so cards with long wrapped lines stay fully scrollable
      const maxVisibleRows = Math.max(
        1,
        Math.floor((codeBottom - codeTop - CARD_PAD_Y) / CARD_LINE_HEIGHT)
      );
      const allWrappedRows: { lineNo: number; text: string; isFirst: boolean }[] = [];
      for (let i = 0; i < totalPreview; i++) {
        const lineNo = i + 1;
        const wrapped = wrapCodeLine(data.previewLines[i], wrapChars);
        for (let w = 0; w < wrapped.length; w++) {
          allWrappedRows.push({ lineNo, text: wrapped[w], isFirst: w === 0 });
        }
      }
      const totalVisualRows = allWrappedRows.length;
      const offset = Math.max(
        0,
        Math.min(
          this.scrollOffsets.get(data.file.relativePath) ?? 0,
          Math.max(0, totalVisualRows - maxVisibleRows)
        )
      );
      const visualRows = allWrappedRows.slice(offset, offset + maxVisibleRows);
      for (let r = 0; r < visualRows.length; r++) {
        const vr = visualRows[r];
        if (vr.isFirst && !sourceLineToVisualRow.has(vr.lineNo)) {
          sourceLineToVisualRow.set(vr.lineNo, r);
        }
        visualRowLines.push(vr.lineNo);
      }

      for (let r = 0; r < visualRows.length; r++) {
        const vr = visualRows[r];
        const lineNo = vr.lineNo;
        const y = codeTop + CARD_PAD_Y + r * CARD_LINE_HEIGHT;
        const diagSev = diagByLine.get(lineNo);
        const changedKind = changedByLine.get(lineNo);

        if (diagSev === 'error') {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
          ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
          ctx.fillStyle = '#ef4444';
          ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
        } else if (changedKind) {
          ctx.fillStyle =
            changedKind === 'added' ? 'rgba(16, 185, 129, 0.13)' : 'rgba(56, 189, 248, 0.12)';
          ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
          ctx.fillStyle = changedKind === 'added' ? '#10b981' : '#38bdf8';
          ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
        } else if (diagSev === 'warning') {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.1)';
          ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
        } else if (routeLineSet.has(lineNo)) {
          ctx.fillStyle = 'rgba(217, 119, 6, 0.12)';
          ctx.fillRect(0, y - 1.5, width, CARD_LINE_HEIGHT);
          ctx.fillStyle = '#d97706';
          ctx.fillRect(0, y - 1.5, 2.5, CARD_LINE_HEIGHT);
        } else if (exportLineSet.has(lineNo)) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
          ctx.fillRect(GUTTER_X + 1, y - 1.5, width - GUTTER_X - 1, CARD_LINE_HEIGHT);
        }

        // Line number on first visual row only (wrapped continuation rows stay clean)
        if (vr.isFirst) {
          ctx.fillStyle =
            diagSev === 'error'
              ? '#f87171'
              : changedKind === 'added'
                ? '#34d399'
                : routeLineSet.has(lineNo)
                  ? '#d97706'
                  : '#52525b';
          ctx.textAlign = 'right';
          ctx.fillText(String(lineNo), GUTTER_X - 8, y);
        }

        // Optional On-Card Symbol Outline ("Lenses") scope brackets
        if (this.showLenses) {
          const covering = data.symbols.filter(
            (s) => lineNo >= s.startLine && lineNo <= s.endLine
          );
          if (covering.length > 0) {
            const bracketColors = ['#38bdf8', '#4cc38a', '#e5a93b'];
            for (let b = 0; b < Math.min(3, covering.length); b++) {
              ctx.fillStyle = bracketColors[b];
              ctx.globalAlpha = 0.55;
              ctx.fillRect(GUTTER_X + 2 + b * 3, y - 1.5, 1.5, CARD_LINE_HEIGHT);
              ctx.globalAlpha = 1;
            }
          }
        }

        // Tokenized wrapped code segment
        ctx.textAlign = 'left';
        let x = codeStartX;
        for (const tok of tokenizeLine(vr.text, data.file.language, this.theme)) {
          ctx.fillStyle = tok.color;
          ctx.fillText(tok.text, x, y);
          x += ctx.measureText(tok.text).width;
        }
      }

      // Subtle bottom gradient fade + right-edge scrollbar thumb when wrapped rows exceed card height
      if (totalVisualRows > maxVisibleRows) {
        const fadeH = 26;
        const grad = ctx.createLinearGradient(0, codeBottom - fadeH, 0, codeBottom);
        grad.addColorStop(0, isLight ? 'rgba(255, 255, 255, 0)' : 'rgba(20, 20, 21, 0)');
        grad.addColorStop(1, isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(20, 20, 21, 0.92)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, codeBottom - fadeH, width, fadeH);

        const remaining = totalVisualRows - offset - maxVisibleRows;
        if (remaining > 0) {
          ctx.fillStyle = '#85858b';
          ctx.font = `500 9px ${CODE_FONT}`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`↓ ${remaining} more rows`, width - 12, codeBottom - 5);
        }

        const trackTop = codeTop + 6;
        const trackH = codeBottom - codeTop - 12;
        const thumbH = Math.max(20, (maxVisibleRows / totalVisualRows) * trackH);
        const maxOffset = Math.max(1, totalVisualRows - maxVisibleRows);
        const thumbY = trackTop + (offset / maxOffset) * (trackH - thumbH);
        ctx.fillStyle = this.hoveredPath === data.file.relativePath
          ? isLight ? 'rgba(24, 24, 27, 0.34)' : 'rgba(237, 237, 237, 0.34)'
          : isLight ? 'rgba(24, 24, 27, 0.16)' : 'rgba(255, 255, 255, 0.18)';
        roundRectPath(ctx, width - 6, thumbY, 3, thumbH, 1.5);
        ctx.fill();
      }
    }

    // Footer bar (graphite ramp)
    const footerY = height - CARD_FOOTER_HEIGHT;
    ctx.fillStyle = '#19191b';
    ctx.fillRect(0, footerY, width, CARD_FOOTER_HEIGHT);
    ctx.strokeStyle = '#1f1f27';
    ctx.beginPath();
    ctx.moveTo(0, footerY + 0.5);
    ctx.lineTo(width, footerY + 0.5);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `500 9.5px ${CODE_FONT}`;
    ctx.fillStyle = '#71717a';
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

    // Footer RIGHT: route endpoint pill if defined in this file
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
      ctx.fillStyle = 'rgba(217, 119, 6, 0.14)';
      roundRectPath(ctx, rx, footerY + 5, rw, 16, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(217, 119, 6, 0.4)';
      ctx.stroke();
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'center';
      ctx.fillText(short, rx + rw / 2, footerY + CARD_FOOTER_HEIGHT / 2 + 0.5);
    }

    ctx.restore();

    return {
      texture: Texture.from(offscreen),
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
    const y = view.node.y + view.codeTop + CARD_PAD_Y + visualIdx * CARD_LINE_HEIGHT - 1.5;
    this.hoverLineLayer.rect(
      view.node.x + GUTTER_X + 1,
      y,
      view.node.width - GUTTER_X - 2,
      CARD_LINE_HEIGHT
    );
    this.hoverLineLayer.fill({ color: 0xffffff, alpha: 0.055 });
  }

  private drawBorder(
    view: NodeView,
    active: boolean,
    dimmed: boolean,
    inTrace: boolean
  ): void {
    const { node, border } = view;
    const diag = this.diagnosticsByFile.get(node.data.file.relativePath);
    const hasError = (diag?.errorCount ?? 0) > 0;
    const isSelected = this.selectedPath === node.data.file.relativePath;
    const accent = ROLE_ACCENTS[node.data.file.category] ?? 0x52525b;
    const traceColor = this.traceMode === 'blast' ? 0xfb923c : 0x38bdf8;
    const churn = node.data.churnCount;
    const heatColor =
      churn >= 6 ? 0xef4444 : churn >= 3 ? 0xf59e0b : churn >= 1 ? 0x38bdf8 : 0x26262e;

    border.clear();
    // Subtle resting role accent top strip so architectural layers scan effortlessly
    border.moveTo(CARD_RADIUS, 0.75);
    border.lineTo(node.width - CARD_RADIUS, 0.75);
    border.stroke({ color: accent, width: 1.6, alpha: dimmed ? 0.12 : 0.45 });

    border.roundRect(0, 0, node.width, node.height, CARD_RADIUS);
    border.stroke({
      color: isSelected
        ? 0xe4e4e7
        : inTrace
          ? traceColor
          : hasError
            ? 0xef4444
            : this.heatmapMode
              ? heatColor
              : node.data.inCycle
                ? 0xf43f5e
                : active
                  ? accent
                  : 0x2a2a33,
      width: isSelected || inTrace ? 1.85 : hasError || node.data.inCycle ? 1.4 : active || this.heatmapMode ? 1.35 : 1,
      alpha: isSelected || inTrace ? 0.96 : hasError ? 0.8 : active || this.heatmapMode ? 0.85 : 1,
    });
    view.container.alpha = dimmed ? 0.18 : 1;
  }

  private applyHighlightState(): void {
    const hasTrace = this.tracedPaths.size > 0;
    const anchor = this.focusedNeighborPath ?? this.hoveredPath;
    const hasSearch = this.searchQuery.length > 0;
    const hasFilter = this.activeFilter !== 'none' || this.languageFilter !== null;

    for (const view of this.nodeViews) {
      const path = view.node.data.file.relativePath;
      // Search always gives visible feedback even when trace/filter/hover is active
      if (hasSearch) {
        const match = this.matchesSearch(view.node.data);
        this.drawBorder(view, match, !match, false);
      } else if (hasTrace) {
        const inTrace = this.tracedPaths.has(path);
        this.drawBorder(view, inTrace, !inTrace, inTrace);
      } else if (hasFilter) {
        const matched = this.matchesActiveFilter(view.node.data);
        this.drawBorder(view, matched, !matched, false);
      } else if (anchor) {
        const connected = this.isConnectedTo(anchor, path);
        this.drawBorder(view, connected, !connected, false);
      } else {
        this.drawBorder(view, false, false, false);
      }
    }
  }

  private edgeEndpoints(edge: GraphEdge, src: LayoutNode, dst: LayoutNode) {
    const srcView = this.nodeViewByPath.get(src.data.file.relativePath);
    let srcY: number;
    if (srcView && srcView.sourceLineToVisualRow.has(edge.line || 1)) {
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
      const clampedLine = Math.max(1, Math.min(visualLine, MAX_PREVIEW_LINES));
      srcY = Math.min(
        src.y + src.height - CARD_FOOTER_HEIGHT - 8,
        src.y + codeTop + CARD_PAD_Y + (clampedLine - 0.5) * CARD_LINE_HEIGHT
      );
    }
    const dstY = dst.y + CARD_HEADER_HEIGHT / 2;

    const srcCenterX = src.x + src.width / 2;
    const dstCenterX = dst.x + dst.width / 2;
    const sameColumn =
      this.layoutMode === 'flow' &&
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

  private redrawEdges(): void {
    this.edgeLayer.clear();
    this.activeEdgeLayer.clear();
    this.redrawLspEdges();
    if (!this.layout) {
      this.callbacks.onEdgePill?.(null);
      return;
    }

    const hasTrace = this.tracedPaths.size > 0;
    const anchor = this.focusedNeighborPath ?? this.hoveredPath ?? this.selectedPath;
    // In Map (Treemap) view, keep tiles clean by only showing edges when hovering, selecting, or tracing
    const focusOnly = (this.edgeMode === 'focus' || this.layoutMode === 'treemap') && !hasTrace;
    const totalEdges = this.layout.edges.length;
    const baseOpacity =
      totalEdges <= 40 ? 0.48 : totalEdges <= 100 ? 0.34 : totalEdges <= 180 ? 0.24 : 0.16;

    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const margin = 220 / Math.max(0.1, this.zoom);
    const viewMinX = -this.world.position.x / this.zoom - margin;
    const viewMinY = -this.world.position.y / this.zoom - margin;
    const viewMaxX = (viewW - this.world.position.x) / this.zoom + margin;
    const viewMaxY = (viewH - this.world.position.y) / this.zoom + margin;
    let matchedPill: EdgePillInfo | null = null;

    // Hoist loop-invariant check out of edge loop (fixes O(E²) -> O(E))
    const isolateSingleLine =
      this.showEdges &&
      !hasTrace &&
      this.hoveredPath !== null &&
      this.hoveredLine !== null &&
      this.layout.edges.some(
        (e) => e.source === this.hoveredPath && e.line === this.hoveredLine
      );

    if (this.showEdges) {
      for (const edge of this.layout.edges) {
        const src = this.layout.nodeByPath.get(edge.source);
        const dst = this.layout.nodeByPath.get(edge.target);
        if (!src || !dst) {
          continue;
        }

        const isRoute = edge.kind === 'routeCall';
        const inTrace =
          hasTrace && this.tracedPaths.has(edge.source) && this.tracedPaths.has(edge.target);

        if (!inTrace) {
          // Cull by edge bounding box so wires crossing the viewport stay visible
          const boxMinX = Math.min(src.x, dst.x);
          const boxMaxX = Math.max(src.x + src.width, dst.x + dst.width);
          const boxMinY = Math.min(src.y, dst.y);
          const boxMaxY = Math.max(src.y + src.height, dst.y + dst.height);
          if (boxMaxX < viewMinX || boxMinX > viewMaxX || boxMaxY < viewMinY || boxMinY > viewMaxY) {
            continue;
          }
        }

        const isAnchorActive =
          !hasTrace && anchor !== null && (edge.source === anchor || edge.target === anchor);
        if (focusOnly && !isAnchorActive) {
          continue;
        }
        const lineMatch =
          !hasTrace &&
          this.hoveredPath !== null &&
          this.hoveredLine !== null &&
          edge.source === this.hoveredPath &&
          edge.line === this.hoveredLine;

        let color = edge.isCycleEdge
          ? 0xf43f5e
          : edge.isBackwardsEdge
            ? 0xe07a47
            : isRoute
              ? 0xd97706
              : 0x52525b;
        let alpha = edge.isCycleEdge
          ? Math.max(0.55, baseOpacity + 0.25)
          : edge.isBackwardsEdge
            ? Math.max(0.52, baseOpacity + 0.22)
            : isRoute
              ? Math.max(0.48, baseOpacity + 0.16)
              : baseOpacity;
        let width = edge.isCycleEdge || edge.isBackwardsEdge ? 1.7 : isRoute ? 1.5 : 1.05;

        if (hasTrace) {
          if (inTrace) {
            color =
              this.traceMode === 'blast' ? 0xfb7185 : isRoute ? 0xfbbf24 : 0x38bdf8;
            alpha = 0.95;
            width = isRoute ? 2.4 : 1.9;
          } else {
            alpha = 0.08;
          }
        } else if (isolateSingleLine) {
          if (lineMatch) {
            color = isRoute ? 0xfbbf24 : 0x38bdf8;
            alpha = 1;
            width = 2.4;
          } else {
            alpha = 0.08;
          }
        } else if (anchor !== null) {
          if (isAnchorActive) {
            // Direction-coded hover edges: violet for incoming callers, cyan for outgoing dependencies
            color = isRoute
              ? 0xfbbf24
              : edge.target === anchor
                ? 0xa78bfa
                : 0x38bdf8;
            alpha = 0.95;
            width = 1.65;
          } else {
            alpha = 0.08;
          }
        }

        const ep = this.edgeEndpoints(edge, src, dst);
        const isElevated = inTrace || lineMatch || isAnchorActive;
        const targetLayer = isElevated ? this.activeEdgeLayer : this.edgeLayer;

        targetLayer.moveTo(ep.x1, ep.y1);
        targetLayer.bezierCurveTo(ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
        targetLayer.stroke({ color, width, alpha });

        targetLayer.circle(ep.x1, ep.y1, 2.5);
        targetLayer.fill({ color: 0x141419, alpha });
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

        if (lineMatch) {
          const mid = evalCubicBezier(0.5, ep.x1, ep.y1, ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
          matchedPill = {
            label: edge.label,
            x: mid.x * this.zoom + this.world.position.x,
            y: mid.y * this.zoom + this.world.position.y,
            isRoute,
          };
        }
      }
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
          isRoute: lineDiag.severity === 'warning',
        };
      }
    }

    this.callbacks.onEdgePill?.(matchedPill);
  }

  private tickPulses(): void {
    const hasTraceAnim = this.tracedPaths.size > 0 && this.showEdges;
    if (!this.layout || (!hasTraceAnim && this.activePulses.size === 0)) {
      if (this.pulseLayerDirty) {
        this.pulseLayer.clear();
        this.pulseLayerDirty = false;
      }
      return;
    }
    this.pulseLayerDirty = true;
    this.pulseLayer.clear();

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (this.tracedPaths.size > 0 && this.showEdges && !reducedMotion) {
      this.flowPhase = (this.flowPhase + 0.00068 * Math.min(50, this.app.ticker.deltaMS)) % 1;
      for (const edge of this.layout.edges) {
        if (!this.tracedPaths.has(edge.source) || !this.tracedPaths.has(edge.target)) {
          continue;
        }
        const src = this.layout.nodeByPath.get(edge.source);
        const dst = this.layout.nodeByPath.get(edge.target);
        if (!src || !dst) {
          continue;
        }
        const ep = this.edgeEndpoints(edge, src, dst);
        const isBlast = this.traceMode === 'blast';
        const color = isBlast ? 0xfb923c : edge.kind === 'routeCall' ? 0xfbbf24 : 0x38bdf8;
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
            ? 0xef4444
            : 0xfbbf24
          : 0x10b981;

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
            ? 0xf87171
            : 0xfbbf24
          : 0x34d399;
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
            let totalVisualRows = 0;
            for (const line of nv.node.data.previewLines) {
              totalVisualRows += wrapCodeLine(line, wrapChars).length;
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
                  this.rebakeSingleNode(this.hoveredPath);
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

        // Trackpad two-finger pan vs pinch-to-zoom heuristic
        const isTrackpadPan =
          !e.ctrlKey &&
          (this.navMode === 'trackpad' ||
            (this.navMode === 'auto' && Math.abs(e.deltaX) > 0));
        if (isTrackpadPan) {
          this.world.position.set(
            this.world.position.x - e.deltaX,
            this.world.position.y - e.deltaY
          );
          this.callbacks.onHoverLeave?.();
          this.scheduleCull();
          return;
        }

        const rect = canvas.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;

        const worldBeforeX = (cursorX - this.world.position.x) / this.zoom;
        const worldBeforeY = (cursorY - this.world.position.y) / this.zoom;

        // Smooth proportional exponential zoom (gentle on trackpads and mice)
        const clampedDelta = Math.max(-100, Math.min(100, e.deltaY));
        const sensitivity = e.ctrlKey ? 0.006 : 0.0016;
        const factor = Math.exp(-clampedDelta * sensitivity);
        const nextZoom = Math.max(MIN_ZOOM, Math.min(this.maxZoom, this.zoom * factor));

        this.zoom = nextZoom;
        this.world.scale.set(this.zoom);
        this.world.position.set(
          cursorX - worldBeforeX * this.zoom,
          cursorY - worldBeforeY * this.zoom
        );
        this.updateLodTier();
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
        const n = this.draggingNode.view.node;
        n.x = this.draggingNode.origX + screenDx / this.zoom;
        n.y = this.draggingNode.origY + screenDy / this.zoom;
        this.draggingNode.view.container.position.set(n.x, n.y);
        this.scheduleCull();
        return;
      }
      if (!pointerDown) {
        return;
      }
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      movedDistance = Math.hypot(dx, dy);
      if (movedDistance > 4) {
        this.isDragging = true;
        this.cancelCameraAnimation();
        this.savedCamera = null;
        this.callbacks.onHoverLeave?.();
      }
      this.world.position.set(this.worldStartX + dx, this.worldStartY + dy);
      this.scheduleCull();
    };

    const onUp = () => {
      const wasBackgroundClick = pointerDown && movedDistance <= 4 && !this.draggingNode;
      pointerDown = false;
      canvas.style.cursor = 'grab';
      if (this.draggingNode) {
        const moved = this.draggingNode.moved;
        if (moved) {
          this.movedCards = true;
          this.recomputeLayoutBounds();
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
      canvas.style.cursor = 'grab';
    };

    this.onWindowPointerMove = onMove;
    this.onWindowPointerUp = onUp;
    this.onWindowBlur = onBlur;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onBlur);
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
