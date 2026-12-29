import type { GraphEdge, GraphNode } from './types';

export interface LayoutNode {
  data: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasLayout {
  nodes: LayoutNode[];
  nodeByPath: Map<string, LayoutNode>;
  edges: GraphEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export const CARD_WIDTH = 468;
export const CARD_HEADER_HEIGHT = 40;
export const CARD_FOOTER_HEIGHT = 26;
export const CARD_PAD_Y = 12;
export const CARD_LINE_HEIGHT = 14;
export const MAX_PREVIEW_LINES = 68;
const COLUMN_GAP_X = 120;
const ROW_GAP_Y = 52;

/**
 * Clean spacious multi-column layout where tall syntax-highlighted code cards
 * sit in dark negative space with sweeping bezier dependency wires between them.
 */
export function computeGraphLayout(nodes: GraphNode[], edges: GraphEdge[]): CanvasLayout {
  const nodeByPath = new Map<string, LayoutNode>();
  if (nodes.length === 0) {
    return {
      nodes: [],
      nodeByPath,
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 400, maxY: 300 },
    };
  }

  // Sort nodes so entry/UI/API files lean left and backends/services lean right
  const sorted = [...nodes].sort((a, b) => {
    const scoreA = roleColumnScore(a);
    const scoreB = roleColumnScore(b);
    if (scoreA !== scoreB) {
      return scoreA - scoreB;
    }
    return a.file.relativePath.localeCompare(b.file.relativePath);
  });

  const colCount = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(sorted.length * 0.8))));
  const colHeights: number[] = Array(colCount).fill(0);
  const allNodes: LayoutNode[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < sorted.length; i++) {
    const data = sorted[i];
    const lineCount = Math.max(
      4,
      Math.min(MAX_PREVIEW_LINES, data.previewLines.length || data.file.lineCount || 8)
    );
    const height = Math.round(
      CARD_HEADER_HEIGHT + CARD_PAD_Y * 2 + lineCount * CARD_LINE_HEIGHT + CARD_FOOTER_HEIGHT
    );

    // Place in the shortest column among the natural left-to-right flow
    let col = i % colCount;
    if (sorted.length > colCount) {
      let shortest = 0;
      for (let c = 1; c < colCount; c++) {
        if (colHeights[c] < colHeights[shortest]) {
          shortest = c;
        }
      }
      // Prefer natural role order for the first pass, shortest column after
      if (i >= colCount) {
        col = shortest;
      }
    }

    const x = col * (CARD_WIDTH + COLUMN_GAP_X);
    const y = colHeights[col];

    const layoutNode: LayoutNode = {
      data,
      x,
      y,
      width: CARD_WIDTH,
      height,
    };

    colHeights[col] += height + ROW_GAP_Y;
    allNodes.push(layoutNode);
    nodeByPath.set(data.file.relativePath, layoutNode);

    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + CARD_WIDTH);
    maxY = Math.max(maxY, y + height);
  }

  return {
    nodes: allNodes,
    nodeByPath,
    edges,
    bounds: { minX, minY, maxX, maxY },
  };
}

function roleColumnScore(node: GraphNode): number {
  switch (node.file.category) {
    case 'uiComponent':
    case 'pageOrEntry':
      return 0;
    case 'apiClient':
      return 1;
    case 'routeOrRouter':
      return 2;
    case 'controllerOrHandler':
      return 3;
    case 'serviceOrDomain':
      return 4;
    case 'dataOrSchema':
      return 5;
    default:
      return 2;
  }
}
