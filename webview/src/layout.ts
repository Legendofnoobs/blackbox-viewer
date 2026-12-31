import type { FileCategory, GraphEdge, GraphNode } from './types';

export type LayoutMode = 'flow' | 'groups' | 'auto' | 'treemap';

export interface LayoutNode {
  data: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
  isFolder?: boolean;
  folderPath?: string;
  folderFileCount?: number;
  folderDirectFileCount?: number;
  folderTotalLines?: number;
  folderModifiedCount?: number;
  folderCycleCount?: number;
  folderBackwardsCount?: number;
  folderRuleViolationCount?: number;
  folderUnreferencedCount?: number;
  folderLanguages?: Array<{ language: string; count: number }>;
  folderDescendantPaths?: string[];
}

export interface LayoutSection {
  id: string;
  label: string;
  count: number;
  directCount?: number;
  childFolderCount?: number;
  descendantPaths?: string[];
  variant?: 'folder' | 'island' | 'orphans';
  x: number;
  y: number;
  width: number;
  height: number;
  style: 'column' | 'zone';
  depth?: number;
  folderPath?: string;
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
export const CARD_SUMMARY_HEIGHT = 20;
export const CARD_FOOTER_HEIGHT = 26;
export const CARD_PAD_Y = 12;
export const CARD_LINE_HEIGHT = 14;
export const MAX_PREVIEW_LINES = 60;
export const CARD_WRAP_CHARS = 62;

export interface FoldState {
  globalFold: boolean;
  foldedPaths: Set<string>;
  /** Max visual lines shown per unfolded card, or null/undefined to show all lines. */
  maxPreviewLines?: number | null;
  /** Extra visual lines added by inline unified diff deletions per file. */
  extraVisualLinesByPath?: Map<string, number>;
}

/**
 * Estimates monospace visual column width (CJK / wide / emoji glyphs count as 2 columns).
 */
function charColWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x2fffd))
  ) {
    return 2;
  }
  return 1;
}

function visualLength(str: string): number {
  let cols = 0;
  for (const ch of str) {
    cols += charColWidth(ch);
  }
  return cols;
}

function sliceByCols(str: string, maxCols: number): { head: string; tail: string } {
  let cols = 0;
  let idx = 0;
  for (const ch of str) {
    const w = charColWidth(ch);
    if (cols + w > maxCols && idx > 0) {
      return { head: str.slice(0, idx), tail: str.slice(idx) };
    }
    cols += w;
    idx += ch.length;
  }
  return { head: str, tail: '' };
}

/**
 * Wraps a single source line into visual chunks using column width so ASCII,
 * CJK, and emoji code stays readable inside cards without clipping.
 */
export function wrapCodeLine(line: string, maxChars: number = CARD_WRAP_CHARS): string[] {
  if (!line) {
    return [line];
  }
  // Fast path: skip per-codepoint width scan when line fits and is pure ASCII
  if (line.length <= maxChars) {
    let ascii = true;
    for (let i = 0; i < line.length; i++) {
      if (line.charCodeAt(i) > 127) {
        ascii = false;
        break;
      }
    }
    if (ascii) {
      return [line];
    }
  }
  if (visualLength(line) <= maxChars) {
    return [line];
  }
  const chunks: string[] = [];
  const indentMatch = line.match(/^\s*/);
  const baseIndent = indentMatch ? indentMatch[0].slice(0, 12) : '';
  const contIndent = baseIndent.length + 2 < maxChars - 12 ? `${baseIndent}  ` : baseIndent;
  let remaining = line;
  let first = true;

  while (remaining.length > 0) {
    const limit = first ? maxChars : Math.max(20, maxChars - visualLength(contIndent));
    if (visualLength(remaining) <= limit) {
      chunks.push(first ? remaining : `${contIndent}${remaining.trimStart()}`);
      break;
    }
    const { head } = sliceByCols(remaining, limit);
    let breakAt = head.length;
    const softIdx = Math.max(
      head.lastIndexOf(' '),
      head.lastIndexOf(','),
      head.lastIndexOf('('),
      head.lastIndexOf(';'),
      head.lastIndexOf('.')
    );
    if (softIdx >= Math.floor(head.length * 0.45)) {
      breakAt = softIdx + 1;
    }
    const piece = remaining.slice(0, breakAt).trimEnd();
    chunks.push(first ? piece : `${contIndent}${piece.trimStart()}`);
    remaining = remaining.slice(breakAt);
    first = false;
  }

  return chunks;
}

const COLUMN_GAP_X = 116;
const ROW_GAP_Y = 42;
const SECTION_PAD_X = 28;
const SECTION_PAD_TOP = 52;
const SECTION_PAD_BOTTOM = 28;
const SECTION_GAP_X = 64;
const SECTION_GAP_Y = 64;
const CARD_GAP_X = 40;

interface BoxSize {
  width: number;
  height: number;
}

interface PackedBoxes {
  width: number;
  height: number;
  positions: { x: number; y: number }[];
}

interface SkylineSegment {
  x: number;
  y: number;
  w: number;
}

interface NodeCluster {
  label: string;
  nodes: GraphNode[];
}

function getDirSegments(node: GraphNode): string[] {
  return node.file.directory ? node.file.directory.split('/').filter(Boolean) : [];
}

/**
 * Splits large sets of nodes into semantic directory/category clusters so
 * giant components or skewed swimlanes scatter into readable islands.
 */
function splitIntoDirectoryClusters(
  items: GraphNode[],
  depth: number,
  fallbackLabel: string,
  maxClusterSize: number = 26
): NodeCluster[] {
  if (items.length <= maxClusterSize) {
    return [{ label: fallbackLabel, nodes: items }];
  }

  const byKey = new Map<string, GraphNode[]>();
  for (const n of items) {
    const segs = getDirSegments(n);
    const key =
      segs.length >= depth
        ? segs.slice(0, depth).join('/')
        : segs.length > 0
          ? segs.join('/')
          : 'Root files';
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.push(n);
    } else {
      byKey.set(key, [n]);
    }
  }

  if (byKey.size === 1) {
    const canGoDeeper = items.some((n) => getDirSegments(n).length > depth);
    if (canGoDeeper && depth < 6) {
      return splitIntoDirectoryClusters(items, depth + 1, fallbackLabel, maxClusterSize);
    }
    const byCat = new Map<string, GraphNode[]>();
    for (const n of items) {
      const cat = n.file.category;
      const bucket = byCat.get(cat);
      if (bucket) {
        bucket.push(n);
      } else {
        byCat.set(cat, [n]);
      }
    }
    if (byCat.size > 1) {
      return Array.from(byCat.entries()).map(([cat, list]) => ({
        label: `${fallbackLabel} · ${cat}`,
        nodes: list,
      }));
    }
    return [{ label: fallbackLabel, nodes: items }];
  }

  const out: NodeCluster[] = [];
  for (const [key, list] of byKey.entries()) {
    const canGoDeeper =
      list.length > maxClusterSize && list.some((n) => getDirSegments(n).length > depth);
    if (canGoDeeper && depth < 6) {
      out.push(...splitIntoDirectoryClusters(list, depth + 1, key, maxClusterSize));
    } else {
      out.push({ label: key, nodes: list });
    }
  }
  return out;
}

/**
 * Deterministically scatters heterogeneous boxes along a golden-angle elliptical
 * spiral with guaranteed minimum clearance and zero overlaps.
 */
