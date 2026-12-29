import type { CanvasLayout } from './layout';
import { getCanvasPalette, type ThemeMode } from './canvasTheme';

export interface MinimapState {
  layout: CanvasLayout | null;
  zoom: number;
  worldX: number;
  worldY: number;
  viewW: number;
  viewH: number;
  errorPaths: Set<string>;
  livePaths: Set<string>;
  tracedPaths: Set<string>;
  searchMatchPaths?: Set<string>;
  selectedPath?: string | null;
  theme?: ThemeMode;
}

/**
 * Interactive 2D minimap showing the full repo layout, health/edit dots, and live viewport box.
 */
export class CanvasMinimap {
  private readonly ctx: CanvasRenderingContext2D;
  private isDragging = false;
  private lastTransform: {
    scale: number;
    offsetX: number;
    offsetY: number;
    minX: number;
    minY: number;
  } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onNavigateWorld: (worldX: number, worldY: number) => void
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.bindPointer();
  }

  public render(state: MinimapState): void {
    // Skip painting when minimap is collapsed
    if (this.canvas.parentElement?.classList.contains('collapsed')) {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || 210;
    const h = this.canvas.clientHeight || 136;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }

    const theme: ThemeMode =
      state.theme ?? (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    const pTheme = getCanvasPalette(theme);
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!state.layout || state.layout.nodes.length === 0) {
      ctx.restore();
      return;
    }

    const pad = 10;
    const { minX, minY, maxX, maxY } = state.layout.bounds;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const scale = Math.min((w - pad * 2) / contentW, (h - pad * 2) / contentH);
    const offsetX = (w - contentW * scale) / 2;
    const offsetY = (h - contentH * scale) / 2;

    this.lastTransform = { scale, offsetX, offsetY, minX, minY };

    for (const node of state.layout.nodes) {
      const p = node.data.file.relativePath;
      const nx = offsetX + (node.x - minX) * scale;
      const ny = offsetY + (node.y - minY) * scale;
      const nw = Math.max(3, node.width * scale);
      const nh = Math.max(2, node.height * scale);
      const isLive = state.livePaths.has(p);
      const isErr = state.errorPaths.has(p);

      if (isLive) {
        ctx.fillStyle = pTheme.positive;
      } else if (isErr) {
        ctx.fillStyle = pTheme.negative;
      } else if (state.tracedPaths.has(p)) {
        ctx.fillStyle = pTheme.accent;
      } else if (state.searchMatchPaths?.has(p)) {
        ctx.fillStyle = pTheme.minimap.searchFill;
      } else {
        ctx.fillStyle = pTheme.minimap.defaultFill;
      }
      ctx.fillRect(nx, ny, nw, nh);

      // Non-hue cue for colorblind users: crisp outline on errors
      if (isErr && !isLive) {
        ctx.strokeStyle = pTheme.textPrimary;
        ctx.lineWidth = 0.75;
        ctx.strokeRect(nx, ny, nw, nh);
      }
      if (state.selectedPath && p === state.selectedPath) {
        ctx.strokeStyle = pTheme.accent;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(nx - 1, ny - 1, nw + 2, nh + 2);
      }
    }

    // Active viewport rectangle (theme-aware stroke)
    const visMinX = -state.worldX / state.zoom;
    const visMinY = -state.worldY / state.zoom;
    const visW = state.viewW / state.zoom;
    const visH = state.viewH / state.zoom;

    const vx = offsetX + (visMinX - minX) * scale;
    const vy = offsetY + (visMinY - minY) * scale;
    const vw = visW * scale;
    const vh = visH * scale;

    ctx.strokeStyle = pTheme.minimap.viewportStroke;
    ctx.fillStyle = pTheme.minimap.viewportFill;
    ctx.lineWidth = 1;
    ctx.fillRect(vx, vy, vw, vh);
    ctx.strokeRect(vx, vy, vw, vh);

    ctx.restore();
  }

  private navigateFromEvent(e: PointerEvent): void {
    if (!this.lastTransform) {
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const { scale, offsetX, offsetY, minX, minY } = this.lastTransform;
    const worldX = (px - offsetX) / scale + minX;
    const worldY = (py - offsetY) / scale + minY;
    this.onNavigateWorld(worldX, worldY);
  }

  private bindPointer(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) {
        return;
      }
      this.isDragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.navigateFromEvent(e);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (this.isDragging) {
        this.navigateFromEvent(e);
      }
    });
    this.canvas.addEventListener('pointerup', () => {
      this.isDragging = false;
    });
    this.canvas.addEventListener('pointercancel', () => {
      this.isDragging = false;
    });
  }
}
