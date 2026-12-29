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
  folderTotalLines?: number;
  folderModifiedCount?: number;
  folderCycleCount?: number;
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
  if (!line || visualLength(line) <= maxChars) {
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

function isNodeFolded(node: GraphNode, foldState?: FoldState): boolean {
  if (!foldState) {
    return false;
  }
  return foldState.globalFold || foldState.foldedPaths.has(node.file.relativePath);
}

function measureCardHeight(node: GraphNode, foldState?: FoldState): number {
  const folded = isNodeFolded(node, foldState);
  let visualLines = 0;
  if (folded) {
    const importRow = node.imports.length > 0 ? 1 : 0;
    const symRows = node.symbols.length;
    visualLines = Math.max(3, Math.min(16, importRow + symRows));
  } else if (node.previewLines.length > 0) {
    for (const line of node.previewLines) {
      visualLines += wrapCodeLine(line).length;
      if (visualLines >= MAX_PREVIEW_LINES) {
        visualLines = MAX_PREVIEW_LINES;
        break;
      }
    }
  } else {
    visualLines = node.file.lineCount || 8;
  }
  const lineCount = folded ? visualLines : Math.max(4, Math.min(MAX_PREVIEW_LINES, visualLines));
  return Math.round(
    CARD_HEADER_HEIGHT + CARD_PAD_Y * 2 + lineCount * CARD_LINE_HEIGHT + CARD_FOOTER_HEIGHT
  );
}

export { measureCardHeight };

export function computeGraphLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  mode: LayoutMode = 'flow',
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

  let cursorX = 0;
  for (const { layer, group } of columns) {
    const colW = CARD_WIDTH + SECTION_PAD_X * 2;
    let y = SECTION_PAD_TOP;

    for (const data of group) {
      const h = measureCardHeight(data, foldState);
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
 * 2. GROUPS: Recursive nested folder zones with single-child path collapsing
 *    (e.g. `backend-ts` contains nested `routes`, `controllers`, `services`, `models`).
 */
interface FolderTreeNode {
  name: string;
  path: string;
  files: GraphNode[];
  children: Map<string, FolderTreeNode>;
}

function layoutByGroups(
  nodes: GraphNode[],
  edges: GraphEdge[],
  collapsedFolders: Set<string>,
  foldState?: FoldState
): CanvasLayout {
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

  const tree = compress(root);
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

  const SUB_PAD_X = 22;
  const SUB_PAD_TOP = 44;
  const SUB_PAD_BOTTOM = 22;
  const SUB_GAP = 36;
  const CARD_GAP_X = 40;

  const packFolder = (folder: FolderTreeNode, depth: number): BoxResult => {
    const isRoot = folder.path === '';
    if (!isRoot && collapsedFolders.has(folder.path)) {
      const folderId = `__folder__:${folder.path}`;
      const descendants = collectAllFiles(folder);
      for (const f of descendants) {
        collapsedRedirect.set(f.file.relativePath, folderId);
      }
      const totalLines = descendants.reduce((sum, f) => sum + f.file.lineCount, 0);
      const modifiedCount = descendants.filter((f) => f.gitStatus !== null).length;
      const cycleCount = descendants.filter((f) => f.inCycle).length;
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
        backwardsCount: 0,
        isHub: false,
        isUnreferenced: false,
        churnCount: descendants.reduce((sum, f) => sum + f.churnCount, 0),
        gitStatus: modifiedCount > 0 ? 'M' : null,
        summary: null,
      };
      const fh = 124;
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
            folderTotalLines: totalLines,
            folderModifiedCount: modifiedCount,
            folderCycleCount: cycleCount,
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

    // 1. Place direct files inside this folder
    if (sortedFiles.length > 0) {
      const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(sortedFiles.length))));
      const colHeights = Array(cols).fill(0);
      const startX = isRoot ? 0 : SUB_PAD_X;
      for (let i = 0; i < sortedFiles.length; i++) {
        const data = sortedFiles[i];
        const h = measureCardHeight(data, foldState);
        let col = 0;
        for (let c = 1; c < cols; c++) {
          if (colHeights[c] < colHeights[col]) {
            col = c;
          }
        }
        localNodes.push({
          data,
          x: startX + col * (CARD_WIDTH + CARD_GAP_X),
          y: cursorY + colHeights[col],
          width: CARD_WIDTH,
          height: h,
        });
        colHeights[col] += h + ROW_GAP_Y;
      }
      const usedCols = Math.min(cols, sortedFiles.length);
      const filesW = usedCols * CARD_WIDTH + Math.max(0, usedCols - 1) * CARD_GAP_X;
      const filesH = Math.max(...colHeights) - ROW_GAP_Y;
      contentW = Math.max(contentW, filesW);
      cursorY += filesH + (sortedChildren.length > 0 ? SUB_GAP : 0);
    }

    // 2. Pack nested child folders in rows
    if (sortedChildren.length > 0) {
      const childBoxes = sortedChildren.map((c) => ({ node: c, box: packFolder(c, depth + 1) }));
      const maxRowW = isRoot ? 2600 : 1900;
      const startX = isRoot ? 0 : SUB_PAD_X;
      let rx = 0;
      let rowH = 0;

      for (const { box } of childBoxes) {
        if (rx > 0 && rx + box.width > maxRowW) {
          rx = 0;
          cursorY += rowH + SUB_GAP;
          rowH = 0;
        }
        for (const n of box.nodes) {
          localNodes.push({ ...n, x: n.x + startX + rx, y: n.y + cursorY });
        }
        for (const s of box.sections) {
          localSections.push({ ...s, x: s.x + startX + rx, y: s.y + cursorY });
        }
        rx += box.width + SUB_GAP;
        contentW = Math.max(contentW, rx - SUB_GAP);
        rowH = Math.max(rowH, box.height);
      }
      cursorY += rowH;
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
    localSections.unshift({
      id: `group:${folder.path}`,
      label: folder.name,
      count: countTotalFiles(folder),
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
    { source: string; target: string; count: number; routeCount: number; cycle: boolean; backwards: boolean; line: number; sampleLabel: string }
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
    } else {
      aggMap.set(key, {
        source: src,
        target: dst,
        count: 1,
        routeCount: e.kind === 'routeCall' ? 1 : 0,
        cycle: e.isCycleEdge,
        backwards: e.isBackwardsEdge ?? false,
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
    // Traverse any remaining cycle-rooted chains instead of collapsing them all into depth 0
    for (const n of comp) {
      if (!depth.has(n.file.relativePath)) {
        bfsFrom([n.file.relativePath]);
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
        const h = measureCardHeight(data, foldState);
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
      label: `Connected flow ${idx + 1}`,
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
      const h = measureCardHeight(data, foldState);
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
      label: 'Standalone & unreferenced',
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
