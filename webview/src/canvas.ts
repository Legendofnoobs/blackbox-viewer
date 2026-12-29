import { Application, Container, Graphics, Text, TextStyle } from 'pixi.js';
import {
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  SYMBOL_GLYPHS,
  computeGraphLayout,
  type CanvasLayout,
  type LayoutNode,
} from './layout';
import type { GraphEdge, GraphNode } from './types';

export type ZoomTier = 'MACRO' | 'MESO' | 'MICRO';

export interface CanvasCallbacks {
  onOpenFile: (relativePath: string) => void;
  onZoomChange: (zoom: number, tier: ZoomTier) => void;
}

interface NodeView {
  node: LayoutNode;
  container: Container;
  card: Graphics;
  macroGroup: Container;
  mesoGroup: Container;
  microGroup: Container;
}

interface ActivePulse {
  addedLines: number;
  removedLines: number;
  startedAt: number;
  durationMs: number;
}

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 4.0;
const MACRO_THRESHOLD = 0.42;
const MICRO_THRESHOLD = 0.9;
const MAX_VISIBLE_SYMBOLS = 6;
const PULSE_DURATION_MS = 4500;

export class BlackboxCanvas {
  private app = new Application();
  private world = new Container();
  private clusterLayer = new Container();
  private edgeLayer = new Graphics();
  private pulseLayer = new Graphics();
  private nodeLayer = new Container();
  private layout: CanvasLayout | null = null;
  private clusterViews: { container: Container; x: number; y: number; width: number; height: number }[] = [];
  private nodeViews: NodeView[] = [];
  private activePulses = new Map<string, ActivePulse>();
  private diffBadges = new Map<string, Text>();
  private cullScheduled = false;

  private zoom = 1;
  private currentTier: ZoomTier = 'MESO';
  private showEdges = true;
  private hoveredPath: string | null = null;
  private tracedPaths = new Set<string>();
  private searchQuery = '';
  private flowPhase = 0;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private worldStartX = 0;
  private worldStartY = 0;
  private mounted = false;

  private readonly clusterStyle = new TextStyle({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 13,
    fontWeight: '600',
    fill: 0x94a3b8,
  });

  private readonly macroTitleStyle = new TextStyle({
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
    fontSize: 18,
    fontWeight: '700',
    fill: 0xe6edf3,
  });

  private readonly titleStyle = new TextStyle({
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
    fontSize: 13,
    fontWeight: '600',
    fill: 0xe6edf3,
  });

  private readonly metaStyle = new TextStyle({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 10.5,
    fill: 0x8b949e,
  });

  private readonly badgeStyle = new TextStyle({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 9.5,
    fontWeight: '700',
    fill: 0xffffff,
  });

  private readonly symbolStyle = new TextStyle({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 10.5,
    fill: 0xc9d1d9,
  });

