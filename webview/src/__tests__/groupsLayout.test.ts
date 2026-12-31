import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeGraphLayout,
  getAllFolderPaths,
  getCollapsibleTopLevelFolderPaths,
} from '../layout';
import type { GraphEdge, GraphNode } from '../types';

function makeNode(
  relativePath: string,
  overrides: Partial<GraphNode> & { language?: GraphNode['file']['language'] } = {}
): GraphNode {
  const parts = relativePath.split('/');
  const name = parts.pop()!;
  const directory = parts.join('/');
  return {
    file: {
      relativePath,
      name,
      directory,
      sizeBytes: 120,
      lineCount: 20,
      language: overrides.language ?? 'typescript',
      category: 'source',
      visibility: 'shown',
    },
    symbols: [],
    imports: [],
    previewLines: [],
    outgoingCount: 0,
    incomingCount: 0,
    inCycle: false,
    backwardsCount: 0,
    ruleViolationCount: 0,
    isHub: false,
    isUnreferenced: false,
    churnCount: 0,
    gitStatus: null,
    summary: null,
    ...overrides,
  };
}

test('getCollapsibleTopLevelFolderPaths handles compressed single-child folders', () => {
  const nodes = [
    makeNode('backend-py/routes/orders.py', { language: 'python' }),
    makeNode('backend-ts/controllers/orders.ts'),
    makeNode('backend-ts/services/orders.ts'),
  ];
  const top = getCollapsibleTopLevelFolderPaths(nodes).sort();
  assert.deepEqual(top, ['backend-py/routes', 'backend-ts']);
});

test('getCollapsibleTopLevelFolderPaths descends through single-root src/ wrapper', () => {
  const nodes = [
    makeNode('src/components/Button.tsx'),
    makeNode('src/pages/Home.tsx'),
    makeNode('src/services/api.ts'),
  ];
  const top = getCollapsibleTopLevelFolderPaths(nodes).sort();
  assert.deepEqual(top, ['src/components', 'src/pages', 'src/services']);
});

test('getAllFolderPaths returns compressed folder hierarchy', () => {
  const nodes = [
    makeNode('app/api/orders.ts'),
    makeNode('app/services/orders.ts'),
    makeNode('app/index.ts'),
  ];
  const all = getAllFolderPaths(nodes).sort();
  assert.deepEqual(all, ['app', 'app/api', 'app/services']);
});

test('layoutByGroups populates rich metadata and preserves isRuleViolation on aggregated edges', () => {
  const nodes = [
    makeNode('backend/routes/a.ts', {
      gitStatus: 'M',
      inCycle: true,
      backwardsCount: 2,
      ruleViolationCount: 1,
      isUnreferenced: false,
      language: 'typescript',
    }),
    makeNode('backend/routes/b.py', {
      gitStatus: null,
      inCycle: false,
      backwardsCount: 0,
      ruleViolationCount: 0,
      isUnreferenced: true,
      language: 'python',
    }),
    makeNode('frontend/index.ts'),
  ];
  const edges: GraphEdge[] = [
    {
      source: 'frontend/index.ts',
      target: 'backend/routes/a.ts',
      kind: 'routeCall',
      label: '/orders',
      line: 3,
      isCycleEdge: false,
      isBackwardsEdge: true,
      isRuleViolation: true,
    },
    {
      source: 'frontend/index.ts',
      target: 'backend/routes/b.py',
      kind: 'import',
      label: './b',
      line: 4,
      isCycleEdge: false,
      isBackwardsEdge: false,
      isRuleViolation: false,
    },
  ];

  const layout = computeGraphLayout(nodes, edges, 'groups', new Set(['backend/routes']));
  const folder = layout.nodeByPath.get('__folder__:backend/routes');
  assert.ok(folder, 'expected collapsed folder node');
  assert.equal(folder.isFolder, true);
  assert.equal(folder.folderFileCount, 2);
  assert.equal(folder.folderDirectFileCount, 2);
  assert.equal(folder.folderModifiedCount, 1);
  assert.equal(folder.folderCycleCount, 1);
  assert.equal(folder.folderBackwardsCount, 2);
  assert.equal(folder.folderRuleViolationCount, 1);
  assert.equal(folder.folderUnreferencedCount, 1);
  assert.deepEqual(folder.folderLanguages, [
    { language: 'python', count: 1 },
    { language: 'typescript', count: 1 },
  ]);
  assert.deepEqual(folder.folderDescendantPaths?.sort(), [
    'backend/routes/a.ts',
    'backend/routes/b.py',
  ]);

  assert.equal(layout.edges.length, 1);
  const agg = layout.edges[0];
  assert.equal(agg.source, 'frontend/index.ts');
  assert.equal(agg.target, '__folder__:backend/routes');
  assert.equal(agg.kind, 'routeCall');
  assert.equal(agg.label, '2 links (1 route)');
  assert.equal(agg.isBackwardsEdge, true);
  assert.equal(agg.isRuleViolation, true);
});

test('layoutByGroups populates directCount, childFolderCount, and descendantPaths on sections', () => {
  const nodes = [
    makeNode('src/index.ts'),
    makeNode('src/utils/a.ts'),
    makeNode('src/utils/b.ts'),
  ];
  const layout = computeGraphLayout(nodes, [], 'groups', new Set());
  const srcSec = layout.sections.find((s) => s.folderPath === 'src');
  assert.ok(srcSec, 'expected src section');
  assert.equal(srcSec.count, 3);
  assert.equal(srcSec.directCount, 1);
  assert.equal(srcSec.childFolderCount, 1);
  assert.equal(srcSec.descendantPaths?.length, 3);
});
