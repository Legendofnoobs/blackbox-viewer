import assert from 'node:assert/strict';
import test from 'node:test';
import { computeGraphLayout } from '../layout';
import type { FileCategory, GraphEdge, GraphNode } from '../types';

function makeNode(
  relativePath: string,
  category: FileCategory = 'source'
): GraphNode {
  const parts = relativePath.split('/');
  const name = parts.pop()!;
  const directory = parts.join('/');
  return {
    file: {
      relativePath,
      name,
      directory,
      sizeBytes: 100,
      lineCount: 16,
      language: 'typescript',
      category,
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
  };
}

function makeEdge(
  source: string,
  target: string,
  kind: GraphEdge['kind'] = 'import'
): GraphEdge {
  return {
    source,
    target,
    kind,
    label: `${source}->${target}`,
    line: 1,
    isCycleEdge: false,
    isBackwardsEdge: false,
  };
}

test('Auto ignores self-loops and cochange edges when forming islands', () => {
  const nodes = [
    makeNode('solo/self.ts'),
    makeNode('a/one.ts'),
    makeNode('b/two.ts'),
  ];
  const edges = [
    makeEdge('solo/self.ts', 'solo/self.ts', 'import'),
    makeEdge('a/one.ts', 'b/two.ts', 'cochange'),
  ];
  const layout = computeGraphLayout(nodes, edges, 'auto');
  const islands = layout.sections.filter((s) => s.variant === 'island');
  const orphanSec = layout.sections.find((s) => s.variant === 'orphans');
  assert.equal(islands.length, 0);
  assert.ok(orphanSec);
  assert.equal(orphanSec.count, 3);
  assert.equal(orphanSec.label, 'Standalone files');
  assert.deepEqual(orphanSec.descendantPaths?.sort(), [
    'a/one.ts',
    'b/two.ts',
    'solo/self.ts',
  ]);
});

test('Auto assigns semantic entry-point labels and populates descendantPaths', () => {
  const nodes = [
    makeNode('frontend/CheckoutPage.tsx', 'uiComponent'),
    makeNode('backend/orders.service.ts', 'serviceOrDomain'),
  ];
  const edges = [makeEdge('frontend/CheckoutPage.tsx', 'backend/orders.service.ts')];
  const layout = computeGraphLayout(nodes, edges, 'auto');
  const island = layout.sections.find((s) => s.variant === 'island');
  assert.ok(island);
  assert.equal(island.label, 'CheckoutPage.tsx flow');
  assert.deepEqual(island.descendantPaths?.sort(), [
    'backend/orders.service.ts',
    'frontend/CheckoutPage.tsx',
  ]);
});

test('Auto uses longest-path layering for shortcut edges (A->B->C + A->C)', () => {
  const nodes = [makeNode('src/A.ts'), makeNode('src/B.ts'), makeNode('src/C.ts')];
  const edges = [
    makeEdge('src/A.ts', 'src/B.ts'),
    makeEdge('src/B.ts', 'src/C.ts'),
    makeEdge('src/A.ts', 'src/C.ts'),
  ];
  const layout = computeGraphLayout(nodes, edges, 'auto');
  const a = layout.nodeByPath.get('src/A.ts')!;
  const b = layout.nodeByPath.get('src/B.ts')!;
  const c = layout.nodeByPath.get('src/C.ts')!;
  assert.ok(a.x < b.x, 'A should be left of B');
  assert.ok(b.x < c.x, 'B should be left of C despite A->C shortcut');
});

test('Auto sorts orphans deterministically by category, directory, and name', () => {
  const nodes = [
    makeNode('z/helper.ts', 'utility'),
    makeNode('a/page.tsx', 'uiComponent'),
    makeNode('b/service.ts', 'serviceOrDomain'),
    makeNode('src/connectedA.ts'),
    makeNode('src/connectedB.ts'),
  ];
  const edges = [makeEdge('src/connectedA.ts', 'src/connectedB.ts')];
  const layout = computeGraphLayout(nodes, edges, 'auto');
  const orphanSec = layout.sections.find((s) => s.variant === 'orphans');
  assert.ok(orphanSec);
  assert.equal(orphanSec.label, 'Standalone & unreferenced');
  assert.deepEqual(orphanSec.descendantPaths, [
    'a/page.tsx',
    'b/service.ts',
    'z/helper.ts',
  ]);
});

test('Auto handles pure-cycle islands deterministically regardless of input order', () => {
  const a = makeNode('cyc/a.ts');
  const b = makeNode('cyc/b.ts');
  const edges = [makeEdge('cyc/a.ts', 'cyc/b.ts'), makeEdge('cyc/b.ts', 'cyc/a.ts')];
  const l1 = computeGraphLayout([a, b], edges, 'auto');
  const l2 = computeGraphLayout([b, a], edges, 'auto');
  assert.equal(
    l1.nodeByPath.get('cyc/a.ts')!.x,
    l2.nodeByPath.get('cyc/a.ts')!.x
  );
  assert.equal(
    l1.nodeByPath.get('cyc/b.ts')!.x,
    l2.nodeByPath.get('cyc/b.ts')!.x
  );
});