function scatterBoxesSpiral(
  boxes: BoxSize[],
  gap: number,
  aspectX: number = 1.48
): PackedBoxes {
  if (boxes.length === 0) {
    return { width: 0, height: 0, positions: [] };
  }
  if (boxes.length === 1) {
    return { width: boxes[0].width, height: boxes[0].height, positions: [{ x: 0, y: 0 }] };
  }

  const placedRects: { x: number; y: number; w: number; h: number }[] = [];
  const rawPositions: { x: number; y: number }[] = [];
  const goldenAngle = 2.399963229728653;
  const totalBoxArea = boxes.reduce((s, b) => s + (b.width + gap) * (b.height + gap), 0);
  const radiusStep = Math.max(96, Math.round(Math.sqrt(totalBoxArea) * 0.022));

  const collides = (x: number, y: number, w: number, h: number): boolean => {
    for (const r of placedRects) {
      if (x < r.x + r.w + gap && x + w + gap > r.x && y < r.y + r.h + gap && y + h + gap > r.y) {
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    if (i === 0) {
      const x = Math.round(-box.width / 2);
      const y = Math.round(-box.height / 2);
      rawPositions.push({ x, y });
      placedRects.push({ x, y, w: box.width, h: box.height });
      continue;
    }
    const startAngle = i * goldenAngle;
    let chosenX = 0;
    let chosenY = 0;
    for (let step = 1; step < 2500; step++) {
      const r = step * radiusStep;
      const angle = startAngle + step * 0.42;
      const cx = Math.cos(angle) * r * aspectX;
      const cy = Math.sin(angle) * r;
      const x = Math.round(cx - box.width / 2);
      const y = Math.round(cy - box.height / 2);
      if (!collides(x, y, box.width, box.height)) {
        chosenX = x;
        chosenY = y;
        break;
      }
    }
    rawPositions.push({ x: chosenX, y: chosenY });
    placedRects.push({ x: chosenX, y: chosenY, w: box.width, h: box.height });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < boxes.length; i++) {
    minX = Math.min(minX, rawPositions[i].x);
    minY = Math.min(minY, rawPositions[i].y);
    maxX = Math.max(maxX, rawPositions[i].x + boxes[i].width);
    maxY = Math.max(maxY, rawPositions[i].y + boxes[i].height);
  }

  return {
    width: maxX - minX,
    height: maxY - minY,
    positions: rawPositions.map((p) => ({ x: p.x - minX, y: p.y - minY })),
  };
}

/**
 * Picks a column count for a masonry grid of fixed-width cards that targets a
 * balanced 2D aspect ratio using the actual measured card heights.
 */
function chooseCardGridCols(
  heights: number[],
  gapX: number,
  gapY: number,
  targetAspect: number,
  maxCols: number = 12,
  minCols: number = 1
): number {
  const n = heights.length;
  if (n <= 1) {
    return 1;
  }
  const limit = Math.min(n, maxCols);
  const floorCols = Math.min(limit, Math.max(1, minCols));
  const totalH = heights.reduce((sum, h) => sum + h + gapY, 0);
  const colStep = CARD_WIDTH + gapX;
  const est = Math.sqrt((targetAspect * totalH) / colStep);
  const candidates = new Set<number>();
  for (let delta = -2; delta <= 2; delta++) {
    candidates.add(Math.max(floorCols, Math.min(limit, Math.round(est) + delta)));
  }
  candidates.add(Math.max(floorCols, Math.min(limit, Math.ceil(Math.sqrt(n)))));

  let bestCols = floorCols;
  let bestScore = Infinity;
  const usedArea = heights.reduce((sum, h) => sum + CARD_WIDTH * h, 0);

  for (const cols of candidates) {
    const colHeights = new Array<number>(cols).fill(0);
    for (const h of heights) {
      let shortest = 0;
      for (let c = 1; c < cols; c++) {
        if (colHeights[c] < colHeights[shortest]) {
          shortest = c;
        }
      }
      colHeights[shortest] += h + gapY;
    }
    const usedCols = colHeights.filter((ch) => ch > 0).length;
    const w = usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * gapX;
    const h = Math.max(1, Math.max(...colHeights) - gapY);
    const aspectErr = Math.abs(Math.log(w / h / targetAspect));
    const fillRatio = Math.min(1, usedArea / (w * h));
    const score = aspectErr + 0.55 * (1 - fillRatio);
    if (score < bestScore) {
      bestScore = score;
      bestCols = usedCols;
    }
  }

  return bestCols;
}

/**
 * Deterministic bottom-left skyline 2D bin-packer. Guarantees zero overlap and
 * avoids tall empty canyons when sibling boxes have very different heights.
 */
function packBoxesSkyline(boxes: BoxSize[], gap: number, maxWidth: number): PackedBoxes {
  if (boxes.length === 0) {
    return { width: 0, height: 0, positions: [] };
  }
  if (boxes.length === 1) {
    return { width: boxes[0].width, height: boxes[0].height, positions: [{ x: 0, y: 0 }] };
  }

  const maxBoxW = boxes.reduce((m, b) => Math.max(m, b.width), 0);
  const skylineW = Math.ceil(Math.max(maxWidth, maxBoxW)) + gap;
  let skyline: SkylineSegment[] = [{ x: 0, y: 0, w: skylineW }];
  const positions: { x: number; y: number }[] = [];
  let actualW = 0;
  let actualH = 0;

  for (const box of boxes) {
    const bw = Math.ceil(box.width) + gap;
    const bh = Math.ceil(box.height) + gap;

    let bestX = 0;
    let bestY = Infinity;

    for (let i = 0; i < skyline.length; i++) {
      const startX = skyline[i].x;
      if (startX + bw > skylineW) {
        break;
      }
      let spanW = 0;
      let maxY = 0;
      for (let j = i; j < skyline.length && spanW < bw; j++) {
        spanW += skyline[j].w;
        if (skyline[j].y > maxY) {
          maxY = skyline[j].y;
        }
      }
      if (spanW >= bw && (maxY < bestY || (maxY === bestY && startX < bestX))) {
        bestY = maxY;
        bestX = startX;
      }
    }

    positions.push({ x: bestX, y: bestY });
    actualW = Math.max(actualW, bestX + box.width);
    actualH = Math.max(actualH, bestY + box.height);

    const endX = bestX + bw;
    const newY = bestY + bh;
    const next: SkylineSegment[] = [];
    let inserted = false;

    for (const seg of skyline) {
      const segEnd = seg.x + seg.w;
      if (segEnd <= bestX) {
        next.push(seg);
        continue;
      }
      if (seg.x >= endX) {
        if (!inserted) {
          next.push({ x: bestX, y: newY, w: bw });
          inserted = true;
        }
        next.push(seg);
        continue;
      }
      if (seg.x < bestX) {
        next.push({ x: seg.x, y: seg.y, w: bestX - seg.x });
      }
      if (!inserted) {
        next.push({ x: bestX, y: newY, w: bw });
        inserted = true;
      }
      if (segEnd > endX) {
        next.push({ x: endX, y: seg.y, w: segEnd - endX });
      }
    }
    if (!inserted) {
      next.push({ x: bestX, y: newY, w: bw });
    }

    skyline = [];
    for (const seg of next) {
      if (seg.w <= 0) {
        continue;
      }
      const prev = skyline[skyline.length - 1];
      if (prev && prev.y === seg.y) {
        prev.w += seg.w;
      } else {
        skyline.push({ ...seg });
      }
    }
  }

  return { width: actualW, height: actualH, positions };
}

/**
 * Packs a list of heterogeneous 2D boxes into a balanced widescreen footprint
 * by testing a small set of candidate skyline widths around sqrt(area * aspect).
 */
function packBoxesBalanced(
  boxes: BoxSize[],
  gap: number,
  targetAspect: number,
  minWidth: number = 0
): PackedBoxes {
  if (boxes.length === 0) {
    return { width: 0, height: 0, positions: [] };
  }
  if (boxes.length === 1) {
    return { width: boxes[0].width, height: boxes[0].height, positions: [{ x: 0, y: 0 }] };
  }

  let maxChildW = 0;
  let sumChildW = 0;
  let totalArea = 0;
  let usedArea = 0;
  for (const b of boxes) {
    maxChildW = Math.max(maxChildW, b.width);
    sumChildW += b.width;
    totalArea += (b.width + gap) * (b.height + gap);
    usedArea += b.width * b.height;
  }
  sumChildW += (boxes.length - 1) * gap;

  const idealW = Math.max(maxChildW, minWidth, Math.sqrt(totalArea * targetAspect));
  const multipliers = boxes.length > 120 ? [1.0, 1.25] : [0.85, 1.0, 1.2, 1.45];
  const widths = new Set<number>();
  for (const mult of multipliers) {
    const w = Math.round(Math.max(maxChildW, Math.min(sumChildW, idealW * mult)));
    widths.add(w);
  }
  if (boxes.length <= 6) {
    widths.add(Math.ceil(sumChildW));
  }

  let best: PackedBoxes | null = null;
  let bestScore = Infinity;

  for (const candW of widths) {
    const packed = packBoxesSkyline(boxes, gap, candW);
    const w = Math.max(1, packed.width);
    const h = Math.max(1, packed.height);
    const aspectErr = Math.abs(Math.log(w / h / targetAspect));
    const fillRatio = Math.min(1, usedArea / (w * h));
    const score = aspectErr + 0.6 * (1 - fillRatio);
    if (score < bestScore) {
      bestScore = score;
      best = packed;
    }
  }

  return best!;
}

function isNodeFolded(node: GraphNode, foldState?: FoldState): boolean {
  if (!foldState) {
    return false;
  }
  return foldState.globalFold || foldState.foldedPaths.has(node.file.relativePath);
}

function measureCardHeight(node: GraphNode, foldState?: FoldState): number {
  const folded = isNodeFolded(node, foldState);
  const maxLines =
    foldState?.maxPreviewLines != null && foldState.maxPreviewLines > 0
      ? foldState.maxPreviewLines
      : null;
  let visualLines = 0;
  if (folded) {
    const importRow = node.imports.length > 0 ? 1 : 0;
    const symRows = node.symbols.length;
    visualLines = Math.max(3, Math.min(16, importRow + symRows));
  } else if (node.previewLines.length > 0) {
    for (const line of node.previewLines) {
      visualLines += wrapCodeLine(line).length;
      if (maxLines !== null && visualLines >= maxLines) {
        visualLines = maxLines;
        break;
      }
    }
  } else {
    visualLines = node.file.lineCount || 8;
  }
  if (!folded) {
    const extra = foldState?.extraVisualLinesByPath?.get(node.file.relativePath) ?? 0;
    if (extra > 0) {
      visualLines = maxLines !== null ? Math.min(maxLines, visualLines + extra) : visualLines + extra;
    }
  }
  const lineCount = folded
    ? visualLines
    : maxLines !== null
      ? Math.max(4, Math.min(maxLines, visualLines))
      : Math.max(4, visualLines);
  return Math.round(
    CARD_HEADER_HEIGHT + CARD_PAD_Y * 2 + lineCount * CARD_LINE_HEIGHT + CARD_FOOTER_HEIGHT
  );
}

export { measureCardHeight };

export function computeGraphLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  mode: LayoutMode = 'auto',
  collapsedFolders: Set<string> = new Set(),
  foldState?: FoldState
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
      return layoutByGroups(nodes, edges, collapsedFolders, foldState);
    case 'auto':
      return layoutByTopology(nodes, edges, foldState);
    case 'treemap':
      return layoutByTreemap(nodes, edges);
    case 'flow':
    default:
      return layoutByFlowLayers(nodes, edges, foldState);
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
  { id: 'ui', label: 'UI & entry', categories: ['uiComponent', 'pageOrEntry'] },
  { id: 'api', label: 'API clients', categories: ['apiClient'] },
  { id: 'route', label: 'Routes', categories: ['routeOrRouter'] },
  { id: 'ctrl', label: 'Controllers', categories: ['controllerOrHandler'] },
  { id: 'svc', label: 'Services', categories: ['serviceOrDomain'] },
  { id: 'data', label: 'Data & schema', categories: ['dataOrSchema'] },
  { id: 'other', label: 'Shared & utils', categories: ['utility', 'source', 'config', 'test', 'generated', 'asset', 'docs'] },
];

function layoutByFlowLayers(
  nodes: GraphNode[],
  edges: GraphEdge[],
  foldState?: FoldState
): CanvasLayout {
  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];
  const columns: { layer: (typeof FLOW_LAYERS)[number]; group: GraphNode[] }[] = [];

  for (const layer of FLOW_LAYERS) {
    const group = nodes
      .filter((n) => layer.categories.includes(n.file.category))
      .sort((a, b) => a.file.relativePath.localeCompare(b.file.relativePath));
    if (group.length > 0) {
      columns.push({ layer, group });
    }
  }

  // Build adjacency maps for barycenter crossing reduction (2 sweeps)
  const neighbors = new Map<string, string[]>();
  const addAdj = (a: string, b: string) => {
    const list = neighbors.get(a);
    if (list) {
      list.push(b);
    } else {
      neighbors.set(a, [b]);
    }
  };
  for (const e of edges) {
    if (e.source !== e.target) {
      addAdj(e.source, e.target);
      addAdj(e.target, e.source);
    }
  }

  const orderIndex = new Map<string, number>();
  const nodeColIndex = new Map<string, number>();
  const syncRanks = () => {
    orderIndex.clear();
    nodeColIndex.clear();
    columns.forEach((col, ci) => {
      col.group.forEach((n, idx) => {
        const rank = col.group.length === 1 ? 0.5 : idx / (col.group.length - 1);
        orderIndex.set(n.file.relativePath, rank);
        nodeColIndex.set(n.file.relativePath, ci);
      });
    });
  };
  syncRanks();

  for (let pass = 0; pass < 2; pass++) {
    const indices =
      pass % 2 === 0
        ? columns.map((_, i) => i)
        : columns.map((_, i) => columns.length - 1 - i);
    for (const ci of indices) {
      const col = columns[ci];
      if (col.group.length <= 1) {
        continue;
      }
      const scored = col.group.map((n, origIdx) => {
        const adj = neighbors.get(n.file.relativePath);
        const fallback = col.group.length === 1 ? 0.5 : origIdx / (col.group.length - 1);
        if (!adj || adj.length === 0) {
          return { n, score: fallback };
        }
        let sum = 0;
        let cnt = 0;
        for (const other of adj) {
          // Ignore same-column neighbors during barycenter scoring
          if (nodeColIndex.get(other) === ci) {
            continue;
          }
          const r = orderIndex.get(other);
          if (r !== undefined) {
            sum += r;
            cnt++;
          }
        }
        return {
          n,
          score: cnt > 0 ? sum / cnt : fallback,
        };
      });
      scored.sort((a, b) => a.score - b.score || a.n.file.relativePath.localeCompare(b.n.file.relativePath));
      col.group = scored.map((s) => s.n);
      syncRanks();
    }
  }

  const isLarge = nodes.length > 24;
  const flowCardGapX = isLarge ? 160 : 64;
  const flowRowGapY = isLarge ? 120 : 56;
  const flowLayerGapX = isLarge ? 480 : 140;
  const flowClusterGap = 320;
  const flowPadX = isLarge ? 48 : SECTION_PAD_X;

  interface FlowLayerBox {
    layer: (typeof FLOW_LAYERS)[number];
    count: number;
    width: number;
    height: number;
    nodes: LayoutNode[];
  }

  const flowLayerBoxes: FlowLayerBox[] = [];
  const largeLayerCount = columns.filter(({ group }) => group.length > 20).length;
  const swimlaneAspectX = largeLayerCount >= 5 ? 0.45 : largeLayerCount >= 3 ? 0.65 : 0.9;

  for (const { layer, group } of columns) {
    // Large layers split into directory clusters and scatter organically inside their swimlane
    if (isLarge && group.length > 20) {
      const subClusters = splitIntoDirectoryClusters(group, 1, layer.label, 24);
      subClusters.sort((a, b) => b.nodes.length - a.nodes.length || a.label.localeCompare(b.label));

      const clusterBoxes = subClusters.map((sc) => {
        const heights = sc.nodes.map((n) => measureCardHeight(n, foldState));
        const cols = chooseCardGridCols(heights, flowCardGapX, flowRowGapY, 1.35, 10);
        const colHeights = new Array<number>(cols).fill(0);
        const colBuckets: LayoutNode[][] = Array.from({ length: cols }, () => []);
        const order = sc.nodes.map((data, idx) => ({ data, h: heights[idx] }));
        if (cols > 1) {
          order.sort((a, b) => b.h - a.h || a.data.file.relativePath.localeCompare(b.data.file.relativePath));
        }

        for (const { data, h } of order) {
          let col = 0;
          for (let c = 1; c < cols; c++) {
            if (colHeights[c] < colHeights[col]) {
              col = c;
            }
          }
          colBuckets[col].push({
            data,
            x: col * (CARD_WIDTH + flowCardGapX),
            y: colHeights[col],
            width: CARD_WIDTH,
            height: h,
          });
          colHeights[col] += h + flowRowGapY;
        }

        const usedCols = Math.min(cols, sc.nodes.length);
        const width = usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * flowCardGapX;
        const height = Math.max(...colHeights) - flowRowGapY;
        const localNodes: LayoutNode[] = [];
        for (let c = 0; c < cols; c++) {
          if (colBuckets[c].length === 0) {
            continue;
          }
          const actualH = colHeights[c] - flowRowGapY;
          const offsetY = Math.round((height - actualH) / 2);
          for (const node of colBuckets[c]) {
            localNodes.push({ ...node, y: node.y + offsetY });
          }
        }
        return { width, height, nodes: localNodes };
      });

      // Adapt scatter aspect to the number of large swimlanes so Flow stays balanced horizontally
      const scattered = scatterBoxesSpiral(
        clusterBoxes.map((b) => ({ width: b.width, height: b.height })),
        flowClusterGap,
        swimlaneAspectX
      );
      const localNodes: LayoutNode[] = [];
      for (let i = 0; i < clusterBoxes.length; i++) {
        const b = clusterBoxes[i];
        const pos = scattered.positions[i];
        for (const node of b.nodes) {
          localNodes.push({ ...node, x: flowPadX + pos.x + node.x, y: pos.y + node.y });
        }
      }
      flowLayerBoxes.push({
        layer,
        count: group.length,
        width: scattered.width + flowPadX * 2,
        height: scattered.height,
        nodes: localNodes,
      });
      continue;
    }

    // Small / medium layers: pack into balanced columns using target aspect ratio so a single layer never becomes a vertical strip
    const heights = group.map((n) => measureCardHeight(n, foldState));
    const cols =
      group.length > 1
        ? chooseCardGridCols(heights, flowCardGapX, flowRowGapY, 1.35, Math.min(8, group.length))
        : 1;
    const colHeights = new Array<number>(cols).fill(0);
    const localNodes: LayoutNode[] = [];
    for (let i = 0; i < group.length; i++) {
      const h = heights[i];
      let col = 0;
      for (let c = 1; c < cols; c++) {
        if (colHeights[c] < colHeights[col]) {
          col = c;
        }
      }
      localNodes.push({
        data: group[i],
        x: flowPadX + col * (CARD_WIDTH + flowCardGapX),
        y: colHeights[col],
        width: CARD_WIDTH,
        height: h,
      });
      colHeights[col] += h + flowRowGapY;
    }
    const usedCols = Math.min(cols, group.length);
    const gridW = usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * flowCardGapX;
    const gridH = Math.max(0, Math.max(...colHeights) - flowRowGapY);
    flowLayerBoxes.push({
      layer,
      count: group.length,
      width: gridW + flowPadX * 2,
      height: gridH,
      nodes: localNodes,
    });
  }

  const maxFlowContentH = flowLayerBoxes.reduce((m, fl) => Math.max(m, fl.height), 0);
  let cursorX = 0;
  for (const fl of flowLayerBoxes) {
    const offsetY = Math.round((maxFlowContentH - fl.height) / 2);
    for (const node of fl.nodes) {
      placed.push({
        ...node,
        x: cursorX + node.x,
        y: SECTION_PAD_TOP + offsetY + node.y,
      });
    }

    sections.push({
      id: fl.layer.id,
      label: fl.layer.label,
      count: fl.count,
      x: cursorX,
      y: 0,
      width: fl.width,
      height: SECTION_PAD_TOP + maxFlowContentH + SECTION_PAD_BOTTOM,
      style: 'column',
    });

    cursorX += fl.width + flowLayerGapX;
  }

  return finalizeLayout('flow', placed, sections, edges);
}

