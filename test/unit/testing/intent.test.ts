import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';
import { buildIndex, expandIntent } from '../../../src/testing/intent.ts';
import { buildProjectTree } from '../../../src/testing/treeModel.ts';

const variants = parseListOutput(readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8'), 'p');
const tree = buildProjectTree({ id: 'p', label: 'x', rootPath: resolve('/w'), configPath: resolve('/w/e2e.config.ts') }, variants);
const index = buildIndex([tree]);
const targetOf = (id: string): string | undefined => variants.find((v) => v.id === id)?.target;
const all = (): undefined => undefined;
const idOf = (pred: (n: { label: string; kind: string }) => boolean): string => [...index].find(([id]) => pred(findSpec(id)))![0];
const findSpec = (id: string): { label: string; kind: string } => {
  const walk = (n: typeof tree): typeof tree | undefined => (n.id === id ? n : n.children.map(walk).find(Boolean));
  return walk(tree)!;
};

describe('expandIntent', () => {
  test('run all = every variant of every project', () => {
    const r = expandIntent(undefined, [], index, targetOf, all);
    assert.equal(r.get('p')!.include.length, 40);
  });

  test('a container expands to its variants; exclusions are passed through', () => {
    const file = idOf((n) => n.kind === 'file' && n.label === 'tests/outcomes.e2e.ts');
    const test1 = idOf((n) => n.kind === 'test' && n.label === 'times out');
    const r = expandIntent([file], [test1], index, targetOf, all).get('p')!;
    assert.equal(r.include.length, 12);
    assert.equal(r.exclude.length, 2);
  });

  test('disabled targets are left out of containers', () => {
    const r = expandIntent(undefined, [], index, targetOf, () => ['wide']).get('p')!;
    assert.equal(r.include.length, 20);
    assert.ok(r.include.every((id) => targetOf(id) === 'wide'));
    assert.deepEqual(r.explicitDisabled, []);
  });

  test('a directly clicked leaf on a disabled target is flagged, not silently dropped', () => {
    const narrowLeaf = variants.find((v) => v.target === 'narrow' && v.titlePath.join() === 'passes')!.id;
    const r = expandIntent([narrowLeaf], [], index, targetOf, () => ['wide']).get('p')!;
    assert.deepEqual(r.include, []);
    assert.deepEqual(r.explicitDisabled, [narrowLeaf]);
  });

  test('unknown ids are ignored', () => {
    assert.equal(expandIntent(['nope'], [], index, targetOf, all).size, 0);
  });
});
