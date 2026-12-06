// Planner tests against the real fixture listing, with a preflight that simulates e2e 0.26 selection
// semantics as measured in SPIKE-02 (see simulatedE2e.ts).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { TestVariant } from '../../../src/model/types.ts';
import { escapeRegex, exactTitleGrep, selectionArgs, type Selection } from '../../../src/model/selection.ts';
import { planRun, type Plan } from '../../../src/testing/selectionPlanner.ts';
import { simulate, v, variants } from './simulatedE2e.ts';

const label = (x: TestVariant): string => `${x.target}:${x.titlePath.join(' > ')}`;

const calls: Selection[] = [];
const preflight = async (s: Selection): Promise<TestVariant[]> => {
  calls.push(s);
  return simulate(s);
};
const plan = (include: TestVariant[], exclude: TestVariant[] = []): Promise<Plan> => planRun({ variants, intent: { include: include.map((x) => x.id), exclude: exclude.map((x) => x.id) }, preflight });

describe('selection helpers', () => {
  test('exact grep escapes metacharacters and anchors', () => {
    const g = exactTitleGrep(['price is $5 (approx.) [beta] *new*']);
    assert.ok(new RegExp(g).test('price is $5 (approx.) [beta] *new*'));
    assert.ok(!new RegExp(exactTitleGrep(['price is'])).test('price is $5 (approx.) [beta] *new*'));
    assert.equal(escapeRegex('a/b'), 'a\\/b');
  });

  test('args are an array, never a shell string', () => {
    assert.deepEqual(selectionArgs({ files: ['tests/a b.e2e.ts:3'], greps: ['^x$'], targets: ['wide'] }), ['tests/a b.e2e.ts:3', '--grep', '^x$', '--target', 'wide']);
  });
});