/**
 * 2. GROUPS: Recursive nested folder zones with single-child path collapsing
 *    (e.g. `backend-ts` contains nested `routes`, `controllers`, `services`, `models`).
 */
interface FolderTreeNode {
  name: string;
  path: string;
  files: GraphNode[];
  children: Map<string, FolderTreeNode>;
}

function buildCompressedFolderTree(nodes: GraphNode[]): FolderTreeNode {
  const root: FolderTreeNode = {
    name: 'root',
    path: '',
    files: [],
    children: new Map(),
  };

  for (const node of nodes) {
    const parts = node.file.directory ? node.file.directory.split('/').filter(Boolean) : [];
    let curr = root;
    let accPath = '';
    for (const part of parts) {
      accPath = accPath ? `${accPath}/${part}` : part;
      let child = curr.children.get(part);
      if (!child) {
        child = { name: part, path: accPath, files: [], children: new Map() };
        curr.children.set(part, child);
      }
      curr = child;
    }
    curr.files.push(node);
  }

  // Collapse empty intermediate single-child folders (e.g. `backend-py` + `routes` -> `backend-py/routes`)
  const compress = (node: FolderTreeNode): FolderTreeNode => {
    const nextChildren = new Map<string, FolderTreeNode>();
    for (const [, child] of node.children) {
      const c = compress(child);
      nextChildren.set(c.name, c);
    }
    node.children = nextChildren;
    if (node.path !== '' && node.files.length === 0 && node.children.size === 1) {
      const only = Array.from(node.children.values())[0];
      return {
        name: `${node.name} / ${only.name}`,
        path: only.path,
        files: only.files,
        children: only.children,
      };
    }
    return node;
  };

  return compress(root);
}

