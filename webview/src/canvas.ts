import { Application, Container, Graphics, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import {
  CARD_HEADER_HEIGHT,
  CARD_LINE_HEIGHT,
  CARD_PAD_Y,
  MAX_PREVIEW_LINES,
  computeGraphLayout,
  type CanvasLayout,
  type LayoutNode,
} from './layout';
import { tokenizeLine } from './syntax';
import type { GraphEdge, GraphNode } from './types';

export type ZoomTier = 'MACRO' | 'MESO' | 'MICRO';

export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CanvasCallbacks {
  onOpenFile: (relativePath: string, originRect: ScreenRect) => void;
  onHoverFile?: (relativePath: string) => void;
  onZoomChange: (zoom: number, tier: ZoomTier) => void;
}

interface NodeView {
  node: LayoutNode;
  container: Container;
  border: Graphics;
  texture: Texture;
}

interface ActivePulse {
  addedLines: number;
  removedLines: number;
  startedAt: number;
  durationMs: number;
}

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 3.5;
const MACRO_THRESHOLD = 0.42;
const MICRO_THRESHOLD = 0.9;
const PULSE_DURATION_MS = 4500;
const CARD_RADIUS = 10;
const CODE_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export class BlackboxCanvas {
  private app = new Application();
  private world = new Container();
  private edgeLayer = new Graphics();
  private pulseLayer = new Graphics();
  private nodeLayer = new Container();
  private layout: CanvasLayout | null = null;
  private nodeViews: NodeView[] = [];
  private activePulses = new Map<string, ActivePulse>();
  private diffBadges = new Map<string, Text>();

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
  private cullScheduled = false;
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

    await this.app.init({
      resizeTo: this.host,
      background: 0x070709,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });

    this.host.appendChild(this.app.canvas);
    this.world.addChild(this.nodeLayer, this.edgeLayer, this.pulseLayer);
    this.app.stage.addChild(this.world);

    this.app.ticker.add(() => this.tickPulses());
    this.bindInteractions();
    this.mounted = true;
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

  public markLiveEdit(relativePath: string, addedLines: number, removedLines: number): void {
    this.activePulses.set(relativePath, {
      addedLines,
      removedLines,
      startedAt: performance.now(),
      durationMs: PULSE_DURATION_MS,
    });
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

    // Save camera so closing the expanded editor returns cleanly where the user was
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

    this.animateCameraTo(targetX, targetY, targetZoom, 260);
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
    this.animateCameraTo(x, y, zoom, 260);
  }

  private animateCameraTo(targetX: number, targetY: number, targetZoom: number, durationMs: number): void {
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
      // Cubic ease-out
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
    this.animateCameraTo(targetX, targetY, targetZoom, 280);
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
    const padTop = 70;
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
    this.currentTier = this.computeTier(this.zoom);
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
    const margin = 200 / Math.max(0.1, this.zoom);
    const minX = -this.world.position.x / this.zoom - margin;
    const minY = -this.world.position.y / this.zoom - margin;
    const maxX = (viewW - this.world.position.x) / this.zoom + margin;
    const maxY = (viewH - this.world.position.y) / this.zoom + margin;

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
    for (const nv of this.nodeViews) {
      nv.texture.destroy(true);
    }
    this.nodeLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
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

    this.applyHighlightState();
    this.redrawEdges();
  }

  /**
   * Renders a full syntax-highlighted file card onto a HiDPI offscreen canvas
   * and uploads it as a single WebGL textured quad for crisp 60fps zooming.
   */
  private createCodeCardView(node: LayoutNode): NodeView {
    const { data, width, height } = node;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * dpr);
    offscreen.height = Math.round(height * dpr);
    const ctx = offscreen.getContext('2d')!;
    ctx.scale(dpr, dpr);

    // Clip to rounded card frame
    ctx.save();
    roundRectPath(ctx, 0, 0, width, height, CARD_RADIUS);
    ctx.clip();

    // Matte dark code body
    ctx.fillStyle = '#0d0d10';
    ctx.fillRect(0, 0, width, height);

    // Subtle header bar
    ctx.fillStyle = '#141418';
    ctx.fillRect(0, 0, width, CARD_HEADER_HEIGHT);

    // Header divider hairline
    ctx.strokeStyle = '#232329';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, CARD_HEADER_HEIGHT + 0.5);
    ctx.lineTo(width, CARD_HEADER_HEIGHT + 0.5);
    ctx.stroke();

    // Centered filename in header
    ctx.fillStyle = '#e4e4e7';
    ctx.font = `500 12.5px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const headerTitle =
      data.file.name.length > 42 ? `${data.file.name.slice(0, 40)}…` : data.file.name;
    ctx.fillText(headerTitle, width / 2, CARD_HEADER_HEIGHT / 2 + 0.5);

    // Syntax-highlighted code lines with dimmed line numbers
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `400 10.2px ${CODE_FONT}`;

    const isPython = data.file.language === 'python';
    const lines = data.previewLines.slice(0, MAX_PREVIEW_LINES);
    const codeStartX = 40;

    for (let i = 0; i < lines.length; i++) {
      const y = CARD_HEADER_HEIGHT + CARD_PAD_Y + i * CARD_LINE_HEIGHT;

      // Line number
      ctx.fillStyle = '#3f3f46';
      ctx.textAlign = 'right';
      ctx.fillText(String(i + 1), 30, y);

      // Tokenized code line
      ctx.textAlign = 'left';
      let x = codeStartX;
      const tokens = tokenizeLine(lines[i], isPython);
      for (const tok of tokens) {
        if (x > width - 10) {
          break;
        }
        ctx.fillStyle = tok.color;
        ctx.fillText(tok.text, x, y);
        x += ctx.measureText(tok.text).width;
      }
    }

    if (data.file.lineCount > MAX_PREVIEW_LINES) {
      const y = CARD_HEADER_HEIGHT + CARD_PAD_Y + (MAX_PREVIEW_LINES - 1) * CARD_LINE_HEIGHT;
      ctx.fillStyle = 'rgba(13, 13, 16, 0.85)';
      ctx.fillRect(0, y - 4, width, 24);
      ctx.fillStyle = '#52525b';
      ctx.textAlign = 'center';
      ctx.fillText(`… ${data.file.lineCount - MAX_PREVIEW_LINES} more lines`, width / 2, y);
    }

    ctx.restore();

    const texture = Texture.from(offscreen);
    const sprite = new Sprite(texture);
    sprite.width = width;
    sprite.height = height;

    const border = new Graphics();
    const container = new Container();
    container.position.set(node.x, node.y);
    container.eventMode = 'static';
    container.cursor = 'pointer';
    container.addChild(sprite, border);

    const view: NodeView = { node, container, border, texture };
    this.drawBorder(view, false, false, false);

    container.on('pointerover', () => {
      this.hoveredPath = data.file.relativePath;
      this.callbacks.onHoverFile?.(data.file.relativePath);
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
        const rect = this.getNodeScreenRect(data.file.relativePath);
        if (rect) {
          this.callbacks.onOpenFile(data.file.relativePath, rect);
        }
      }
    });

    return view;
  }

  private drawBorder(
    view: NodeView,
    active: boolean,
    dimmed: boolean,
    inTrace: boolean
  ): void {
    const { node, border } = view;
    border.clear();
    border.roundRect(0, 0, node.width, node.height, CARD_RADIUS);
    border.stroke({
      color: inTrace ? 0x38bdf8 : active ? 0x52525b : 0x26262b,
      width: inTrace ? 1.8 : active ? 1.35 : 1,
    });
    view.container.alpha = dimmed ? 0.22 : 1;
  }

  private applyHighlightState(): void {
    const hasTrace = this.tracedPaths.size > 0;
    const hasSearch = this.searchQuery.length > 0;
    const hasHover = this.hoveredPath !== null;

    for (const view of this.nodeViews) {
      const path = view.node.data.file.relativePath;
      if (hasTrace) {
        const inTrace = this.tracedPaths.has(path);
        this.drawBorder(view, inTrace, !inTrace, inTrace);
      } else if (hasHover) {
        const connected = this.isConnectedToHovered(path);
        this.drawBorder(view, connected, !connected, false);
      } else if (hasSearch) {
        const match = this.matchesSearch(view.node.data);
        this.drawBorder(view, match, !match, false);
      } else {
        this.drawBorder(view, false, false, false);
      }
    }
  }

  private edgeEndpoints(edge: GraphEdge, src: LayoutNode, dst: LayoutNode) {
    const clampedLine = Math.max(1, Math.min(edge.line || 1, MAX_PREVIEW_LINES));
    const srcY = Math.min(
      src.y + src.height - 14,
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
    if (!this.layout || !this.showEdges) {
      return;
    }

    const hasTrace = this.tracedPaths.size > 0;
    const hasHover = this.hoveredPath !== null;

    const viewW = this.host.clientWidth || 800;
    const viewH = this.host.clientHeight || 600;
    const margin = 220 / Math.max(0.1, this.zoom);
    const viewMinX = -this.world.position.x / this.zoom - margin;
    const viewMinY = -this.world.position.y / this.zoom - margin;
    const viewMaxX = (viewW - this.world.position.x) / this.zoom + margin;
    const viewMaxY = (viewH - this.world.position.y) / this.zoom + margin;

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

      const isHoverActive =
        !hasTrace && hasHover && (edge.source === this.hoveredPath || edge.target === this.hoveredPath);

      let color = isRoute ? 0xd97706 : 0x52525b;
      let alpha = isRoute ? 0.68 : 0.55;
      let width = isRoute ? 1.5 : 1.05;

      if (hasTrace) {
        if (inTrace) {
          color = isRoute ? 0xfbbf24 : 0x38bdf8;
          alpha = 0.95;
          width = isRoute ? 2.4 : 1.9;
        } else {
          alpha = 0.08;
        }
      } else if (hasHover) {
        if (isHoverActive) {
          color = isRoute ? 0xfbbf24 : 0xa1a1aa;
          alpha = 0.95;
          width = 1.65;
        } else {
          alpha = 0.12;
        }
      }

      const ep = this.edgeEndpoints(edge, src, dst);
      this.edgeLayer.moveTo(ep.x1, ep.y1);
      this.edgeLayer.bezierCurveTo(ep.cx1, ep.cy1, ep.cx2, ep.cy2, ep.x2, ep.y2);
      this.edgeLayer.stroke({ color, width, alpha });

      // Subtle connector port dots at exact source line and target header
      this.edgeLayer.circle(ep.x1, ep.y1, 2.8);
      this.edgeLayer.fill({ color: 0x141418, alpha });
      this.edgeLayer.stroke({ color, width: 1.1, alpha });

      this.edgeLayer.circle(ep.x2, ep.y2, 2.8);
      this.edgeLayer.fill({ color, alpha });
    }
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
        const color = edge.kind === 'routeCall' ? 0xfbbf24 : 0x38bdf8;
        for (let k = 0; k < 2; k++) {
          const t = (this.flowPhase + k * 0.5) % 1;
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
      const expand = 3 + wave * 10;

      this.pulseLayer.roundRect(
        node.x - expand,
        node.y - expand,
        node.width + expand * 2,
        node.height + expand * 2,
        CARD_RADIUS + expand * 0.4
      );
      this.pulseLayer.stroke({
        color: 0x10b981,
        width: 2.5 + wave * 1.5,
        alpha: fade * (0.45 + wave * 0.4),
      });

      let badge = this.diffBadges.get(path);
      const labelText = `+${pulse.addedLines} -${pulse.removedLines}`;
      if (!badge) {
        badge = new Text({
          text: labelText,
          style: new TextStyle({
            fontFamily: CODE_FONT,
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
