import type { FileCategory, ScannedFile } from './types';

export interface LayoutNode {
  file: ScannedFile;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutCluster {
  directory: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  nodes: LayoutNode[];
}

export interface CanvasLayout {
  clusters: LayoutCluster[];
  nodes: LayoutNode[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 74;
const NODE_GAP_X = 20;
const NODE_GAP_Y = 18;
const CLUSTER_PAD_X = 22;
const CLUSTER_PAD_TOP = 42;
const CLUSTER_PAD_BOTTOM = 22;
const CLUSTER_GAP_X = 48;
const CLUSTER_GAP_Y = 48;
const MAX_ROW_WIDTH = 1600;

export const CATEGORY_COLORS: Record<FileCategory, number> = {
  uiComponent: 0x3b82f6,
  pageOrEntry: 0x6366f1,
  apiClient: 0x06b6d4,
  routeOrRouter: 0xf59e0b,
  controllerOrHandler: 0xf97316,
  serviceOrDomain: 0x10b981,
  dataOrSchema: 0xa855f7,
  utility: 0x64748b,
  source: 0x60a5fa,
  config: 0x475569,
  test: 0x22c55e,
  generated: 0x334155,
  asset: 0x94a3b8,
  docs: 0x8b5cf6,
};

export const CATEGORY_LABELS: Record<FileCategory, string> = {
  uiComponent: 'UI',
  pageOrEntry: 'ENTRY',
  apiClient: 'API CLIENT',
  routeOrRouter: 'ROUTE',
  controllerOrHandler: 'CTRL',
  serviceOrDomain: 'SERVICE',
  dataOrSchema: 'DATA',
  utility: 'UTIL',
  source: 'SRC',
  config: 'CONFIG',
  test: 'TEST',
  generated: 'GEN',
  asset: 'ASSET',
  docs: 'DOCS',
};

export function computeDirectoryLayout(files: ScannedFile[]): CanvasLayout {
  if (files.length === 0) {
    return {
      clusters: [],
      nodes: [],
      bounds: { minX: 0, minY: 0, maxX: 400, maxY: 300 },
    };
  }

  const byDir = new Map<string, ScannedFile[]>();
  for (const file of files) {
    const dir = file.directory || '.';
    const list = byDir.get(dir);
    if (list) {
      list.push(file);
    } else {
      byDir.set(dir, [file]);
    }
  }

  const sortedDirs = Array.from(byDir.keys()).sort();
  const clusters: LayoutCluster[] = [];
  const allNodes: LayoutNode[] = [];

  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const dir of sortedDirs) {
    const group = byDir.get(dir)!;
    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(group.length))));
    const rows = Math.ceil(group.length / cols);

    const innerW = cols * NODE_WIDTH + (cols - 1) * NODE_GAP_X;
    const innerH = rows * NODE_HEIGHT + (rows - 1) * NODE_GAP_Y;
    const clusterW = innerW + CLUSTER_PAD_X * 2;
    const clusterH = innerH + CLUSTER_PAD_TOP + CLUSTER_PAD_BOTTOM;

    if (cursorX > 0 && cursorX + clusterW > MAX_ROW_WIDTH) {
      cursorX = 0;
      cursorY += rowHeight + CLUSTER_GAP_Y;
      rowHeight = 0;
    }

    const clusterNodes: LayoutNode[] = [];
    for (let i = 0; i < group.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const node: LayoutNode = {
        file: group[i],
        x: cursorX + CLUSTER_PAD_X + col * (NODE_WIDTH + NODE_GAP_X),
        y: cursorY + CLUSTER_PAD_TOP + row * (NODE_HEIGHT + NODE_GAP_Y),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      };
      clusterNodes.push(node);
      allNodes.push(node);
    }

    clusters.push({
      directory: dir,
      label: dir === '.' ? '/ (root)' : dir,
      x: cursorX,
      y: cursorY,
      width: clusterW,
      height: clusterH,
      nodes: clusterNodes,
    });

    minX = Math.min(minX, cursorX);
    minY = Math.min(minY, cursorY);
    maxX = Math.max(maxX, cursorX + clusterW);
    maxY = Math.max(maxY, cursorY + clusterH);

    cursorX += clusterW + CLUSTER_GAP_X;
    rowHeight = Math.max(rowHeight, clusterH);
  }

  return {
    clusters,
    nodes: allNodes,
    bounds: { minX, minY, maxX, maxY },
  };
}
