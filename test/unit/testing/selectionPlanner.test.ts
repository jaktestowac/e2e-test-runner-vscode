// Planner tests against the real fixture listing, with a preflight that simulates e2e 0.26 selection
// semantics as measured in SPIKE-02 (positionals, any-of --grep on joined title path, --target,
// setups pulled in for sessions, serial groups run whole, NO_TESTS when no test remains).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import type { TestVariant } from '../../../src/model/types.ts';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';
import { escapeRegex, exactTitleGrep, selectionArgs, type Selection } from '../../../src/model/selection.ts';
import { planRun, type Plan } from '../../../src/testing/selectionPlanner.ts';

const variants = parseListOutput(readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8'), 'p');
const v = (title: string, target = 'wide'): TestVariant => {
  const found = variants.find((x) => x.titlePath.join(' > ') === title && x.target === target);
  if (!found) throw new Error(`no variant ${target}:${title}`);
  return found;
};
const label = (x: TestVariant): string => `${x.target}:${x.titlePath.join(' > ')}`;

export function simulate(selection: Selection): TestVariant[] {
  const pos = selection.files.map((f) => {
    const m = /^(.+):([1-9]\d*)$/.exec(f);
    return m ? { file: m[1]!, line: Number(m[2]) } : { file: f, line: undefined };
  });
  const greps = selection.greps.map((g) => new RegExp(g));
  let picked = variants.filter(
    (x) =>
      x.kind === 'test' &&
      (pos.length === 0 || pos.some((p) => p.file === x.file && (p.line === undefined || x.source?.line === p.line - 1))) &&
      (greps.length === 0 || greps.some((g) => g.test(x.titlePath.join(' ')))) &&
      (!selection.targets || selection.targets.includes(x.target)),
  );
  // serial groups run whole (after filters), per target
  const serial = variants.filter((x) => x.serialId && picked.some((p) => p.serialId === x.serialId && p.target === x.target));
  picked = [...new Set([...picked, ...serial])];
  if (picked.length === 0) throw new Error('NO_TESTS');
  const setups = variants.filter((x) => x.kind === 'setup' && x.sessions.some((s) => picked.some((p) => p.session === s && p.target === x.target)));
  return [...picked, ...setups];
}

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
    const p = await planRun({ variants, intent: { include: [v('passes').id], exclude: [] }, preflight: failing });
    assert.equal(p.kind, 'blocked');
  });
});
