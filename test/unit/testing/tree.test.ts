import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';
import { reconcile, type CollectionLike, type ItemLike, type ItemOps } from '../../../src/testing/reconcile.ts';
import type { ProjectInfo } from '../../../src/model/types.ts';
import { buildProjectTree, errorProjectNode, tagVariants, type NodeSpec } from '../../../src/testing/treeModel.ts';

const listJson = readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8');
const project: ProjectInfo = { id: 'p:1', label: 'fixture / e2e.config.ts', rootPath: resolve('/ws/fixture'), configPath: resolve('/ws/fixture/e2e.config.ts') };
const variants = parseListOutput(listJson, project.id);
const tree = buildProjectTree(project, variants);

const find = (n: NodeSpec, pred: (n: NodeSpec) => boolean): NodeSpec | undefined => (pred(n) ? n : n.children.map((c) => find(c, pred)).find(Boolean));
const all = (n: NodeSpec): NodeSpec[] => [n, ...n.children.flatMap(all)];

describe('buildProjectTree', () => {
  test('project › files, sorted, with every variant runnable from the root', () => {
    assert.equal(tree.kind, 'project');
    const files = tree.children.map((c) => c.label);
    assert.deepEqual(files, [...files].sort());
    assert.ok(files.includes('tests/nested/duplicate.e2e.ts'));
    assert.equal(tree.variantIds.length, 40);
  });

  test('multi-target tests become a test node with one child per target', () => {
    const passes = find(tree, (n) => n.kind === 'test' && n.label === 'passes')!;
    assert.deepEqual(passes.children.map((c) => c.label), ['narrow', 'wide']);
    assert.ok(passes.children.every((c) => c.kind === 'variant' && c.variantIds.length === 1));
    assert.deepEqual(passes.range, { line: 4, column: 0 });
    assert.equal(passes.path, join(project.rootPath, 'tests/outcomes.e2e.ts'));
  });

  test('describe blocks nest; serial members stay under their describe', () => {
    const outer = find(tree, (n) => n.kind === 'suite' && n.label === 'outer')!;
    assert.equal(outer.children[0]?.label, 'inner');
    const checkout = find(tree, (n) => n.kind === 'suite' && n.label === 'checkout')!;
    assert.deepEqual(checkout.children.map((c) => c.label), ['adds an item', 'pays']);
    assert.equal(checkout.variantIds.length, 4);
  });

  test('same-title tests in different files stay separate', () => {
    const dups = all(tree).filter((n) => n.kind === 'test' && n.label === 'duplicate title');
    assert.equal(dups.length, 2);
    assert.notEqual(dups[0]!.id, dups[1]!.id);
  });

  test('a single-target project gets compact leaves whose id is the variant id', () => {
    const wideOnly = variants.filter((v) => v.target === 'wide');
    const compact = buildProjectTree(project, wideOnly);
    const leaf = find(compact, (n) => n.label === 'passes')!;
    assert.equal(leaf.kind, 'variant');
    assert.equal(leaf.description, 'wide');
    assert.equal(leaf.id, wideOnly.find((v) => v.titlePath.join() === 'passes')!.id);
    // Same variant id is also used when there are two targets, so results keep their node.
    assert.ok(find(tree, (n) => n.id === leaf.id));
  });

  test('setup, skip and tags are visible', () => {
    const skipped = find(tree, (n) => n.kind === 'variant' && n.description?.startsWith('skipped') === true)!;
    assert.equal(skipped.description, 'skipped: fixture: intentional skip');
    assert.equal(find(tree, (n) => n.kind === 'test' && n.label === 'log in')?.description, 'setup');
    assert.deepEqual(find(tree, (n) => n.kind === 'test' && n.label === 'tagged smoke')?.tags, ['smoke']);
  });

  test('ids are unique across the whole tree', () => {
    const ids = all(tree).map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test('error project node carries the message and no children', () => {
    const n = errorProjectNode(project, 'E2E_NOT_INSTALLED');
    assert.equal(n.error, 'E2E_NOT_INSTALLED');
    assert.deepEqual(n.children, []);
    assert.equal(n.description, undefined);
    assert.equal(errorProjectNode(project, 'TIMEOUT', 'listing failed').description, 'listing failed');
  });
});

// Fake collection with the same shape as vscode.TestItemCollection.
class FakeItem implements ItemLike<FakeItem> {
  readonly id: string;
  path: string | undefined;
  label = '';
  description: string | undefined;
  readonly children = new FakeCollection();
  readonly serial: number;
  static created = 0;
  constructor(spec: NodeSpec) {
    this.id = spec.id;
    this.path = spec.path;
    this.serial = ++FakeItem.created;
  }
}
class FakeCollection implements CollectionLike<FakeItem> {
  readonly map = new Map<string, FakeItem>();
  get = (id: string): FakeItem | undefined => this.map.get(id);
  add = (item: FakeItem): void => void this.map.set(item.id, item);
  delete = (id: string): void => void this.map.delete(id);
  forEach = (cb: (item: FakeItem) => void): void => this.map.forEach(cb);
}
const ops: ItemOps<FakeItem> = {
  create: (s) => new FakeItem(s),
  mustRecreate: (i, s) => i.path !== s.path,
  apply: (i, s) => {
    i.label = s.label;
    i.description = s.description;
  },
};

describe('tagVariants (flaky tag)', () => {
  test('tags the variant and its multi-target test node, nothing else; idempotent', () => {
    const t = buildProjectTree(project, variants);
    const passes = find(t, (n) => n.kind === 'test' && n.label === 'passes')!;
    const wide = passes.children.find((c) => c.label === 'wide')!;
    assert.equal(tagVariants(t, new Set([wide.id]), 'flaky'), true);
    tagVariants(t, new Set([wide.id]), 'flaky');
    assert.deepEqual(all(t).filter((n) => n.tags.includes('flaky')).map((n) => n.id).sort(), [passes.id, wide.id].sort());
    assert.equal(wide.tags.filter((x) => x === 'flaky').length, 1);
    assert.equal(tagVariants(t, new Set(['nope']), 'flaky'), false);
  });
});

describe('reconcile', () => {
  test('keeps surviving items, removes vanished ones, adds new ones', () => {
    const root = new FakeCollection();
    reconcile(root, [tree], ops);
    const before = root.get(project.id)!;
    const keptFile = before.children.get(tree.children[0]!.id)!;

    // Simulate a refresh where one file disappeared and a test was renamed.
    const next = buildProjectTree(
      project,
      variants.filter((v) => v.file !== 'tests/duplicate.e2e.ts').map((v) => (v.titlePath.join() === 'passes' ? { ...v, id: `${v.id}-renamed`, titlePath: ['passes now'] } : v)),
    );
    reconcile(root, [next], ops);
    const after = root.get(project.id)!;
    assert.equal(after, before, 'project item object is preserved');
    assert.equal(after.children.get(keptFile.id), keptFile, 'unchanged file item is preserved');
    assert.equal(after.children.get(tree.children.find((c) => c.label === 'tests/duplicate.e2e.ts')!.id), undefined);
    const countIds = (c: FakeCollection): number => [...c.map.values()].reduce((n, i) => n + 1 + countIds(i.children), 0);
    assert.equal(countIds(root), all(next).length);
  });

  test('recreates an item whose path changed (uri is read-only in VS Code)', () => {
    const root = new FakeCollection();
    reconcile(root, [tree], ops);
    const first = root.get(project.id)!;
    reconcile(root, [{ ...tree, path: '/elsewhere/e2e.config.ts' }], ops);
    assert.notEqual(root.get(project.id), first);
  });
});
