import type { FileCategory, GraphEdge, GraphNode, SymbolKind } from './types';

export interface LayoutNode {
  data: GraphNode;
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
  nodeByPath: Map<string, LayoutNode>;
  edges: GraphEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export const NODE_WIDTH = 246;
export const BASE_NODE_HEIGHT = 82;
const SYMBOL_ROW_HEIGHT = 17;
const MAX_VISIBLE_SYMBOLS = 6;
const NODE_GAP_X = 28;
const NODE_GAP_Y = 24;
const CLUSTER_PAD_X = 24;
const CLUSTER_PAD_TOP = 44;
const CLUSTER_PAD_BOTTOM = 24;
const CLUSTER_GAP_X = 64;
const CLUSTER_GAP_Y = 64;
const MAX_ROW_WIDTH = 1900;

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

export const SYMBOL_GLYPHS: Record<SymbolKind, string> = {
  function: 'ƒ',
  method: 'm',
  class: 'C',
  struct: 'S',
  interface: 'I',
  enum: 'E',
  component: '◈',
  const: 'c',
};

export function computeGraphLayout(nodes: GraphNode[], edges: GraphEdge[]): CanvasLayout {
  const nodeByPath = new Map<string, LayoutNode>();
  if (nodes.length === 0) {
    return {
      clusters: [],
      nodes: [],
      nodeByPath,
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 400, maxY: 300 },
    };
  }

  const byDir = new Map<string, GraphNode[]>();
  for (const node of nodes) {
    const dir = node.file.directory || '.';
    const list = byDir.get(dir);
    if (list) {
      list.push(node);
    } else {
      byDir.set(dir, [node]);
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
    group.sort((a, b) => a.file.name.localeCompare(b.file.name));

    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(group.length))));
    const rows = Math.ceil(group.length / cols);

    // Compute per-node height based on extracted AST symbols (capped)
    const nodeHeights = group.map((n) => {
      const symCount = Math.min(n.symbols.length, MAX_VISIBLE_SYMBOLS);
      return symCount > 0 ? BASE_NODE_HEIGHT + 10 + symCount * SYMBOL_ROW_HEIGHT : BASE_NODE_HEIGHT;
    });

    const rowHeights: number[] = Array(rows).fill(0);
    for (let i = 0; i < group.length; i++) {
      const r = Math.floor(i / cols);
      rowHeights[r] = Math.max(rowHeights[r], nodeHeights[i]);
    }

    const innerW = cols * NODE_WIDTH + (cols - 1) * NODE_GAP_X;
    const innerH =
      rowHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, rows - 1) * NODE_GAP_Y;
    const clusterW = innerW + CLUSTER_PAD_X * 2;
    const clusterH = innerH + CLUSTER_PAD_TOP + CLUSTER_PAD_BOTTOM;

    if (cursorX > 0 && cursorX + clusterW > MAX_ROW_WIDTH) {
      cursorX = 0;
      cursorY += rowHeight + CLUSTER_GAP_Y;
      rowHeight = 0;
    }

    const rowOffsets: number[] = [];
    let accY = 0;
    for (let r = 0; r < rows; r++) {
      rowOffsets.push(accY);
      accY += rowHeights[r] + NODE_GAP_Y;
    }

    const clusterNodes: LayoutNode[] = [];
    for (let i = 0; i < group.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const layoutNode: LayoutNode = {
        data: group[i],
        x: cursorX + CLUSTER_PAD_X + col * (NODE_WIDTH + NODE_GAP_X),
        y: cursorY + CLUSTER_PAD_TOP + rowOffsets[row],
        width: NODE_WIDTH,
        height: nodeHeights[i],
      };
      clusterNodes.push(layoutNode);
      allNodes.push(layoutNode);
      nodeByPath.set(group[i].file.relativePath, layoutNode);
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
    nodeByPath,
    edges,
    bounds: { minX, minY, maxX, maxY },
  };
}
