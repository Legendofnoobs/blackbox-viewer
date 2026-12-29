import { Application, Container, Graphics, Text, TextStyle } from 'pixi.js';
import {
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  computeDirectoryLayout,
  type CanvasLayout,
  type LayoutNode,
} from './layout';
import type { ScannedFile } from './types';

export interface CanvasCallbacks {
  onOpenFile: (relativePath: string) => void;
  onZoomChange: (zoom: number) => void;
}

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 4.0;

export class BlackboxCanvas {
  private app = new Application();
  private world = new Container();
  private clusterLayer = new Container();
  private nodeLayer = new Container();
  private layout: CanvasLayout | null = null;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private worldStartX = 0;
  private worldStartY = 0;
  private zoom = 1;
  private mounted = false;

  private readonly clusterStyle = new TextStyle({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 13,
    fontWeight: '600',
    fill: 0x94a3b8,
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
    this.world.addChild(this.clusterLayer, this.nodeLayer);
    this.app.stage.addChild(this.world);

    this.bindInteractions();
    this.mounted = true;
  }

  public setFiles(files: ScannedFile[]): void {
    this.layout = computeDirectoryLayout(files);
    this.renderScene();
    this.fitToView();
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
    const padTop = 76;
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

    this.callbacks.onZoomChange(this.zoom);
  }

  private renderScene(): void {
    this.clusterLayer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.nodeLayer.removeChildren().forEach((c) => c.destroy({ children: true }));

    if (!this.layout) {
      return;
    }

    for (const cluster of this.layout.clusters) {
      const g = new Graphics();
      g.roundRect(cluster.x, cluster.y, cluster.width, cluster.height, 12);
      g.fill({ color: 0x161b22, alpha: 0.72 });
      g.stroke({ color: 0x30363d, width: 1.2 });
      this.clusterLayer.addChild(g);

      const label = new Text({
        text: `${cluster.label} (${cluster.nodes.length})`,
        style: this.clusterStyle,
      });
      label.position.set(cluster.x + 16, cluster.y + 13);
      this.clusterLayer.addChild(label);
    }

    for (const node of this.layout.nodes) {
      this.nodeLayer.addChild(this.createNodeView(node));
    }
  }

  private createNodeView(node: LayoutNode): Container {
    const container = new Container();
    container.position.set(node.x, node.y);
    container.eventMode = 'static';
    container.cursor = 'pointer';

    const accent = CATEGORY_COLORS[node.file.category];
    const isHidden = node.file.visibility === 'hiddenByDefault';

    const card = new Graphics();
    const drawCard = (hovered: boolean) => {
      card.clear();
      card.roundRect(0, 0, node.width, node.height, 8);
      card.fill({ color: hovered ? 0x21262d : 0x0f141b, alpha: isHidden ? 0.65 : 0.98 });
      card.stroke({ color: hovered ? accent : 0x30363d, width: hovered ? 2 : 1 });

      // Left accent bar
      card.roundRect(0, 0, 4, node.height, 2);
      card.fill({ color: accent, alpha: isHidden ? 0.5 : 1 });
    };
    drawCard(false);
    container.addChild(card);

    // Role badge
    const roleLabel = CATEGORY_LABELS[node.file.category];
    const badgeW = Math.max(36, roleLabel.length * 6.8 + 12);
    const badgeBg = new Graphics();
    badgeBg.roundRect(14, 12, badgeW, 16, 4);
    badgeBg.fill({ color: accent, alpha: isHidden ? 0.35 : 0.85 });
    container.addChild(badgeBg);

    const badgeText = new Text({ text: roleLabel, style: this.badgeStyle });
    badgeText.position.set(14 + 6, 14);
    container.addChild(badgeText);

    // Filename (truncated cleanly for card width)
    const displayName =
      node.file.name.length > 26 ? `${node.file.name.slice(0, 24)}…` : node.file.name;
    const title = new Text({ text: displayName, style: this.titleStyle });
    title.position.set(14, 34);
    container.addChild(title);

    // Meta line
    const meta = new Text({
      text: `${node.file.language} • ${node.file.lineCount} lines`,
      style: this.metaStyle,
    });
    meta.position.set(14, 53);
    container.addChild(meta);

    container.on('pointerover', () => drawCard(true));
    container.on('pointerout', () => drawCard(false));
    container.on('pointertap', () => {
      if (!this.isDragging) {
        this.callbacks.onOpenFile(node.file.relativePath);
      }
    });

    return container;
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
        this.callbacks.onZoomChange(this.zoom);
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
    });

    window.addEventListener('pointerup', () => {
      pointerDown = false;
      if (movedDistance > 4) {
        // Keep isDragging true briefly so pointertap doesn't fire right after a drag
        requestAnimationFrame(() => {
          this.isDragging = false;
        });
      }
    });
  }
}
