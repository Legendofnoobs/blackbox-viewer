import type { FileCategory, GraphEdge, GraphNode } from './types';

export type LayoutMode = 'flow' | 'groups' | 'auto';

export interface LayoutNode {
  data: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutSection {
  id: string;
  label: string;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
  style: 'column' | 'zone';
}

export interface CanvasLayout {
  mode: LayoutMode;
  nodes: LayoutNode[];
  sections: LayoutSection[];
  nodeByPath: Map<string, LayoutNode>;
  edges: GraphEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export const CARD_WIDTH = 468;
export const CARD_HEADER_HEIGHT = 40;
export const CARD_FOOTER_HEIGHT = 26;
export const CARD_PAD_Y = 12;
export const CARD_LINE_HEIGHT = 14;
export const MAX_PREVIEW_LINES = 42;

const COLUMN_GAP_X = 116;
const ROW_GAP_Y = 42;
const SECTION_PAD_X = 28;
const SECTION_PAD_TOP = 52;
const SECTION_PAD_BOTTOM = 28;
const SECTION_GAP_X = 64;
const SECTION_GAP_Y = 64;

function measureCardHeight(node: GraphNode): number {
  const lineCount = Math.max(
    4,
    Math.min(MAX_PREVIEW_LINES, node.previewLines.length || node.file.lineCount || 8)
  );
  return Math.round(
    CARD_HEADER_HEIGHT + CARD_PAD_Y * 2 + lineCount * CARD_LINE_HEIGHT + CARD_FOOTER_HEIGHT
  );
}

export function computeGraphLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  mode: LayoutMode = 'flow'
): CanvasLayout {
  if (nodes.length === 0) {
    return {
      mode,
      nodes: [],
      sections: [],
      nodeByPath: new Map(),
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 400, maxY: 300 },
    };
  }

  switch (mode) {
    case 'groups':
      return layoutByGroups(nodes, edges);
    case 'auto':
      return layoutByTopology(nodes, edges);
    case 'flow':
    default:
      return layoutByFlowLayers(nodes, edges);
  }
}

function finalizeLayout(
  mode: LayoutMode,
  nodes: LayoutNode[],
  sections: LayoutSection[],
  edges: GraphEdge[]
): CanvasLayout {
  const nodeByPath = new Map<string, LayoutNode>();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    nodeByPath.set(n.data.file.relativePath, n);
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }

  for (const s of sections) {
    minX = Math.min(minX, s.x);
    minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.width);
    maxY = Math.max(maxY, s.y + s.height);
  }

  return {
    mode,
    nodes,
    sections,
    nodeByPath,
    edges,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * 1. FLOW: Left-to-right architectural swimlanes (UI -> API -> Route -> Ctrl -> Service -> Data).
 */
const FLOW_LAYERS: { id: string; label: string; categories: FileCategory[] }[] = [
  { id: 'ui', label: '01  UI & ENTRY', categories: ['uiComponent', 'pageOrEntry'] },
  { id: 'api', label: '02  API CLIENTS', categories: ['apiClient'] },
  { id: 'route', label: '03  ROUTES', categories: ['routeOrRouter'] },
  { id: 'ctrl', label: '04  CONTROLLERS', categories: ['controllerOrHandler'] },
  { id: 'svc', label: '05  SERVICES', categories: ['serviceOrDomain'] },
  { id: 'data', label: '06  DATA & SCHEMA', categories: ['dataOrSchema'] },
  { id: 'other', label: '07  SHARED / UTIL', categories: ['utility', 'source', 'config', 'test', 'generated', 'asset', 'docs'] },
];

function layoutByFlowLayers(nodes: GraphNode[], edges: GraphEdge[]): CanvasLayout {
  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];
  let cursorX = 0;

  for (const layer of FLOW_LAYERS) {
    const group = nodes
      .filter((n) => layer.categories.includes(n.file.category))
      .sort((a, b) => a.file.relativePath.localeCompare(b.file.relativePath));

    if (group.length === 0) {
      continue;
    }

    const colW = CARD_WIDTH + SECTION_PAD_X * 2;
    let y = SECTION_PAD_TOP;

    for (const data of group) {
      const h = measureCardHeight(data);
      placed.push({
        data,
        x: cursorX + SECTION_PAD_X,
        y,
        width: CARD_WIDTH,
        height: h,
      });
      y += h + ROW_GAP_Y;
    }

    const totalH = y - ROW_GAP_Y + SECTION_PAD_BOTTOM;
    sections.push({
      id: layer.id,
      label: layer.label,
      count: group.length,
      x: cursorX,
      y: 0,
      width: colW,
      height: totalH,
      style: 'column',
    });

    cursorX += colW + COLUMN_GAP_X - SECTION_PAD_X;
  }

  return finalizeLayout('flow', placed, sections, edges);
}