describe('planRun', () => {
  test('whole project → plain invocation', async () => {
    const p = await plan(variants);
    assert.equal(p.kind, 'exact');
    assert.equal(p.kind === 'exact' && p.strategy, 'whole-project');
    assert.deepEqual(p.kind === 'exact' && p.invocations[0]!.selection, { files: [], greps: [] });
  });

  test('a whole file on all targets → file positional only', async () => {
    const p = await plan(variants.filter((x) => x.file === 'tests/duplicate.e2e.ts'));
    assert.equal(p.kind === 'exact' && p.strategy, 'whole-files');
    assert.deepEqual(p.kind === 'exact' && p.invocations[0]!.selection, { files: ['tests/duplicate.e2e.ts'], greps: [] });
  });

  test('a single same-line test on one target is exact (file:line + grep + target)', async () => {
    const p = await plan([v('same line A')]);
    assert.equal(p.kind, 'exact');
    if (p.kind !== 'exact') return;
    assert.deepEqual(p.invocations[0]!.selection, { files: ['tests/structure.e2e.ts:17'], greps: ['^same line A$'], targets: ['wide'] });
    assert.deepEqual(p.invocations[0]!.variants, [v('same line A').id]);
  });

  test('one test.each row is exact', async () => {
    const p = await plan([v('signs in as Grace', 'narrow')]);
    assert.ok(p.kind === 'exact' && p.invocations[0]!.variants.length === 1);
  });

  test('duplicate titles in different files: only the chosen one runs', async () => {
    const chosen = variants.find((x) => x.file === 'tests/nested/duplicate.e2e.ts' && x.target === 'wide')!;
    const p = await plan([chosen]);
    assert.ok(p.kind === 'exact');
    assert.deepEqual(p.kind === 'exact' && p.invocations[0]!.variants, [chosen.id]);
  });

  test('sparse A/wide + B/narrow → batched per target, never the Cartesian product', async () => {
    const a = v('passes', 'wide');
    const b = v('tagged smoke', 'narrow');
    const p = await plan([a, b]);
    assert.equal(p.kind, 'batched');
    if (p.kind !== 'batched') return;
    const ran = p.invocations.flatMap((i) => i.variants).map((id) => label(variants.find((x) => x.id === id)!)).sort();
    assert.deepEqual(ran, ['narrow:tagged smoke', 'wide:passes']);
  });

  test('a session consumer pulls in its setup as a disclosed dependency', async () => {
    const p = await plan([v('uses the saved session')]);
    assert.equal(p.kind, 'exact');
    assert.deepEqual(p.kind === 'exact' && p.dependencies.map((id) => label(variants.find((x) => x.id === id)!)), ['wide:log in']);
  });

  test('one serial member pulls in the whole group as a dependency', async () => {
    const p = await plan([v('checkout > pays')]);
    assert.equal(p.kind, 'exact');
    assert.deepEqual(p.kind === 'exact' && p.dependencies.map((id) => label(variants.find((x) => x.id === id)!)), ['wide:checkout > adds an item']);
  });

  test('excluding a required setup is disclosed, not silently run', async () => {
    const p = await plan([v('uses the saved session')], [v('log in')]);
    assert.equal(p.kind, 'widened');
    assert.deepEqual(p.kind === 'widened' && p.excludedDependencies, [v('log in').id]);
  });

  test('exclusion inside a container is honoured exactly', async () => {
    const file = variants.filter((x) => x.file === 'tests/outcomes.e2e.ts');
    const p = await plan(file, [v('times out', 'wide')]);
    assert.notEqual(p.kind, 'widened');
    const ran = p.kind === 'exact' || p.kind === 'batched' ? p.invocations.flatMap((i) => i.variants) : [];
    assert.ok(!ran.includes(v('times out', 'wide').id));
    assert.ok(ran.includes(v('times out', 'narrow').id));
  });

  test('only a setup selected → blocked with an explanation', async () => {
    assert.equal((await plan([v('log in')])).kind, 'blocked');
  });

  test('empty after exclusions → empty, and no preflight is spent', async () => {
    calls.length = 0;
    assert.equal((await plan([v('passes')], [v('passes')])).kind, 'empty');
    assert.equal(calls.length, 0);
  });

  test('when no exact or batched plan exists, extras are listed for approval', async () => {
    // A preflight that always adds an unrelated test forces widening.
    const leaky = async (s: Selection): Promise<TestVariant[]> => [...simulate(s), v('tagged smoke', 'narrow')];
    const p = await planRun({ variants, intent: { include: [v('passes').id], exclude: [] }, preflight: leaky });
    assert.equal(p.kind, 'widened');
    assert.deepEqual(p.kind === 'widened' && p.extra, [v('tagged smoke', 'narrow').id]);
  });

  test('a preflight failure never yields a plan that runs anything unverified', async () => {
    const failing = async (): Promise<TestVariant[]> => {
      throw new Error('COLLECTION_ERROR');
    };
    const notes: [string, string][] = [];
    const p = await planRun({ variants, intent: { include: [v('passes').id], exclude: [] }, preflight: failing, note: (s, r) => notes.push([s, r]) });
    assert.equal(p.kind, 'blocked');
    assert.ok(notes.some(([s, r]) => s === 'exact-tests' && /preflight listing failed: COLLECTION_ERROR/.test(r)), JSON.stringify(notes));
  });

  test('why (VSF-042): each declining strategy says why, in order; the plan is unchanged', async () => {
    const leaky = async (s: Selection): Promise<TestVariant[]> => [...simulate(s), v('tagged smoke', 'narrow')];
    const intent = { include: [v('passes').id], exclude: [] };
    const notes: [string, string][] = [];
    const withNotes = await planRun({ variants, intent, preflight: leaky, note: (s, r) => notes.push([s, r]) });
    assert.deepEqual(withNotes, await planRun({ variants, intent, preflight: leaky }));
    assert.deepEqual(
      notes.map(([s]) => s),
      ['whole-project', 'whole-files', 'exact-tests', 'batch-by-target', 'batch-by-test'],
    );
    const why = new Map(notes);
    assert.match(why.get('whole-project')!, /not every test/);
    assert.match(why.get('whole-files')!, /also hold \d+ unselected test\(s\)/);
    assert.match(why.get('exact-tests')!, /would also run 1 unselected test\(s\): tagged smoke \[narrow\]/);
    assert.match(why.get('batch-by-target')!, /one target/);
    assert.match(why.get('batch-by-test')!, /only one test/);
  });
});