  private readonly symbolLineStyle = new TextStyle({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 9.5,
    fill: 0x6e7681,
  });

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: CanvasCallbacks
  ) {}

  public async init(): Promise<void> {
    if (this.mounted) {
      return;
    }

    await this.app.init({
      resizeTo: this.host,
      background: 0x0d1117,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });

    this.host.appendChild(this.app.canvas);
    this.world.addChild(this.clusterLayer, this.edgeLayer, this.pulseLayer, this.nodeLayer);
    this.app.stage.addChild(this.world);

    this.app.ticker.add(() => this.tickPulses());
    this.bindInteractions();
    this.mounted = true;
  }

  public markLiveEdit(relativePath: string, addedLines: number, removedLines: number): void {
    this.activePulses.set(relativePath, {
      addedLines,
      removedLines,
      startedAt: performance.now(),
      durationMs: PULSE_DURATION_MS,
    });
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
    this.zoom = Math.max(1.0, this.zoom);
    this.world.scale.set(this.zoom);
    this.world.position.set(
      viewW / 2 - (node.x + node.width / 2) * this.zoom,
      viewH / 2 - (node.y + node.height / 2) * this.zoom
    );
    this.updateLodTier();
  }

  private tickPulses(): void {
    this.pulseLayer.clear();
    if (!this.layout) {
      return;
    }

    // Animate directional flow particles along traced edges
    if (this.tracedPaths.size > 0 && this.showEdges) {
      this.flowPhase = (this.flowPhase + 0.012) % 1;
      for (const edge of this.layout.edges) {
        if (!this.tracedPaths.has(edge.source) || !this.tracedPaths.has(edge.target)) {
          continue;
        }
        const src = this.layout.nodeByPath.get(edge.source);
        const dst = this.layout.nodeByPath.get(edge.target);
        if (!src || !dst) {
          continue;
        }
        const x1 = src.x + src.width;
        const y1 = src.y + 36;
        const x2 = dst.x;
        const y2 = dst.y + 36;
        const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
        const color = edge.kind === 'routeCall' ? 0xf59e0b : 0x38bdf8;

        for (let k = 0; k < 2; k++) {
          const t = (this.flowPhase + k * 0.5) % 1;
          const pt = evalCubicBezier(t, x1, y1, x1 + dx, y1, x2 - dx, y2, x2, y2);
          this.pulseLayer.circle(pt.x, pt.y, 4.5);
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
      if (elapsed >= pulse.durationMs) {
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
      const t = elapsed / pulse.durationMs;
      const wave = 0.5 + 0.5 * Math.sin(elapsed * 0.012);
      const fade = 1 - t;
      const expand = 4 + wave * 12;

      this.pulseLayer.roundRect(
        node.x - expand,
        node.y - expand,
        node.width + expand * 2,
        node.height + expand * 2,
        12 + expand * 0.4
      );
      this.pulseLayer.stroke({
        color: 0x10b981,
        width: 3 + wave * 2,
        alpha: fade * (0.45 + wave * 0.4),
      });

      let badge = this.diffBadges.get(path);
      const labelText = `+${pulse.addedLines} -${pulse.removedLines}`;
      if (!badge) {
        badge = new Text({
          text: labelText,
          style: new TextStyle({
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 11,
            fontWeight: '700',
            fill: 0x34d399,
          }),
        });
        this.nodeLayer.addChild(badge);
        this.diffBadges.set(path, badge);
      } else {
        badge.text = labelText;
      }
      badge.position.set(node.x + node.width - badge.width - 8, node.y - 18);
      badge.alpha = fade;
    }
  }

  public setGraph(nodes: GraphNode[], edges: GraphEdge[]): void {
    this.layout = computeGraphLayout(nodes, edges);
    this.hoveredPath = null;
    this.renderScene();
    this.fitToView();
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

  public setTracedPaths(paths: string[]): void {
    this.tracedPaths = new Set(paths);
    this.applyHighlightState();
    this.redrawEdges();
  }

  public clearTrace(): void {
    this.tracedPaths.clear();
    this.applyHighlightState();
    this.redrawEdges();
  }

  public focusFirstMatch(): void {
    if (!this.layout || !this.searchQuery) {
      return;
    }
    const match = this.layout.nodes.find((n) => this.matchesSearch(n.data));
    if (!match) {
      return;
    }
    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    this.zoom = Math.max(1.05, this.zoom);
    this.world.scale.set(this.zoom);
    this.world.position.set(
      viewW / 2 - (match.x + match.width / 2) * this.zoom,
      viewH / 2 - (match.y + match.height / 2) * this.zoom
    );
    this.updateLodTier();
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
    const padTop = 78;
    const pad = 48;

    const availW = Math.max(100, viewW - pad * 2);
    const availH = Math.max(100, viewH - padTop - pad);
    const targetZoom = Math.max(
      MIN_ZOOM,
      Math.min(1.15, Math.min(availW / contentW, availH / contentH))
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
    const nextTier = this.computeTier(this.zoom);
    if (nextTier !== this.currentTier) {
      this.currentTier = nextTier;
      for (const nv of this.nodeViews) {
        nv.macroGroup.visible = nextTier === 'MACRO';
        nv.mesoGroup.visible = nextTier !== 'MACRO';
        nv.microGroup.visible = nextTier === 'MICRO';
      }
    }
    this.callbacks.onZoomChange(this.zoom, this.currentTier);
    this.scheduleCull();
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
    const margin = 180 / Math.max(0.1, this.zoom);
    const minX = -this.world.position.x / this.zoom - margin;
    const minY = -this.world.position.y / this.zoom - margin;
    const maxX = (viewW - this.world.position.x) / this.zoom + margin;
    const maxY = (viewH - this.world.position.y) / this.zoom + margin;

    for (const cv of this.clusterViews) {
      cv.container.visible =
        cv.x + cv.width >= minX && cv.x <= maxX && cv.y + cv.height >= minY && cv.y <= maxY;
    }

    for (const nv of this.nodeViews) {
      const n = nv.node;
      nv.container.visible =
        n.x + n.width >= minX && n.x <= maxX && n.y + n.height >= minY && n.y <= maxY;
    }

    this.redrawEdges();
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

  private isConnectedToHovered(path: string): boolean {
    if (!this.hoveredPath || !this.layout) {
      return false;
    }
    if (path === this.hoveredPath) {
      return true;
    }
    return this.layout.edges.some(
      (e) =>
        (e.source === this.hoveredPath && e.target === path) ||
        (e.target === this.hoveredPath && e.source === path)
    );
  }

  private renderScene(): void {
    this.clusterLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.nodeLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.edgeLayer.clear();
    this.clusterViews = [];
    this.nodeViews = [];

    if (!this.layout) {
      return;
    }

    for (const cluster of this.layout.clusters) {
      const container = new Container();
      const g = new Graphics();
      g.roundRect(cluster.x, cluster.y, cluster.width, cluster.height, 14);
      g.fill({ color: 0x161b22, alpha: 0.72 });
      g.stroke({ color: 0x30363d, width: 1.2 });
      container.addChild(g);

      const label = new Text({
        text: `${cluster.label} (${cluster.nodes.length})`,
        style: this.clusterStyle,
      });
      label.position.set(cluster.x + 16, cluster.y + 13);
      container.addChild(label);
      this.clusterLayer.addChild(container);
      this.clusterViews.push({
        container,
        x: cluster.x,
        y: cluster.y,
        width: cluster.width,
        height: cluster.height,
      });
    }

    for (const node of this.layout.nodes) {
      const view = this.createNodeView(node);
      this.nodeViews.push(view);
      this.nodeLayer.addChild(view.container);
    }

    this.redrawEdges();
    this.applyHighlightState();
  }

  private createNodeView(node: LayoutNode): NodeView {
    const { data } = node;
    const container = new Container();
    container.position.set(node.x, node.y);
    container.eventMode = 'static';
    container.cursor = 'pointer';

    const card = new Graphics();
    container.addChild(card);

    // MACRO tier: big readable filename pill
    const macroGroup = new Container();
    const shortName = data.file.name.length > 20 ? `${data.file.name.slice(0, 18)}…` : data.file.name;
    const macroTitle = new Text({ text: shortName, style: this.macroTitleStyle });
    macroTitle.position.set(16, node.height / 2 - 12);
    macroGroup.addChild(macroTitle);
    macroGroup.visible = this.currentTier === 'MACRO';
    container.addChild(macroGroup);

    // MESO tier: role badge, filename, meta + dependency counters
    const mesoGroup = new Container();
    const accent = CATEGORY_COLORS[data.file.category];
    const isHidden = data.file.visibility === 'hiddenByDefault';

    const roleLabel = CATEGORY_LABELS[data.file.category];
    const badgeW = Math.max(34, roleLabel.length * 6.8 + 12);
    const badgeBg = new Graphics();
    badgeBg.roundRect(14, 12, badgeW, 16, 4);
    badgeBg.fill({ color: accent, alpha: isHidden ? 0.35 : 0.9 });
    mesoGroup.addChild(badgeBg);

    const badgeText = new Text({ text: roleLabel, style: this.badgeStyle });
    badgeText.position.set(20, 14);
    mesoGroup.addChild(badgeText);

    if (data.incomingCount > 0 || data.outgoingCount > 0) {
      const depText = new Text({
        text: `←${data.incomingCount}  ${data.outgoingCount}→`,
        style: this.metaStyle,
      });
      depText.position.set(node.width - 78, 13);
      mesoGroup.addChild(depText);
    }

    const displayName =
      data.file.name.length > 28 ? `${data.file.name.slice(0, 26)}…` : data.file.name;
    const title = new Text({ text: displayName, style: this.titleStyle });
    title.position.set(14, 34);
    mesoGroup.addChild(title);

    const meta = new Text({
      text: `${data.file.language} • ${data.file.lineCount}L • ${data.symbols.length} sym`,
      style: this.metaStyle,
    });
    meta.position.set(14, 54);
    mesoGroup.addChild(meta);

    mesoGroup.visible = this.currentTier !== 'MACRO';
    container.addChild(mesoGroup);

    // MICRO tier: AST symbols outline inside card
    const microGroup = new Container();
    const visibleSyms = data.symbols.slice(0, MAX_VISIBLE_SYMBOLS);
    if (visibleSyms.length > 0) {
      const divider = new Graphics();
      divider.moveTo(12, 76);
      divider.lineTo(node.width - 12, 76);
      divider.stroke({ color: 0x30363d, width: 1 });
      microGroup.addChild(divider);

      visibleSyms.forEach((sym, i) => {
        const y = 82 + i * 17;
        const glyph = SYMBOL_GLYPHS[sym.kind] ?? '•';
        const symName = sym.name.length > 22 ? `${sym.name.slice(0, 20)}…` : sym.name;
        const symLabel = new Text({
          text: `${glyph} ${symName}`,
          style: this.symbolStyle,
        });
        symLabel.position.set(14, y);
        microGroup.addChild(symLabel);

        const lineLabel = new Text({
          text: `:${sym.startLine}`,
          style: this.symbolLineStyle,
        });
        lineLabel.position.set(node.width - 44, y + 1);
        microGroup.addChild(lineLabel);
      });
    }
    microGroup.visible = this.currentTier === 'MICRO';
    container.addChild(microGroup);

    const view: NodeView = { node, container, card, macroGroup, mesoGroup, microGroup };
    this.drawCard(view, false, false);

    container.on('pointerover', () => {
      this.hoveredPath = data.file.relativePath;
      this.applyHighlightState();
      this.redrawEdges();
    });
    container.on('pointerout', () => {
      if (this.hoveredPath === data.file.relativePath) {
        this.hoveredPath = null;
        this.applyHighlightState();
        this.redrawEdges();
      }
    });
    container.on('pointertap', () => {
      if (!this.isDragging) {
        this.callbacks.onOpenFile(data.file.relativePath);
      }
    });

    return view;
  }

  private drawCard(view: NodeView, highlighted: boolean, dimmed: boolean): void {
    const { node, card } = view;
    const accent = CATEGORY_COLORS[node.data.file.category];
    const isHidden = node.data.file.visibility === 'hiddenByDefault';

    card.clear();
    card.roundRect(0, 0, node.width, node.height, 8);
    card.fill({
      color: highlighted ? 0x1f2937 : 0x0f141b,
      alpha: isHidden ? 0.6 : 0.98,
    });
    card.stroke({
      color: highlighted ? accent : 0x30363d,
      width: highlighted ? 2.2 : 1,
    });

    card.roundRect(0, 0, 4.5, node.height, 2);
    card.fill({ color: accent, alpha: isHidden ? 0.45 : 1 });

    view.container.alpha = dimmed ? 0.2 : 1;
  }

  private applyHighlightState(): void {
    const hasTrace = this.tracedPaths.size > 0;
    const hasSearch = this.searchQuery.length > 0;
    const hasHover = this.hoveredPath !== null;

    for (const view of this.nodeViews) {
      const path = view.node.data.file.relativePath;
      if (hasTrace) {
        const inTrace = this.tracedPaths.has(path);
        this.drawCard(view, inTrace, !inTrace);
      } else if (hasHover) {
        const connected = this.isConnectedToHovered(path);
        this.drawCard(view, connected, !connected);
      } else if (hasSearch) {
        const match = this.matchesSearch(view.node.data);
        this.drawCard(view, match, !match);
      } else {
        this.drawCard(view, false, false);
      }
    }
  }

  private redrawEdges(): void {
    this.edgeLayer.clear();
    if (!this.layout || !this.showEdges) {
      return;
    }

    const hasTrace = this.tracedPaths.size > 0;
    const hasHover = this.hoveredPath !== null;

    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const cullMargin = 200 / Math.max(0.1, this.zoom);
    const viewMinX = -this.world.position.x / this.zoom - cullMargin;
    const viewMinY = -this.world.position.y / this.zoom - cullMargin;
    const viewMaxX = (viewW - this.world.position.x) / this.zoom + cullMargin;
    const viewMaxY = (viewH - this.world.position.y) / this.zoom + cullMargin;

    for (const edge of this.layout.edges) {
      const src = this.layout.nodeByPath.get(edge.source);
      const dst = this.layout.nodeByPath.get(edge.target);
      if (!src || !dst) {
        continue;
      }

      const isRoute = edge.kind === 'routeCall';
      const inTrace = hasTrace && this.tracedPaths.has(edge.source) && this.tracedPaths.has(edge.target);

      // Skip edges completely outside the viewport unless part of an active trace spotlight
      if (!inTrace) {
        const srcVis =
          src.x + src.width >= viewMinX && src.x <= viewMaxX && src.y + src.height >= viewMinY && src.y <= viewMaxY;
        const dstVis =
          dst.x + dst.width >= viewMinX && dst.x <= viewMaxX && dst.y + dst.height >= viewMinY && dst.y <= viewMaxY;
        if (!srcVis && !dstVis) {
          continue;
        }
      }
      const isActive =
        inTrace ||
        (!hasTrace && hasHover && (edge.source === this.hoveredPath || edge.target === this.hoveredPath));
      const isOutgoing = hasHover && edge.source === this.hoveredPath;

      const x1 = src.x + src.width;
      const y1 = src.y + 36;
      const x2 = dst.x;
      const y2 = dst.y + 36;
      const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);

      let color = isRoute ? 0xf59e0b : 0x475569;
      let alpha = isRoute ? 0.72 : 0.4;
      let width = isRoute ? 2.0 : 1.25;

      if (hasTrace) {
        if (inTrace) {
          color = isRoute ? 0xf59e0b : 0x38bdf8;
          alpha = 0.98;
          width = isRoute ? 3.2 : 2.6;
        } else {
          alpha = 0.06;
        }
      } else if (hasHover) {
        if (isActive) {
          color = isRoute ? 0xf59e0b : isOutgoing ? 0x38bdf8 : 0xf59e0b;
          alpha = 0.95;
          width = 2.4;
        } else {
          alpha = 0.08;
        }
      }

      this.edgeLayer.moveTo(x1, y1);
      this.edgeLayer.bezierCurveTo(x1 + dx, y1, x2 - dx, y2, x2, y2);
      this.edgeLayer.stroke({ color, width, alpha });

      // Small directional arrowhead at target
      this.edgeLayer.poly([x2, y2, x2 - 7, y2 - 4, x2 - 7, y2 + 4]);
      this.edgeLayer.fill({ color, alpha });
    }
  }

  private bindInteractions(): void {
    const canvas = this.app.canvas;

    canvas.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;

        const worldBeforeX = (cursorX - this.world.position.x) / this.zoom;
        const worldBeforeY = (cursorY - this.world.position.y) / this.zoom;

        const delta = e.deltaY < 0 ? 1.12 : 0.89;
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * delta));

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
      pointerDown = true;
      this.isDragging = false;
      movedDistance = 0;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.worldStartX = this.world.position.x;
      this.worldStartY = this.world.position.y;
    });

    window.addEventListener('pointermove', (e: PointerEvent) => {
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
      pointerDown = false;
      if (movedDistance > 4) {
        requestAnimationFrame(() => {
          this.isDragging = false;
        });
      }
    });
  }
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