/**
 * 2. GROUPS: Minimal hairline app/folder zones (ideal for monorepos & microservices).
 */
function layoutByGroups(nodes: GraphNode[], edges: GraphEdge[]): CanvasLayout {
  const byGroup = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    const seg = n.file.directory ? n.file.directory.split('/')[0] : 'root';
    const list = byGroup.get(seg);
    if (list) {
      list.push(n);
    } else {
      byGroup.set(seg, [n]);
    }
  }

  const keys = Array.from(byGroup.keys()).sort();
  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];

  let cursorX = 0;
  let cursorY = 0;
  let rowH = 0;
  const maxRowW = 2400;

  for (const key of keys) {
    const group = byGroup.get(key)!.sort((a, b) => a.file.relativePath.localeCompare(b.file.relativePath));
    const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(group.length))));
    const colHeights = Array(cols).fill(0);
    const localNodes: LayoutNode[] = [];

    for (let i = 0; i < group.length; i++) {
      const data = group[i];
      const h = measureCardHeight(data);
      let col = 0;
      for (let c = 1; c < cols; c++) {
        if (colHeights[c] < colHeights[col]) {
          col = c;
        }
      }
      localNodes.push({
        data,
        x: SECTION_PAD_X + col * (CARD_WIDTH + 48),
        y: SECTION_PAD_TOP + colHeights[col],
        width: CARD_WIDTH,
        height: h,
      });
      colHeights[col] += h + ROW_GAP_Y;
    }

    const usedCols = Math.min(cols, group.length);
    const zoneW = SECTION_PAD_X * 2 + usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * 48;
    const zoneH = SECTION_PAD_TOP + Math.max(...colHeights) - ROW_GAP_Y + SECTION_PAD_BOTTOM;

    if (cursorX > 0 && cursorX + zoneW > maxRowW) {
      cursorX = 0;
      cursorY += rowH + SECTION_GAP_Y;
      rowH = 0;
    }

    for (const ln of localNodes) {
      placed.push({ ...ln, x: ln.x + cursorX, y: ln.y + cursorY });
    }

    sections.push({
      id: `group:${key}`,
      label: key.toUpperCase(),
      count: group.length,
      x: cursorX,
      y: cursorY,
      width: zoneW,
      height: zoneH,
      style: 'zone',
    });

    cursorX += zoneW + SECTION_GAP_X;
    rowH = Math.max(rowH, zoneH);
  }

  return finalizeLayout('groups', placed, sections, edges);
}

/**
 * 3. AUTO (Topology): Groups connected components into caller->callee islands,
 *    putting unreferenced files in a quiet shelf below.
 */
