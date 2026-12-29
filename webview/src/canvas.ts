import { Application, Container, Graphics, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import {
  CARD_FOOTER_HEIGHT,
  CARD_HEADER_HEIGHT,
  CARD_LINE_HEIGHT,
  CARD_PAD_Y,
  MAX_PREVIEW_LINES,
  computeGraphLayout,
  wrapCodeLine,
  type CanvasLayout,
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
  private activePulses = new Map<string, ActivePulse>();
  private diffBadges = new Map<string, Text>();

  private zoom = 1;
  private currentTier: ZoomTier = 'MESO';
  private showEdges = true;
  private hoveredPath: string | null = null;
  private hoveredLine: number | null = null;
  private selectedPath: string | null = null;
  private lastTapAt = 0;
  private lastTapPath: string | null = null;
  private focusedNeighborPath: string | null = null;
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

  public setGraph(nodes: GraphNode[], edges: GraphEdge[], routes: HttpEndpoint[] = []): void {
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
    this.layout = computeGraphLayout(nodes, edges, this.layoutMode);
    this.hoveredPath = null;
    this.focusedNeighborPath = null;
    this.renderScene();
    this.fitToView();
  }

  public setLayoutMode(mode: LayoutMode): void {
    if (this.layoutMode === mode) {
      return;
    }
    this.layoutMode = mode;
    if (this.rawNodes.length === 0) {
      return;
    }
    this.layout = computeGraphLayout(
      this.rawNodes,
      this.rawEdges,
      mode,
      this.collapsedFolders
    );
    this.hoverLineLayer.clear();
    this.hoveredLine = null;
    if (this.collapsedFolders.size > 0) {
      this.renderScene();
    } else {
      this.renderSections();
      for (const nv of this.nodeViews) {
        const updated = this.layout.nodeByPath.get(nv.node.data.file.relativePath);
        if (updated) {
          nv.node = updated;
          nv.container.position.set(updated.x, updated.y);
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
      this.collapsedFolders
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
    this.showEdges = show;
    this.redrawEdges();
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
    this.applyHighlightState();
    this.redrawEdges();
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
    for (const nv of this.nodeViews) {
      const d = nv.node.data;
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

  public setChangedOnly(enabled: boolean): void {
    this.activeFilter = enabled ? 'changed' : 'none';
    this.applyHighlightState();
    this.redrawEdges();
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
    this.world.position.set(this.world.position.x + dx, this.world.position.y + dy);
    this.scheduleCull();
    this.emitMinimap();
  }

  public selectNextNode(delta: number): string | null {
    if (!this.layout || this.layout.nodes.length === 0) {
      return null;
    }
    const list = this.layout.nodes.filter((n) => this.matchesActiveFilter(n.data));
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
    this.heatmapMode = enabled;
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
    const srcY = Math.min(
      src.y + src.height - CARD_FOOTER_HEIGHT - 8,
      src.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + (Math.min(this.lspOverlay.sourceLine, MAX_PREVIEW_LINES) - 0.5) * CARD_LINE_HEIGHT
    );

    for (const link of this.lspOverlay.links) {
      const dst = this.layout.nodeByPath.get(link.targetPath);
      if (!dst || link.targetPath === this.lspOverlay.sourcePath) {
        continue;
      }
      const dstY = Math.min(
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

  public toggleFoldNode(relativePath: string): boolean {
    if (this.foldedPaths.has(relativePath)) {
      this.foldedPaths.delete(relativePath);
    } else {
      this.foldedPaths.add(relativePath);
    }
    this.rebakeSingleNode(relativePath);
    return this.foldedPaths.has(relativePath);
  }

  public setGlobalFold(folded: boolean): void {
    this.globalFold = folded;
    if (!folded) {
      this.foldedPaths.clear();
    }
    for (const nv of this.nodeViews) {
      this.rebakeSingleNode(nv.node.data.file.relativePath);
    }
  }

  public navigateToWorld(worldX: number, worldY: number): void {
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
      const nv = this.nodeViews.find((v) => v.node.data.file.relativePath === relativePath);
      if (nv) {
        const lines = content.split('\n');
        nv.node.data.file.lineCount = lines.length;
        nv.node.data.previewLines = lines.slice(0, 400).map((l) => {
          const expanded = l.replace(/\t/g, '  ');
          return expanded.length > 140 ? expanded.slice(0, 140) : expanded;
        });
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
    const nv = this.nodeViews.find((v) => v.node.data.file.relativePath === relativePath);
    if (!nv) {
      return;
    }
    const target = this.desiredRasterScale(nv.node.width, nv.node.height);
    const nextTex = this.renderCardTexture(nv.node, target);
    const nextMacro = this.renderMacroTileTexture(nv.node);
    const useMacro = this.currentTier === 'MACRO';
    nv.sprite.texture = useMacro ? nextMacro : nextTex;
    nv.texture.destroy(true);
    nv.macroTexture.destroy(true);
    nv.texture = nextTex;
    nv.macroTexture = nextMacro;
    nv.rasterScale = target;
    nv.showingMacro = useMacro;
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
      Math.min(2.2, Math.min(availW / node.width, availH / node.height))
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
    // Bucket into crisp steps (2x, 3x, 4x) and cap texture size to 4096px
    const bucketed = raw <= 2.2 ? 2 : raw <= 3.2 ? 3 : 4;
    const maxScaleForTex = Math.min(4096 / width, 4096 / height);
    return Math.max(1.5, Math.min(bucketed, maxScaleForTex));
  }

  private refreshVisibleTextures(): void {
    if (!this.layout || !this.mounted) {
      return;
    }
    for (const nv of this.nodeViews) {
      if (!nv.container.visible) {
        continue;
      }
      const target = this.desiredRasterScale(nv.node.width, nv.node.height);
      if (target > nv.rasterScale + 0.25) {
        const nextTex = this.renderCardTexture(nv.node, target);
        nv.sprite.texture = nextTex;
        nv.texture.destroy(true);
        nv.texture = nextTex;
        nv.rasterScale = target;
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

    if (!this.layout) {
      return;
    }

    for (const node of this.layout.nodes) {
      const view = this.createCodeCardView(node);
      this.nodeViews.push(view);
      this.nodeLayer.addChild(view.container);
    }

    this.renderSections();
    this.applyHighlightState();
    this.cullViewport();
  }

  private createCodeCardView(node: LayoutNode): NodeView {
    const { data, width, height } = node;
    const isFolder = node.isFolder === true;
    const rasterScale = isFolder ? 2 : this.desiredRasterScale(width, height);
    const texture = isFolder
      ? this.renderCollapsedFolderTexture(node, rasterScale)
      : this.renderCardTexture(node, rasterScale);
    const macroTexture = isFolder ? texture : this.renderMacroTileTexture(node);
    const showingMacro = !isFolder && this.currentTier === 'MACRO';
    const sprite = new Sprite(showingMacro ? macroTexture : texture);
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
      texture,
      macroTexture,
      rasterScale,
      showingMacro,
    };
    this.drawBorder(view, false, false, false);

    container.on('pointerover', () => {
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
      if (local.y > CARD_HEADER_HEIGHT + CARD_PAD_Y && local.y < height - CARD_FOOTER_HEIGHT) {
        const idx = Math.floor((local.y - CARD_HEADER_HEIGHT - CARD_PAD_Y) / CARD_LINE_HEIGHT);
        const offset = this.isNodeFolded(data.file.relativePath)
          ? 0
          : (this.scrollOffsets.get(data.file.relativePath) ?? 0);
        if (idx >= 0 && idx < Math.min(data.previewLines.length - offset, MAX_PREVIEW_LINES)) {
          nextLine = offset + idx + 1;
        }
      }
      if (nextLine !== this.hoveredLine) {
        this.hoveredLine = nextLine;
        this.drawHoverLine(view.node, nextLine);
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
      if (e.button !== 0) {
        return;
      }
      const local = e.getLocalPosition(container);
      if (local.y <= CARD_HEADER_HEIGHT) {
        e.stopPropagation();
        this.hoverLineLayer.clear();
        this.hoveredLine = null;
        this.draggingNode = {
          view,
          startClientX: e.global.x,
          startClientY: e.global.y,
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
      let line: number | undefined;
      if (local.y > CARD_HEADER_HEIGHT + CARD_PAD_Y && local.y < height - CARD_FOOTER_HEIGHT) {
        const idx = Math.floor((local.y - CARD_HEADER_HEIGHT - CARD_PAD_Y) / CARD_LINE_HEIGHT);
        if (this.isNodeFolded(data.file.relativePath)) {
          const symOffset = data.imports.length > 0 ? 1 : 0;
          const symIdx = idx - symOffset;
          if (symIdx >= 0 && symIdx < data.symbols.length) {
            line = data.symbols[symIdx].startLine;
          }
        } else {
          const offset = this.scrollOffsets.get(data.file.relativePath) ?? 0;
          if (idx >= 0 && idx < MAX_PREVIEW_LINES) {
            line = offset + idx + 1;
          }
        }
      }
      const now = performance.now();
      const isDoubleTap =
        this.lastTapPath === data.file.relativePath && now - this.lastTapAt < 340;
      this.lastTapAt = now;
      this.lastTapPath = data.file.relativePath;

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
      e.stopPropagation();
      this.setSelectedPath(data.file.relativePath);
      this.callbacks.onContextMenu?.(data.file.relativePath, e.global.x, e.global.y);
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
  private renderMacroTileTexture(node: LayoutNode): Texture {
    const { data, width, height } = node;
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext('2d')!;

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

  private renderCardTexture(node: LayoutNode, dpr: number): Texture {
    const { data, width, height } = node;

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * dpr);
    offscreen.height = Math.round(height * dpr);
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(dpr, dpr);

    // Clip to rounded card frame
    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    // Body surface (graphite ramp)
    ctx.fillStyle = '#141415';
    ctx.fillRect(0, 0, width, height);

    // Header surface
    ctx.fillStyle = '#19191b';
    ctx.fillRect(0, 0, width, CARD_HEADER_HEIGHT);

    // Subtle top inner highlight sheen (physical elevation)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 0.5);
    ctx.lineTo(width, 0.5);
    ctx.stroke();

    // Header bottom divider
    ctx.strokeStyle = '#22222a';
    ctx.beginPath();
    ctx.moveTo(0, CARD_HEADER_HEIGHT + 0.5);
    ctx.lineTo(width, CARD_HEADER_HEIGHT + 0.5);
    ctx.stroke();

    // Header LEFT: crisp vector language icon + filename + muted parent directory
    drawLanguageIcon(ctx, data.file.language, 11, 9, 22);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fileName =
      data.file.name.length > 28 ? `${data.file.name.slice(0, 26)}…` : data.file.name;
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '600 12.5px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.fillText(fileName, 41, 15.5);

    const parentDir = data.file.directory ? `${data.file.directory}/` : '/';
    const dirDisplay = parentDir.length > 44 ? `…${parentDir.slice(-42)}` : parentDir;
    ctx.fillStyle = '#63636e';
    ctx.font = `400 9.5px ${CODE_FONT}`;
    ctx.fillText(dirDisplay, 41, 29.5);

    // Header RIGHT: understated role micro-pill + optional diagnostic badge
    const noteText = this.notesByFile.get(data.file.relativePath);
    const diag = this.diagnosticsByFile.get(data.file.relativePath);
    const roleText = ROLE_LABELS[data.file.category];
    ctx.font = `700 8.5px ${CODE_FONT}`;
    const pillW = ctx.measureText(roleText).width + 12;
    const pillX = width - pillW - 12;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    roundRectPath(ctx, pillX, 11, pillW, 18, 4);
    ctx.fill();
    ctx.strokeStyle = '#2d2d36';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#a1a1aa';
    ctx.textAlign = 'center';
    ctx.fillText(roleText, pillX + pillW / 2, 20.5);

    if (diag && (diag.errorCount > 0 || diag.warningCount > 0)) {
      const isErr = diag.errorCount > 0;
      const dLabel = isErr ? `● ${diag.errorCount}` : `● ${diag.warningCount}`;
      ctx.font = `700 8.5px ${CODE_FONT}`;
      const dw = ctx.measureText(dLabel).width + 10;
      const dx = pillX - dw - 6;
      ctx.fillStyle = isErr ? 'rgba(239, 68, 68, 0.16)' : 'rgba(245, 158, 11, 0.16)';
      roundRectPath(ctx, dx, 11, dw, 18, 4);
      ctx.fill();
      ctx.strokeStyle = isErr ? 'rgba(239, 68, 68, 0.45)' : 'rgba(245, 158, 11, 0.45)';
      ctx.stroke();
      ctx.fillStyle = isErr ? '#f87171' : '#fbbf24';
      ctx.textAlign = 'center';
      ctx.fillText(dLabel, dx + dw / 2, 20.5);
    }

    if (noteText) {
      ctx.fillStyle = '#38bdf8';
      ctx.font = `700 8.5px ${CODE_FONT}`;
      ctx.textAlign = 'right';
      ctx.fillText('●NOTE', pillX - (diag ? 46 : 8), 20.5);
    }

    if (data.summary) {
      ctx.fillStyle = '#85858b';
      ctx.font = '400 9px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(data.summary.slice(0, 58), 12, CARD_HEADER_HEIGHT + 5.5);
    }

    // Gutter divider hairline
    const codeTop = CARD_HEADER_HEIGHT;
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
    const isPython = data.file.language === 'python';
    void isPython;
    const folded = this.isNodeFolded(data.file.relativePath);
    const codeStartX = GUTTER_X + 10;

    if (folded) {
      let row = 0;
      const maxRows = Math.floor((codeBottom - CARD_HEADER_HEIGHT - CARD_PAD_Y) / CARD_LINE_HEIGHT);
      if (data.imports.length > 0 && row < maxRows) {
        const y = CARD_HEADER_HEIGHT + CARD_PAD_Y + row * CARD_LINE_HEIGHT;
        ctx.fillStyle = '#52525b';
        ctx.textAlign = 'right';
        ctx.fillText('···', GUTTER_X - 8, y);
        ctx.textAlign = 'left';
        const preview = data.imports.slice(0, 3).join(', ');
        ctx.fillStyle = '#71717a';
        ctx.fillText(`${data.imports.length} imports (${preview}${data.imports.length > 3 ? ', …' : ''})`, codeStartX, y);
        row++;
      }

      for (const sym of data.symbols) {
        if (row >= maxRows) {
          break;
        }
        const y = CARD_HEADER_HEIGHT + CARD_PAD_Y + row * CARD_LINE_HEIGHT;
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
        for (const tok of tokenizeLine(rawSig, data.file.language)) {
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
      const offset = Math.max(
        0,
        Math.min(
          this.scrollOffsets.get(data.file.relativePath) ?? 0,
          Math.max(0, totalPreview - MAX_PREVIEW_LINES)
        )
      );
      const sourceSlice = data.previewLines.slice(offset);

      // Build wrapped visual rows so long lines wrap cleanly instead of clipping mid-glyph
      const visualRows: { lineNo: number; text: string; isFirst: boolean }[] = [];
      for (let i = 0; i < sourceSlice.length && visualRows.length < MAX_PREVIEW_LINES; i++) {
        const lineNo = offset + i + 1;
        const wrapped = wrapCodeLine(sourceSlice[i]);
        for (let w = 0; w < wrapped.length && visualRows.length < MAX_PREVIEW_LINES; w++) {
          visualRows.push({ lineNo, text: wrapped[w], isFirst: w === 0 });
        }
      }

      for (let r = 0; r < visualRows.length; r++) {
        const vr = visualRows[r];
        const lineNo = vr.lineNo;
        const y = CARD_HEADER_HEIGHT + CARD_PAD_Y + r * CARD_LINE_HEIGHT;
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
        for (const tok of tokenizeLine(vr.text, data.file.language)) {
          ctx.fillStyle = tok.color;
          ctx.fillText(tok.text, x, y);
          x += ctx.measureText(tok.text).width;
        }
      }

      // Subtle 3px right-edge scrollbar thumb when file is scrollable
      if (totalPreview > MAX_PREVIEW_LINES) {
        const trackTop = codeTop + 6;
        const trackH = codeBottom - codeTop - 12;
        const thumbH = Math.max(20, (MAX_PREVIEW_LINES / totalPreview) * trackH);
        const maxOffset = Math.max(1, totalPreview - MAX_PREVIEW_LINES);
        const thumbY = trackTop + (offset / maxOffset) * (trackH - thumbH);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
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

    return Texture.from(offscreen);
  }

  private drawHoverLine(node: LayoutNode, line: number | null): void {
    this.hoverLineLayer.clear();
    if (line === null) {
      return;
    }
    const offset = this.isNodeFolded(node.data.file.relativePath)
      ? 0
      : (this.scrollOffsets.get(node.data.file.relativePath) ?? 0);
    const visualIdx = line - 1 - offset;
    if (visualIdx < 0 || visualIdx >= MAX_PREVIEW_LINES) {
      return;
    }
    const y = node.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + visualIdx * CARD_LINE_HEIGHT - 1.5;
    this.hoverLineLayer.rect(node.x + GUTTER_X + 1, y, node.width - GUTTER_X - 2, CARD_LINE_HEIGHT);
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
    const offset = this.isNodeFolded(src.data.file.relativePath)
      ? 0
      : (this.scrollOffsets.get(src.data.file.relativePath) ?? 0);
    const visualLine = (edge.line || 1) - offset;
    const clampedLine = Math.max(1, Math.min(visualLine, MAX_PREVIEW_LINES));
    const srcY = Math.min(
      src.y + src.height - CARD_FOOTER_HEIGHT - 8,
      src.y + CARD_HEADER_HEIGHT + CARD_PAD_Y + (clampedLine - 0.5) * CARD_LINE_HEIGHT
    );
    const dstY = dst.y + CARD_HEADER_HEIGHT / 2;

    const srcCenterX = src.x + src.width / 2;
    const dstCenterX = dst.x + dst.width / 2;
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
    if (!this.layout || !this.showEdges) {
      return;
    }

    const hasTrace = this.tracedPaths.size > 0;
    const anchor = this.focusedNeighborPath ?? this.hoveredPath;

    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const margin = 220 / Math.max(0.1, this.zoom);
    const viewMinX = -this.world.position.x / this.zoom - margin;
    const viewMinY = -this.world.position.y / this.zoom - margin;
    const viewMaxX = (viewW - this.world.position.x) / this.zoom + margin;
    const viewMaxY = (viewH - this.world.position.y) / this.zoom + margin;
    let matchedPill: EdgePillInfo | null = null;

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
        const srcVis =
          src.x + src.width >= viewMinX &&
          src.x <= viewMaxX &&
          src.y + src.height >= viewMinY &&
          src.y <= viewMaxY;
        const dstVis =
          dst.x + dst.width >= viewMinX &&
          dst.x <= viewMaxX &&
          dst.y + dst.height >= viewMinY &&
          dst.y <= viewMaxY;
        if (!srcVis && !dstVis) {
          continue;
        }
      }

      const isAnchorActive =
        !hasTrace && anchor !== null && (edge.source === anchor || edge.target === anchor);
      const lineMatch =
        !hasTrace &&
        this.hoveredPath !== null &&
        this.hoveredLine !== null &&
        edge.source === this.hoveredPath &&
        edge.line === this.hoveredLine;
      const isolateSingleLine =
        !hasTrace &&
        this.hoveredPath !== null &&
        this.hoveredLine !== null &&
        this.layout.edges.some(
          (e) => e.source === this.hoveredPath && e.line === this.hoveredLine
        );

      let color = edge.isCycleEdge
        ? 0xf43f5e
        : edge.isBackwardsEdge
          ? 0xe07a47
          : isRoute
            ? 0xd97706
            : 0x52525b;
      let alpha = edge.isCycleEdge
        ? 0.85
        : edge.isBackwardsEdge
          ? 0.82
          : isRoute
            ? 0.68
            : 0.52;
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
          color = isRoute ? 0xfbbf24 : 0xa1a1aa;
          alpha = 0.95;
          width = 1.65;
        } else {
          alpha = 0.1;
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

    this.callbacks.onEdgePill?.(matchedPill);
  }

  private tickPulses(): void {
    this.pulseLayer.clear();
    if (!this.layout) {
      return;
    }

    if (this.tracedPaths.size > 0 && this.showEdges) {
      this.flowPhase = (this.flowPhase + 0.011) % 1;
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

        // Scroll inside hovered code card (Shift+Wheel by default, or plain Wheel when toggled)
        const shouldScrollCard = this.scrollCardWithoutShift || e.shiftKey;
        if (shouldScrollCard && this.hoveredPath && !this.isNodeFolded(this.hoveredPath)) {
          const nv = this.nodeViews.find(
            (v) => v.node.data.file.relativePath === this.hoveredPath
          );
          if (nv && nv.node.data.previewLines.length > MAX_PREVIEW_LINES) {
            const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            if (rawDelta !== 0) {
              const maxOffset = nv.node.data.previewLines.length - MAX_PREVIEW_LINES;
              const prev = this.scrollOffsets.get(this.hoveredPath) ?? 0;
              const deltaRows = Math.sign(rawDelta) * 3;
              const next = Math.max(0, Math.min(maxOffset, prev + deltaRows));
              if (next !== prev) {
                this.scrollOffsets.set(this.hoveredPath, next);
                this.rebakeSingleNode(this.hoveredPath);
                this.drawHoverLine(nv.node, this.hoveredLine);
                this.redrawEdges();
              }
            }
            return;
          }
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

    window.addEventListener('pointermove', (e: PointerEvent) => {
      if (this.draggingNode) {
        const dx = (e.clientX - this.draggingNode.startClientX) / this.zoom;
        const dy = (e.clientY - this.draggingNode.startClientY) / this.zoom;
        if (Math.hypot(dx, dy) > 2) {
          this.draggingNode.moved = true;
        }
        const n = this.draggingNode.view.node;
        n.x = this.draggingNode.origX + dx;
        n.y = this.draggingNode.origY + dy;
        this.draggingNode.view.container.position.set(n.x, n.y);
        this.cullViewport();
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
      }
      this.world.position.set(this.worldStartX + dx, this.worldStartY + dy);
      this.scheduleCull();
    });

    window.addEventListener('pointerup', () => {
      const wasBackgroundClick = pointerDown && movedDistance <= 4 && !this.draggingNode;
      pointerDown = false;
      canvas.style.cursor = 'grab';
      if (this.draggingNode) {
        const moved = this.draggingNode.moved;
        if (moved) {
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
    });
  }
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