/**
 * Returns the compressed top-level folder paths to collapse by default on large repos.
 * Handles both single-child compressed folders (e.g. `backend-py/routes`) and
 * single-root wrapper directories (e.g. `src/` containing multiple subfolders).
 */
export function getCollapsibleTopLevelFolderPaths(nodes: GraphNode[]): string[] {
  let curr = buildCompressedFolderTree(nodes);
  // Descend through single-root wrapper directories (e.g. `src/`) so large single-root repos still collapse cleanly
  while (curr.files.length === 0 && curr.children.size === 1) {
    const only = Array.from(curr.children.values())[0];
    if (only.children.size === 0) {
      break;
    }
    curr = only;
  }
  if (curr.children.size === 0) {
    return [];
  }
  return Array.from(curr.children.values()).map((c) => c.path);
}

/**
 * Returns all collapsible folder paths in the compressed tree.
 */
export function getAllFolderPaths(nodes: GraphNode[]): string[] {
  const tree = buildCompressedFolderTree(nodes);
  const paths: string[] = [];
  const walk = (n: FolderTreeNode) => {
    for (const child of n.children.values()) {
      paths.push(child.path);
      walk(child);
    }
  };
  walk(tree);
  return paths;
}

function layoutByGroups(
  nodes: GraphNode[],
  edges: GraphEdge[],
  collapsedFolders: Set<string>,
  foldState?: FoldState
): CanvasLayout {
  const tree = buildCompressedFolderTree(nodes);
  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];

  const collectAllFiles = (t: FolderTreeNode): GraphNode[] => {
    const out: GraphNode[] = [...t.files];
    for (const c of t.children.values()) {
      out.push(...collectAllFiles(c));
    }
    return out;
  };

  const countTotalFiles = (t: FolderTreeNode): number => {
    let sum = t.files.length;
    for (const c of t.children.values()) {
      sum += countTotalFiles(c);
    }
    return sum;
  };

  const collapsedRedirect = new Map<string, string>();

  interface BoxResult {
    width: number;
    height: number;
    nodes: LayoutNode[];
    sections: LayoutSection[];
  }

  // Smoothly ramp spacing as repo size grows instead of a jarring cliff at 24 files
  const scaleT = Math.max(0, Math.min(1, (nodes.length - 16) / 64));
  const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
  const useSpiral = nodes.length > 40;
  const groupCardGapX = lerp(CARD_GAP_X, 96, scaleT);
  const groupRowGapY = lerp(ROW_GAP_Y, 76, scaleT);
  const SUB_PAD_X = lerp(22, 38, scaleT);
  const SUB_PAD_TOP = lerp(44, 56, scaleT);
  const SUB_PAD_BOTTOM = lerp(22, 34, scaleT);
  const SUB_GAP = lerp(36, 128, scaleT);
  const ROOT_GAP = lerp(44, 180, scaleT);

  const packFolder = (folder: FolderTreeNode, depth: number): BoxResult => {
    const isRoot = folder.path === '';
    if (!isRoot && collapsedFolders.has(folder.path)) {
      const folderId = `__folder__:${folder.path}`;
      const descendants = collectAllFiles(folder);
      const descendantPaths: string[] = [];
      const langCounts = new Map<string, number>();
      let totalLines = 0;
      let modifiedCount = 0;
      let cycleCount = 0;
      let backwardsCount = 0;
      let ruleViolationCount = 0;
      let unreferencedCount = 0;
      let churnSum = 0;
      for (const f of descendants) {
        collapsedRedirect.set(f.file.relativePath, folderId);
        descendantPaths.push(f.file.relativePath);
        totalLines += f.file.lineCount;
        if (f.gitStatus !== null) modifiedCount++;
        if (f.inCycle) cycleCount++;
        backwardsCount += f.backwardsCount ?? 0;
        ruleViolationCount += f.ruleViolationCount ?? 0;
        if (f.isUnreferenced) unreferencedCount++;
        churnSum += f.churnCount;
        langCounts.set(f.file.language, (langCounts.get(f.file.language) ?? 0) + 1);
      }
      const folderLanguages = Array.from(langCounts.entries())
        .map(([language, count]) => ({ language, count }))
        .sort((a, b) => b.count - a.count || a.language.localeCompare(b.language));
      const syntheticData: GraphNode = {
        file: {
          relativePath: folderId,
          name: folder.name,
          directory: folder.path,
          sizeBytes: 0,
          lineCount: totalLines,
          language: descendants[0]?.file.language ?? 'other',
          category: descendants[0]?.file.category ?? 'source',
          visibility: 'shown',
        },
        symbols: [],
        imports: [],
        previewLines: [],
        outgoingCount: 0,
        incomingCount: 0,
        inCycle: cycleCount > 0,
        backwardsCount,
        ruleViolationCount,
        isHub: false,
        isUnreferenced: unreferencedCount > 0,
        churnCount: churnSum,
        gitStatus: modifiedCount > 0 ? 'M' : null,
        summary: null,
      };
      const fh = 128;
      return {
        width: CARD_WIDTH,
        height: fh,
        nodes: [
          {
            data: syntheticData,
            x: 0,
            y: 0,
            width: CARD_WIDTH,
            height: fh,
            isFolder: true,
            folderPath: folder.path,
            folderFileCount: descendants.length,
            folderDirectFileCount: folder.files.length,
            folderTotalLines: totalLines,
            folderModifiedCount: modifiedCount,
            folderCycleCount: cycleCount,
            folderBackwardsCount: backwardsCount,
            folderRuleViolationCount: ruleViolationCount,
            folderUnreferencedCount: unreferencedCount,
            folderLanguages,
            folderDescendantPaths: descendantPaths,
          },
        ],
        sections: [],
      };
    }

    const localNodes: LayoutNode[] = [];
    const localSections: LayoutSection[] = [];

    // Order direct files inside this folder by intra-folder dependencies (roots left/top, leaves right/bottom)
    const localPaths = new Set(folder.files.map((f) => f.file.relativePath));
    const localIn = new Map<string, number>();
    const localOut = new Map<string, string[]>();
    for (const f of folder.files) {
      localIn.set(f.file.relativePath, 0);
      localOut.set(f.file.relativePath, []);
    }
    for (const e of edges) {
      if (localPaths.has(e.source) && localPaths.has(e.target) && e.source !== e.target) {
        localOut.get(e.source)!.push(e.target);
        localIn.set(e.target, (localIn.get(e.target) ?? 0) + 1);
      }
    }
    const localDepth = new Map<string, number>();
    const bfsQ: string[] = [];
    for (const f of folder.files) {
      const p = f.file.relativePath;
      if ((localIn.get(p) ?? 0) === 0) {
        localDepth.set(p, 0);
        bfsQ.push(p);
      }
    }
    while (bfsQ.length > 0) {
      const curr = bfsQ.shift()!;
      const d = localDepth.get(curr) ?? 0;
      for (const nxt of localOut.get(curr) ?? []) {
        if (!localDepth.has(nxt)) {
          localDepth.set(nxt, d + 1);
          bfsQ.push(nxt);
        }
      }
    }

    const sortedFiles = [...folder.files].sort((a, b) => {
      const da = localDepth.get(a.file.relativePath) ?? 999;
      const db = localDepth.get(b.file.relativePath) ?? 999;
      if (da !== db) {
        return da - db;
      }
      return a.file.name.localeCompare(b.file.name);
    });
    // Sort sibling folders by dominant architectural layer rank, then alphabetically
    const folderRank = (f: FolderTreeNode): number => {
      const files = collectAllFiles(f);
      if (files.length === 0) {
        return 99;
      }
      const rankOf = (cat: FileCategory): number => {
        const idx = FLOW_LAYERS.findIndex((l) => l.categories.includes(cat));
        return idx >= 0 ? idx : FLOW_LAYERS.length;
      };
      const avg = files.reduce((s, n) => s + rankOf(n.file.category), 0) / files.length;
      return avg;
    };
    const sortedChildren = Array.from(folder.children.values()).sort((a, b) => {
      const ra = folderRank(a);
      const rb = folderRank(b);
      if (Math.abs(ra - rb) > 0.2) {
        return ra - rb;
      }
      return a.name.localeCompare(b.name);
    });
    let contentW = 0;
    let cursorY = isRoot ? 0 : SUB_PAD_TOP;

    // 1. Place direct files inside this folder (vertically centering shorter columns)
    if (sortedFiles.length > 0) {
      const heights = sortedFiles.map((data) => measureCardHeight(data, foldState));
      const cols = chooseCardGridCols(heights, groupCardGapX, groupRowGapY, 1.35, 12);
      const colHeights = Array<number>(cols).fill(0);
      const colBuckets: LayoutNode[][] = Array.from({ length: cols }, () => []);
      const startX = isRoot ? 0 : SUB_PAD_X;
      for (let i = 0; i < sortedFiles.length; i++) {
        const data = sortedFiles[i];
        const h = heights[i];
        let col = 0;
        for (let c = 1; c < cols; c++) {
          if (colHeights[c] < colHeights[col]) {
            col = c;
          }
        }
        colBuckets[col].push({
          data,
          x: startX + col * (CARD_WIDTH + groupCardGapX),
          y: cursorY + colHeights[col],
          width: CARD_WIDTH,
          height: h,
        });
        colHeights[col] += h + groupRowGapY;
      }
      const usedCols = Math.min(cols, sortedFiles.length);
      const filesW = usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * groupCardGapX;
      const filesH = Math.max(...colHeights) - groupRowGapY;
      for (let c = 0; c < cols; c++) {
        const bucket = colBuckets[c];
        if (bucket.length === 0) {
          continue;
        }
        const actualH = colHeights[c] - groupRowGapY;
        const offsetY = Math.round((filesH - actualH) / 2);
        for (const node of bucket) {
          localNodes.push({ ...node, y: node.y + offsetY });
        }
      }
      contentW = Math.max(contentW, filesW);
      cursorY += filesH + (sortedChildren.length > 0 ? (isRoot ? ROOT_GAP : SUB_GAP) : 0);
    }

    // 2. Pack nested child folders in stable architectural/alphabetical order so expanding one folder doesn't shuffle siblings
    if (sortedChildren.length > 0) {
      const childBoxes = sortedChildren.map((c) => ({ node: c, box: packFolder(c, depth + 1) }));
      const startX = isRoot ? 0 : SUB_PAD_X;
      const gap = isRoot ? ROOT_GAP : SUB_GAP;

      const packedChildren =
        useSpiral && childBoxes.length > 2
          ? scatterBoxesSpiral(
              childBoxes.map(({ box }) => ({ width: box.width, height: box.height })),
              gap,
              isRoot ? 1.5 : 1.35
            )
          : packBoxesBalanced(
              childBoxes.map(({ box }) => ({ width: box.width, height: box.height })),
              gap,
              isRoot ? 1.55 : 1.35,
              contentW
            );

      for (let i = 0; i < childBoxes.length; i++) {
        const { box } = childBoxes[i];
        const pos = packedChildren.positions[i];
        const ox = startX + pos.x;
        const oy = cursorY + pos.y;
        for (const n of box.nodes) {
          localNodes.push({ ...n, x: n.x + ox, y: n.y + oy });
        }
        for (const s of box.sections) {
          localSections.push({ ...s, x: s.x + ox, y: s.y + oy });
        }
      }
      contentW = Math.max(contentW, packedChildren.width);
      cursorY += packedChildren.height;
    }

    if (isRoot) {
      return {
        width: contentW,
        height: cursorY,
        nodes: localNodes,
        sections: localSections,
      };
    }

    const totalW = contentW + SUB_PAD_X * 2;
    const totalH = cursorY + SUB_PAD_BOTTOM;
    const allDescendantPaths = collectAllFiles(folder).map((f) => f.file.relativePath);
    localSections.unshift({
      id: `group:${folder.path}`,
      label: folder.name,
      count: countTotalFiles(folder),
      directCount: folder.files.length,
      childFolderCount: folder.children.size,
      descendantPaths: allDescendantPaths,
      variant: 'folder',
      x: 0,
      y: 0,
      width: totalW,
      height: totalH,
      style: 'zone',
      depth,
      folderPath: folder.path,
    });

    return {
      width: totalW,
      height: totalH,
      nodes: localNodes,
      sections: localSections,
    };
  };

  const packed = packFolder(tree, 0);
  placed.push(...packed.nodes);
  sections.push(...packed.sections);

  // Reroute & aggregate edges touching collapsed folders
  const reroutedEdges: GraphEdge[] = [];
  const aggMap = new Map<
    string,
    {
      source: string;
      target: string;
      count: number;
      routeCount: number;
      cycle: boolean;
      backwards: boolean;
      ruleViolation: boolean;
      line: number;
      sampleLabel: string;
    }
  >();

  for (const e of edges) {
    const src = collapsedRedirect.get(e.source) ?? e.source;
    const dst = collapsedRedirect.get(e.target) ?? e.target;
    if (src === dst) {
      continue;
    }
    if (src === e.source && dst === e.target) {
      reroutedEdges.push(e);
      continue;
    }
    const key = `${src}=>${dst}`;
    const existing = aggMap.get(key);
    if (existing) {
      existing.count++;
      if (e.kind === 'routeCall') {
        existing.routeCount++;
      }
      if (e.isCycleEdge) {
        existing.cycle = true;
      }
      if (e.isBackwardsEdge) {
        existing.backwards = true;
      }
      if (e.isRuleViolation) {
        existing.ruleViolation = true;
      }
    } else {
      aggMap.set(key, {
        source: src,
        target: dst,
        count: 1,
        routeCount: e.kind === 'routeCall' ? 1 : 0,
        cycle: e.isCycleEdge,
        backwards: e.isBackwardsEdge ?? false,
        ruleViolation: e.isRuleViolation === true,
        line: 1,
        sampleLabel: e.label,
      });
    }
  }

  for (const agg of aggMap.values()) {
    const label =
      agg.count === 1
        ? agg.sampleLabel
        : agg.routeCount > 0
          ? `${agg.count} links (${agg.routeCount} route)`
          : `${agg.count} imports`;
    reroutedEdges.push({
      source: agg.source,
      target: agg.target,
      kind: agg.routeCount > 0 ? 'routeCall' : 'import',
      label,
      line: agg.line,
      isCycleEdge: agg.cycle,
      isBackwardsEdge: agg.backwards,
      isRuleViolation: agg.ruleViolation,
    });
  }

  return finalizeLayout('groups', placed, sections, reroutedEdges);
}