function layoutByTopology(nodes: GraphNode[], edges: GraphEdge[]): CanvasLayout {
  const byPath = new Map<string, GraphNode>(nodes.map((n) => [n.file.relativePath, n]));
  const adj = new Map<string, Set<string>>();
  const outAdj = new Map<string, Set<string>>();
  const inCount = new Map<string, number>();

  for (const n of nodes) {
    adj.set(n.file.relativePath, new Set());
    outAdj.set(n.file.relativePath, new Set());
    inCount.set(n.file.relativePath, 0);
  }

  for (const e of edges) {
    if (!byPath.has(e.source) || !byPath.has(e.target)) {
      continue;
    }
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
    outAdj.get(e.source)!.add(e.target);
    inCount.set(e.target, (inCount.get(e.target) ?? 0) + 1);
  }

  const visited = new Set<string>();
  const islands: GraphNode[][] = [];
  const orphans: GraphNode[] = [];

  for (const n of nodes) {
    const p = n.file.relativePath;
    if (visited.has(p)) {
      continue;
    }
    if (adj.get(p)!.size === 0) {
      visited.add(p);
      orphans.push(n);
      continue;
    }
    const queue = [p];
    visited.add(p);
    const comp: GraphNode[] = [];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(byPath.get(curr)!);
      for (const nxt of adj.get(curr)!) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    islands.push(comp);
  }

  // Largest islands first
  islands.sort((a, b) => b.length - a.length);

  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];
  let cursorY = 0;

  islands.forEach((comp, idx) => {
    const compPaths = new Set(comp.map((n) => n.file.relativePath));
    // Assign BFS depth from entry nodes (lowest in-degree in this component)
    const roots = comp
      .filter((n) => (inCount.get(n.file.relativePath) ?? 0) === 0)
      .map((n) => n.file.relativePath);
    if (roots.length === 0) {
      roots.push(comp[0].file.relativePath);
    }

    const depth = new Map<string, number>();
    const q: string[] = [];
    for (const r of roots) {
      depth.set(r, 0);
      q.push(r);
    }
    while (q.length > 0) {
      const curr = q.shift()!;
      const d = depth.get(curr)!;
      for (const nxt of outAdj.get(curr)!) {
        if (compPaths.has(nxt) && !depth.has(nxt)) {
          depth.set(nxt, d + 1);
          q.push(nxt);
        }
      }
    }
    for (const n of comp) {
      if (!depth.has(n.file.relativePath)) {
        depth.set(n.file.relativePath, 0);
      }
    }

    const byDepth = new Map<number, GraphNode[]>();
    for (const n of comp) {
      const d = depth.get(n.file.relativePath)!;
      const list = byDepth.get(d);
      if (list) {
        list.push(n);
      } else {
        byDepth.set(d, [n]);
      }
    }

    const depthKeys = Array.from(byDepth.keys()).sort((a, b) => a - b);
    let maxColH = 0;
    let colX = SECTION_PAD_X;

    for (const d of depthKeys) {
      const colNodes = byDepth.get(d)!;
      let y = cursorY + SECTION_PAD_TOP;
      for (const data of colNodes) {
        const h = measureCardHeight(data);
        placed.push({ data, x: colX, y, width: CARD_WIDTH, height: h });
        y += h + ROW_GAP_Y;
      }
      maxColH = Math.max(maxColH, y - cursorY - ROW_GAP_Y);
      colX += CARD_WIDTH + COLUMN_GAP_X;
    }

    const zoneW = colX - COLUMN_GAP_X + SECTION_PAD_X;
    const zoneH = maxColH + SECTION_PAD_BOTTOM;
    sections.push({
      id: `island:${idx}`,
      label: `CONNECTED FLOW ${idx + 1}`,
      count: comp.length,
      x: 0,
      y: cursorY,
      width: zoneW,
      height: zoneH,
      style: 'zone',
    });

    cursorY += zoneH + SECTION_GAP_Y;
  });

  if (orphans.length > 0) {
    const cols = Math.min(4, Math.max(1, orphans.length));
    const colHeights = Array(cols).fill(0);
    for (let i = 0; i < orphans.length; i++) {
      const data = orphans[i];
      const h = measureCardHeight(data);
      const col = i % cols;
      placed.push({
        data,
        x: SECTION_PAD_X + col * (CARD_WIDTH + 48),
        y: cursorY + SECTION_PAD_TOP + colHeights[col],
        width: CARD_WIDTH,
        height: h,
      });
      colHeights[col] += h + ROW_GAP_Y;
    }
    const zoneW = SECTION_PAD_X * 2 + cols * CARD_WIDTH + Math.max(0, cols - 1) * 48;
    const zoneH = SECTION_PAD_TOP + Math.max(...colHeights) - ROW_GAP_Y + SECTION_PAD_BOTTOM;
    sections.push({
      id: 'orphans',
      label: 'STANDALONE / UNREFERENCED',
      count: orphans.length,
      x: 0,
      y: cursorY,
      width: zoneW,
      height: zoneH,
      style: 'zone',
    });
  }

  return finalizeLayout('auto', placed, sections, edges);
}
