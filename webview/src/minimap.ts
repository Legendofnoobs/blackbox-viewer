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
  private readonly cacheCanvas: HTMLCanvasElement;
  private readonly cacheCtx: CanvasRenderingContext2D;
  private cacheKey = '';
  private cacheW = 0;
  private cacheH = 0;
  private cacheDpr = 1;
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
    this.cacheCanvas = document.createElement('canvas');
    this.cacheCtx = this.cacheCanvas.getContext('2d')!;
    this.bindPointer();
  }

  public invalidateCache(): void {
    this.cacheKey = '';
  }

  private buildSetKey(set?: Set<string>): string {
    if (!set || set.size === 0) {
      return '';
    }
    return Array.from(set).sort().join(',');
  }

  public render(state: MinimapState): void {
    // Skip painting when minimap is collapsed
    if (this.canvas.parentElement?.classList.contains('collapsed')) {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || 210;
    const h = this.canvas.clientHeight || 136;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }

    const theme: ThemeMode =
      state.theme ?? (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    const pTheme = getCanvasPalette(theme);
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!state.layout || state.layout.nodes.length === 0) {
      this.lastTransform = null;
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

    const nextKey = [
      state.layout.mode,
      state.layout.nodes.length,
      minX,
      minY,
      maxX,
      maxY,
      theme,
      pw,
      ph,
      this.buildSetKey(state.errorPaths),
      this.buildSetKey(state.livePaths),
      this.buildSetKey(state.tracedPaths),
      this.buildSetKey(state.searchMatchPaths),
      state.selectedPath ?? '',
    ].join('|');

    if (
      nextKey !== this.cacheKey ||
      this.cacheW !== pw ||
      this.cacheH !== ph ||
      this.cacheDpr !== dpr
    ) {
      this.cacheKey = nextKey;
      this.cacheW = pw;
      this.cacheH = ph;
      this.cacheDpr = dpr;
      this.cacheCanvas.width = pw;
      this.cacheCanvas.height = ph;
      const cctx = this.cacheCtx;
      cctx.save();
      cctx.scale(dpr, dpr);
      cctx.clearRect(0, 0, w, h);

      // Draw subtle zone boundaries in Groups and Auto views so spatial hierarchy reads on the minimap
      if (state.layout.mode === 'groups' || state.layout.mode === 'auto') {
        for (const s of state.layout.sections) {
          if (s.style !== 'zone') continue;
          const sx = offsetX + (s.x - minX) * scale;
          const sy = offsetY + (s.y - minY) * scale;
          const sw = Math.max(2, s.width * scale);
          const sh = Math.max(2, s.height * scale);
          if (s.variant === 'orphans') {
            cctx.setLineDash([2, 2]);
            cctx.strokeStyle = pTheme.mode === 'dark' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(24, 24, 27, 0.12)';
          } else {
            cctx.setLineDash([]);
            cctx.strokeStyle =
              s.variant === 'island'
                ? pTheme.mode === 'dark'
                  ? 'rgba(56, 189, 248, 0.24)'
                  : 'rgba(14, 116, 144, 0.24)'
                : pTheme.mode === 'dark'
                  ? 'rgba(255, 255, 255, 0.14)'
                  : 'rgba(24, 24, 27, 0.16)';
          }
          cctx.lineWidth = (s.depth ?? 0) === 0 ? 1 : 0.6;
          cctx.strokeRect(sx, sy, sw, sh);
        }
        cctx.setLineDash([]);
      }

      for (const node of state.layout.nodes) {
        const p = node.data.file.relativePath;
        const nx = offsetX + (node.x - minX) * scale;
        const ny = offsetY + (node.y - minY) * scale;
        const nw = Math.max(3, node.width * scale);
        const nh = Math.max(2, node.height * scale);
        const isLive = state.livePaths.has(p);
        const isErr = state.errorPaths.has(p);

        if (isLive) {
          cctx.fillStyle = pTheme.positive;
        } else if (isErr) {
          cctx.fillStyle = pTheme.negative;
        } else if (state.tracedPaths.has(p)) {
          cctx.fillStyle = pTheme.accent;
        } else if (state.searchMatchPaths?.has(p)) {
          cctx.fillStyle = pTheme.minimap.searchFill;
        } else if (node.isFolder) {
          cctx.fillStyle = pTheme.mode === 'dark' ? 'rgba(180, 180, 196, 0.45)' : 'rgba(82, 82, 91, 0.45)';
        } else {
          cctx.fillStyle = pTheme.minimap.defaultFill;
        }
        cctx.fillRect(nx, ny, nw, nh);

        if (node.isFolder) {
          cctx.strokeStyle = pTheme.mode === 'dark' ? 'rgba(228, 228, 231, 0.5)' : 'rgba(24, 24, 27, 0.45)';
          cctx.lineWidth = 0.75;
          cctx.strokeRect(nx, ny, nw, nh);
        }

        // Non-hue cue for colorblind users: crisp outline on errors
        if (isErr && !isLive) {
          cctx.strokeStyle = pTheme.textPrimary;
          cctx.lineWidth = 0.75;
          cctx.strokeRect(nx, ny, nw, nh);
        }
        if (state.selectedPath && p === state.selectedPath) {
          cctx.strokeStyle = pTheme.accent;
          cctx.lineWidth = 1.5;
          cctx.strokeRect(nx - 1, ny - 1, nw + 2, nh + 2);
        }
      }
      cctx.restore();
    }

    ctx.drawImage(this.cacheCanvas, 0, 0, w, h);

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