/**
 * 3. AUTO (Topology): Groups connected components into caller->callee islands,
 *    putting unreferenced files in a quiet shelf below.
 */
function layoutByTopology(
  nodes: GraphNode[],
  edges: GraphEdge[],
  foldState?: FoldState
): CanvasLayout {
  const byPath = new Map<string, GraphNode>(nodes.map((n) => [n.file.relativePath, n]));
  const adj = new Map<string, Set<string>>();
  const outAdj = new Map<string, Set<string>>();

  for (const n of nodes) {
    adj.set(n.file.relativePath, new Set());
    outAdj.set(n.file.relativePath, new Set());
  }

  for (const e of edges) {
    // Ignore self-loops and undirected git co-change edges when building dependency islands
    if (e.source === e.target || e.kind === 'cochange') {
      continue;
    }
    if (!byPath.has(e.source) || !byPath.has(e.target)) {
      continue;
    }
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
    outAdj.get(e.source)!.add(e.target);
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
    comp.sort((a, b) => a.file.relativePath.localeCompare(b.file.relativePath));
    islands.push(comp);
  }

  // Largest islands first
  islands.sort((a, b) => b.length - a.length || a[0].file.relativePath.localeCompare(b[0].file.relativePath));

  const SPLIT_THRESHOLD = 20;
  const rawClusters: NodeCluster[] = [];
  islands.forEach((comp) => {
    if (comp.length <= SPLIT_THRESHOLD) {
      const firstSegs = getDirSegments(comp[0]);
      const sharedDir =
        firstSegs.length > 0 && comp.every((n) => n.file.directory === comp[0].file.directory)
          ? comp[0].file.directory
          : '';
      rawClusters.push({ label: sharedDir, nodes: comp });
    } else {
      const split = splitIntoDirectoryClusters(comp, 1, '', 26);
      // Merge lonely 1-node splinter clusters back into the largest sibling cluster so flows stay intact
      if (split.length > 1) {
        const big = split.filter((s) => s.nodes.length > 1);
        const tiny = split.filter((s) => s.nodes.length === 1);
        if (big.length > 0 && tiny.length > 0) {
          big.sort((a, b) => b.nodes.length - a.nodes.length || a.label.localeCompare(b.label));
          for (const t of tiny) {
            big[0].nodes.push(...t.nodes);
          }
          rawClusters.push(...big);
        } else {
          rawClusters.push(...split);
        }
      } else {
        rawClusters.push(...split);
      }
    }
  });

  rawClusters.sort(
    (a, b) =>
      b.nodes.length - a.nodes.length ||
      (a.label || a.nodes[0].file.relativePath).localeCompare(b.label || b.nodes[0].file.relativePath)
  );

  // Assign deterministic, semantic labels after sorting so numbers are never scrambled or duplicated
  const usedLabels = new Map<string, number>();
  const clusters: NodeCluster[] = rawClusters.map((c, idx) => {
    let base = c.label.trim();
    if (!base) {
      // Pick entry-point file (zero local in-degree, highest out-degree) for readable island naming
      const compSet = new Set(c.nodes.map((n) => n.file.relativePath));
      const localInCount = new Map<string, number>();
      const localOutCount = new Map<string, number>();
      for (const n of c.nodes) {
        localInCount.set(n.file.relativePath, 0);
        localOutCount.set(n.file.relativePath, 0);
      }
      for (const n of c.nodes) {
        for (const nxt of outAdj.get(n.file.relativePath) ?? []) {
          if (compSet.has(nxt)) {
            localInCount.set(nxt, (localInCount.get(nxt) ?? 0) + 1);
            localOutCount.set(n.file.relativePath, (localOutCount.get(n.file.relativePath) ?? 0) + 1);
          }
        }
      }
      const entry = [...c.nodes].sort((a, b) => {
        const aRoot = (localInCount.get(a.file.relativePath) ?? 0) === 0 ? 0 : 1;
        const bRoot = (localInCount.get(b.file.relativePath) ?? 0) === 0 ? 0 : 1;
        if (aRoot !== bRoot) return aRoot - bRoot;
        const outDiff =
          (localOutCount.get(b.file.relativePath) ?? 0) -
          (localOutCount.get(a.file.relativePath) ?? 0);
        if (outDiff !== 0) return outDiff;
        return a.file.relativePath.localeCompare(b.file.relativePath);
      })[0];
      base = entry ? `${entry.file.name} flow` : `Flow ${idx + 1}`;
    }
    const seen = usedLabels.get(base) ?? 0;
    usedLabels.set(base, seen + 1);
    const label = seen === 0 ? base : `${base} (${seen + 1})`;
    return { label, nodes: c.nodes };
  });

  // Smoothly scale Auto-view spacing with repo size (compact on small repos, generous on large)
  const scaleT = Math.max(0, Math.min(1, (nodes.length - 8) / 56));
  const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
  const AUTO_CARD_GAP_X = lerp(48, 128, scaleT);
  const AUTO_ROW_GAP_Y = lerp(42, 96, scaleT);
  const AUTO_COL_GAP_X = lerp(92, 196, scaleT);
  const AUTO_PAD_X = lerp(24, 44, scaleT);
  const AUTO_PAD_TOP = lerp(46, 60, scaleT);
  const AUTO_PAD_BOTTOM = lerp(24, 40, scaleT);
  const AUTO_ISLAND_GAP = lerp(84, 240, scaleT);

  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];
  const islandBoxes: {
    width: number;
    height: number;
    nodes: LayoutNode[];
    section: LayoutSection;
  }[] = [];

  clusters.forEach((cluster, idx) => {
    const comp = cluster.nodes;
    const compPaths = new Set(comp.map((n) => n.file.relativePath));
    // Assign BFS depth using local in-degree inside this cluster
    const localIn = new Map<string, number>();
    for (const n of comp) {
      localIn.set(n.file.relativePath, 0);
    }
    for (const n of comp) {
      const p = n.file.relativePath;
      for (const nxt of outAdj.get(p) ?? []) {
        if (compPaths.has(nxt) && nxt !== p) {
          localIn.set(nxt, (localIn.get(nxt) ?? 0) + 1);
        }
      }
    }
    const roots = comp
      .filter((n) => (localIn.get(n.file.relativePath) ?? 0) === 0)
      .map((n) => n.file.relativePath)
      .sort((a, b) => a.localeCompare(b));
    if (roots.length === 0) {
      roots.push(comp[0].file.relativePath);
    }

    const depth = new Map<string, number>();
    const bfsFrom = (seeds: string[]) => {
      const q: string[] = [];
      for (const r of seeds) {
        if (!depth.has(r)) {
          depth.set(r, 0);
          q.push(r);
        }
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
    };
    bfsFrom(roots);
    // Traverse any remaining cycle-rooted chains deterministically
    for (const n of comp) {
      if (!depth.has(n.file.relativePath)) {
        bfsFrom([n.file.relativePath]);
      }
    }
    // Longest-path relaxation so shortcuts (A->B->C + A->C) place C cleanly at depth 2 instead of depth 1
    const maxRelaxPasses = Math.min(comp.length, 10);
    const rootSet = new Set(roots);
    for (let pass = 0; pass < maxRelaxPasses; pass++) {
      let changed = false;
      for (const n of comp) {
        const p = n.file.relativePath;
        const d = depth.get(p) ?? 0;
        for (const nxt of outAdj.get(p) ?? []) {
          if (!compPaths.has(nxt) || nxt === p || rootSet.has(nxt)) {
            continue;
          }
          const nd = depth.get(nxt) ?? 0;
          if (d + 1 > nd && d + 1 <= comp.length) {
            depth.set(nxt, d + 1);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }

    const byDepth = new Map<number, GraphNode[]>();
    let compArea = 0;
    let maxCardH = 0;
    const nodeHeights = new Map<string, number>();
    for (const n of comp) {
      const h = measureCardHeight(n, foldState);
      nodeHeights.set(n.file.relativePath, h);
      compArea += (CARD_WIDTH + AUTO_CARD_GAP_X) * (h + AUTO_ROW_GAP_Y);
      if (h > maxCardH) {
        maxCardH = h;
      }
      const d = depth.get(n.file.relativePath)!;
      const list = byDepth.get(d);
      if (list) {
        list.push(n);
      } else {
        byDepth.set(d, [n]);
      }
    }

    const depthKeys = Array.from(byDepth.keys()).sort((a, b) => a - b);

    // 2-pass barycenter crossing reduction inside depth columns
    const rankIndex = new Map<string, number>();
    const syncColRanks = () => {
      rankIndex.clear();
      for (const d of depthKeys) {
        const col = byDepth.get(d)!;
        col.forEach((n, i) => {
          rankIndex.set(n.file.relativePath, col.length === 1 ? 0.5 : i / (col.length - 1));
        });
      }
    };
    syncColRanks();
    for (let pass = 0; pass < 2; pass++) {
      const orderedKeys = pass % 2 === 0 ? depthKeys : [...depthKeys].reverse();
      for (const d of orderedKeys) {
        const col = byDepth.get(d)!;
        if (col.length <= 1) continue;
        const scored = col.map((n, origIdx) => {
          const p = n.file.relativePath;
          const fallback = col.length === 1 ? 0.5 : origIdx / (col.length - 1);
          let sum = 0;
          let cnt = 0;
          for (const other of adj.get(p) ?? []) {
            if (!compPaths.has(other) || depth.get(other) === d) continue;
            const r = rankIndex.get(other);
            if (r !== undefined) {
              sum += r;
              cnt++;
            }
          }
          return { n, score: cnt > 0 ? sum / cnt : fallback };
        });
        scored.sort((a, b) => a.score - b.score || a.n.file.relativePath.localeCompare(b.n.file.relativePath));
        byDepth.set(
          d,
          scored.map((s) => s.n)
        );
        syncColRanks();
      }
    }

    const targetAspect = 1.5;
    const baseTargetH = Math.max(maxCardH, 1200, Math.sqrt(compArea / targetAspect));
    const candidateHeights = new Set<number>();
    for (const mult of [0.65, 0.85, 1.0, 1.3]) {
      candidateHeights.add(Math.max(maxCardH, Math.round(baseTargetH * mult)));
    }

    const packDepthBands = (targetH: number) => {
      const colGroups: { nodes: LayoutNode[]; contentH: number }[] = [];
      let maxContentH = 0;
      let colX = AUTO_PAD_X;

      for (const d of depthKeys) {
        const colNodes = byDepth.get(d)!;
        const colTotalH = colNodes.reduce(
          (sum, n) => sum + (nodeHeights.get(n.file.relativePath) ?? 200) + AUTO_ROW_GAP_Y,
          0
        );
        const subCols =
          colNodes.length <= 2 || colTotalH <= targetH
            ? 1
            : Math.min(colNodes.length, Math.max(2, Math.ceil(colTotalH / targetH)));
        const subHeights = new Array<number>(subCols).fill(0);
        const subBuckets: LayoutNode[][] = Array.from({ length: subCols }, () => []);

        for (const data of colNodes) {
          const h = nodeHeights.get(data.file.relativePath) ?? measureCardHeight(data, foldState);
          let sub = 0;
          for (let c = 1; c < subCols; c++) {
            if (subHeights[c] < subHeights[sub]) {
              sub = c;
            }
          }
          subBuckets[sub].push({
            data,
            x: colX + sub * (CARD_WIDTH + AUTO_CARD_GAP_X),
            y: AUTO_PAD_TOP + subHeights[sub],
            width: CARD_WIDTH,
            height: h,
          });
          subHeights[sub] += h + AUTO_ROW_GAP_Y;
        }
        let usedSubCols = 0;
        for (let s = 0; s < subCols; s++) {
          if (subBuckets[s].length === 0) {
            continue;
          }
          usedSubCols++;
          const contentH = subHeights[s] - AUTO_ROW_GAP_Y;
          maxContentH = Math.max(maxContentH, contentH);
          colGroups.push({ nodes: subBuckets[s], contentH });
        }
        const bandW = usedSubCols * CARD_WIDTH + Math.max(0, usedSubCols - 1) * AUTO_CARD_GAP_X;
        colX += bandW + AUTO_COL_GAP_X;
      }

      const zoneW = colX - AUTO_COL_GAP_X + AUTO_PAD_X;
      const zoneH = AUTO_PAD_TOP + maxContentH + AUTO_PAD_BOTTOM;
      return { colGroups, maxContentH, zoneW, zoneH };
    };

    let bestBand = packDepthBands(baseTargetH);
    if (comp.length >= 4) {
      let bestScore = Infinity;
      for (const candH of candidateHeights) {
        const res = packDepthBands(candH);
        const aspectErr = Math.abs(Math.log(Math.max(1, res.zoneW) / Math.max(1, res.zoneH) / targetAspect));
        const fillRatio = Math.min(1, compArea / Math.max(1, res.zoneW * res.zoneH));
        const score = aspectErr + 0.45 * (1 - fillRatio);
        if (score < bestScore) {
          bestScore = score;
          bestBand = res;
        }
      }
    }

    const localNodes: LayoutNode[] = [];
    for (const cg of bestBand.colGroups) {
      const offsetY = Math.round((bestBand.maxContentH - cg.contentH) / 2);
      for (const node of cg.nodes) {
        localNodes.push({ ...node, y: node.y + offsetY });
      }
    }

    const { zoneW, zoneH } = bestBand;
    islandBoxes.push({
      width: zoneW,
      height: zoneH,
      nodes: localNodes,
      section: {
        id: `island:${idx}`,
        label: cluster.label,
        count: comp.length,
        descendantPaths: comp.map((n) => n.file.relativePath),
        variant: 'island',
        x: 0,
        y: 0,
        width: zoneW,
        height: zoneH,
        style: 'zone',
      },
    });
  });

  // Scatter islands organically along a golden-angle elliptical spiral with guaranteed clearance
  let islandsW = 0;
  let cursorY = 0;
  if (islandBoxes.length > 0) {
    const scattered = scatterBoxesSpiral(
      islandBoxes.map((b) => ({ width: b.width, height: b.height })),
      AUTO_ISLAND_GAP,
      1.48
    );
    for (let i = 0; i < islandBoxes.length; i++) {
      const box = islandBoxes[i];
      const pos = scattered.positions[i];
      for (const n of box.nodes) {
        placed.push({ ...n, x: n.x + pos.x, y: n.y + pos.y });
      }
      sections.push({ ...box.section, x: pos.x, y: pos.y });
    }
    islandsW = scattered.width;
    cursorY = scattered.height + AUTO_ISLAND_GAP + 80;
  }

  if (orphans.length > 0) {
    // Sort orphans by architectural layer rank, then directory, then filename
    const catRank = (cat: FileCategory): number => {
      const idx = FLOW_LAYERS.findIndex((l) => l.categories.includes(cat));
      return idx >= 0 ? idx : FLOW_LAYERS.length;
    };
    orphans.sort(
      (a, b) =>
        catRank(a.file.category) - catRank(b.file.category) ||
        a.file.directory.localeCompare(b.file.directory) ||
        a.file.name.localeCompare(b.file.name)
    );
    const orphanGapX = AUTO_CARD_GAP_X;
    const orphanGapY = AUTO_ROW_GAP_Y;
    const orphanHeights = orphans.map((data) => measureCardHeight(data, foldState));
    const maxOrphanCols =
      islandsW > 0
        ? Math.max(
            1,
            Math.min(16, Math.floor((islandsW - AUTO_PAD_X * 2 + orphanGapX) / (CARD_WIDTH + orphanGapX)))
          )
        : Math.max(1, Math.min(12, Math.ceil(Math.sqrt(orphans.length))));
    const cols = chooseCardGridCols(orphanHeights, orphanGapX, orphanGapY, 1.8, maxOrphanCols);
    const colHeights = Array<number>(cols).fill(0);
    const colBuckets: LayoutNode[][] = Array.from({ length: cols }, () => []);
    for (let i = 0; i < orphans.length; i++) {
      const data = orphans[i];
      const h = orphanHeights[i];
      let col = 0;
      for (let c = 1; c < cols; c++) {
        if (colHeights[c] < colHeights[col]) {
          col = c;
        }
      }
      colBuckets[col].push({
        data,
        x: AUTO_PAD_X + col * (CARD_WIDTH + orphanGapX),
        y: cursorY + AUTO_PAD_TOP + colHeights[col],
        width: CARD_WIDTH,
        height: h,
      });
      colHeights[col] += h + orphanGapY;
    }
    const usedCols = Math.min(cols, orphans.length);
    const maxOrphanH = Math.max(...colHeights) - orphanGapY;
    const zoneW = AUTO_PAD_X * 2 + usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * orphanGapX;
    const zoneH = AUTO_PAD_TOP + maxOrphanH + AUTO_PAD_BOTTOM;
    const orphanOffsetX = islandsW > zoneW ? Math.round((islandsW - zoneW) / 2) : 0;
    for (let c = 0; c < cols; c++) {
      const bucket = colBuckets[c];
      if (bucket.length === 0) {
        continue;
      }
      const actualH = colHeights[c] - orphanGapY;
      const offsetY = Math.round((maxOrphanH - actualH) / 2);
      for (const node of bucket) {
        placed.push({ ...node, x: node.x + orphanOffsetX, y: node.y + offsetY });
      }
    }
    sections.push({
      id: 'orphans',
      label: islands.length === 0 ? 'Standalone files' : 'Standalone & unreferenced',
      count: orphans.length,
      descendantPaths: orphans.map((n) => n.file.relativePath),
      variant: 'orphans',
      x: orphanOffsetX,
      y: cursorY,
      width: zoneW,
      height: zoneH,
      style: 'zone',
    });
  }

  return finalizeLayout('auto', placed, sections, edges);
}

/**
 * 4. TREEMAP: Area-weighted slice-and-dice layout so large monolith files
 *    stand out visually by line count.
 */
function layoutByTreemap(nodes: GraphNode[], edges: GraphEdge[]): CanvasLayout {
  const placed: LayoutNode[] = [];
  const sections: LayoutSection[] = [];
  const sorted = [...nodes].sort((a, b) => (b.file.lineCount || 1) - (a.file.lineCount || 1));

  const totalW = Math.max(1600, Math.round(Math.sqrt(sorted.length) * 520));
  const totalH = Math.max(960, Math.round(totalW * 0.62));
  const gap = 14;

  // Apply a minimum relative weight floor so tiny files still get readable non-overlapping slots
  const maxLines = Math.max(1, sorted[0]?.file.lineCount || 1);
  const floorWeight = Math.max(20, Math.round(maxLines * 0.08));
  const weightOf = (n: GraphNode): number => Math.max(floorWeight, n.file.lineCount || 20);

  const partition = (
    items: GraphNode[],
    x: number,
    y: number,
    w: number,
    h: number
  ) => {
    if (items.length === 0) {
      return;
    }
    if (items.length === 1) {
      const data = items[0];
      // Never expand leaf width/height beyond its assigned partition box (prevents overlap)
      placed.push({
        data,
        x: Math.round(x + gap / 2),
        y: Math.round(y + gap / 2),
        width: Math.max(48, Math.round(w - gap)),
        height: Math.max(40, Math.round(h - gap)),
      });
      return;
    }
    const totalWeight = items.reduce((s, n) => s + weightOf(n), 0);
    let acc = 0;
    let split = 1;
    for (let i = 0; i < items.length - 1; i++) {
      acc += weightOf(items[i]);
      split = i + 1;
      if (acc >= totalWeight * 0.5) {
        break;
      }
    }
    const ratio = acc / Math.max(1, totalWeight);
    const left = items.slice(0, split);
    const right = items.slice(split);

    if (w >= h) {
      const lw = w * ratio;
      partition(left, x, y, lw, h);
      partition(right, x + lw, y, w - lw, h);
    } else {
      const lh = h * ratio;
      partition(left, x, y, w, lh);
      partition(right, x, y + lh, w, h - lh);
    }
  };

  partition(sorted, 0, 0, totalW, totalH);
  return finalizeLayout('treemap', placed, sections, edges);
}
