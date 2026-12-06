// Exact alternatives (VSF-042) on the fixture listing with the simulated e2e preflight. A preflight
// whose --grep over-matches (adds the other tests of the file) forces the widening these explain.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Selection } from '../../../src/model/selection.ts';
import type { TestVariant } from '../../../src/model/types.ts';
import { alternatives, candidates } from '../../../src/testing/selectionAlternatives.ts';
import { planRun } from '../../../src/testing/selectionPlanner.ts';
import { simulate, v, variants } from './simulatedE2e.ts';

/** e2e as simulated, except that a title filter also runs the other tests of the same files. */
const greedyGrep = async (s: Selection): Promise<TestVariant[]> => {
  const ran = simulate(s);
  if (s.greps.length === 0) return ran;
  const files = new Set(ran.map((x) => x.file));
  return [...new Set([...ran, ...variants.filter((x) => x.kind === 'test' && files.has(x.file) && (!s.targets || s.targets.includes(x.target)))])];
};

test('a widened selection gets the whole file as an exact alternative that adds the other tests', async () => {
  const intended = [v('passes')];
  const ctx = { variants, intent: { include: intended.map((x) => x.id), exclude: [] }, preflight: greedyGrep };
  assert.equal((await planRun(ctx)).kind, 'widened', 'the scenario widens');
  const alts = await alternatives(ctx, intended);
  assert.ok(alts.length >= 1 && alts.length <= 3);
  const files = alts.find((a) => a.kind === 'files')!;
  assert.equal(files.tier, 'exact');
  assert.deepEqual(files.drops, []);
  assert.ok(files.adds.length > 0 && files.variantIds.includes(v('passes').id));
  assert.ok(files.variantIds.every((id) => variants.find((x) => x.id === id)!.target === 'wide'), 'the chosen targets only');
  // AC3: each alternative plans exactly again; none widens.
  for (const a of alts) {
    const p = await planRun({ ...ctx, intent: { include: a.variantIds, exclude: [] } });
    assert.ok(p.kind === 'exact' || p.kind === 'batched', `${a.kind}: ${p.kind}`);
  }
});

test('candidates: describe block, files, largest target part and largest file part; excluded ids never offered', async () => {
  const nested = variants.filter((x) => x.kind === 'test' && x.titlePath.length > 1 && x.target === 'wide');
  assert.ok(nested.length > 0, 'fixture has tests in describe blocks');
  const pick = [nested[0]!, v('passes'), v('passes', 'narrow')];
  const kinds = candidates(variants, pick).map((c) => c.kind);
  assert.deepEqual(kinds, ['describe', 'files', 'target', 'file']);
  const target = candidates(variants, pick).find((c) => c.kind === 'target')!;
  assert.ok(target.set.every((x) => x.target === 'wide') && target.set.length === 2);

  const excluded = v('fails on assertion');
  // Faithful preflight: the files set minus the excluded test still plans exactly (by title).
  const ctx = { variants, intent: { include: [v('passes').id], exclude: [excluded.id] }, preflight: async (s: Selection) => simulate(s) };
  const withExclusion = await alternatives(ctx, [v('passes')]);
  assert.ok(withExclusion.length > 0, 'the check below needs alternatives');
  for (const a of withExclusion) assert.ok(!a.variantIds.includes(excluded.id), a.kind);
  // Filtered tests are never offered.
  for (const a of withExclusion) assert.ok(a.variantIds.every((id) => variants.find((x) => x.id === id)!.disposition !== 'filtered'), a.kind);
});

test('no candidate equal to the request, and at most 3 alternatives', async () => {
  // Every runnable wide test of the file except one, plus that file's tests elsewhere: candidates exist.
  const file = v('passes').file;
  const all = variants.filter((x) => x.kind === 'test' && x.disposition !== 'filtered' && x.file === file && x.target === 'wide');
  const kinds = candidates(variants, all).map((c) => c.kind);
  assert.ok(kinds.includes('files'), 'a files candidate is built');
  const ctx = { variants, intent: { include: all.map((x) => x.id), exclude: [] }, preflight: greedyGrep };
  const alts = await alternatives(ctx, all);
  assert.ok(alts.every((a) => a.kind !== 'files'), 'the files candidate equals the request, so it is not offered');
  assert.ok(alts.length <= 3);
});
