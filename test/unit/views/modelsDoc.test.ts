// VSF-061: the model summary over stored runs, and its view.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { LedgerResult, LedgerRun } from '../../../src/history/ledger.ts';
import { modelSummary } from '../../../src/history/modelSummary.ts';
import type { ModelUsage, Verdict } from '../../../src/model/results.ts';
import type { Block, BuiltDoc } from '../../../src/views/doc.ts';
import { buildModelsDoc } from '../../../src/views/modelsDoc.ts';

const use = (name: string, calls: number, over: Partial<ModelUsage> = {}): ModelUsage => ({ name, calls, inputTokens: calls * 100, outputTokens: calls * 10, replayedSteps: 0, ...over });
const res = (verdict: Verdict, models?: string[], label = 'x'): LedgerResult => ({ label, verdict, attempts: 1, folder: 'f', ...(models ? { models } : {}) });
const run = (day: number, models: ModelUsage[] | undefined, results: Record<string, LedgerResult>, costUsd?: number): LedgerRun => {
  const at = `2026-12-0${day}T10:00:00Z`;
  const modelCalls = models ? models.reduce((n, m) => n + m.calls, 0) : 5;
  return { id: `r${day}`, projectId: 'P', projectLabel: 'p', at, profileId: 'run', profileLabel: 'Run', cancelled: false, folders: ['f'], results, usage: { modelCalls, tokens: 0, upperBound: false, ...(models ? { models } : {}), ...(costUsd !== undefined ? { costUsd } : {}) } };
};
const RUNS = [
  run(1, undefined, { t0: res('passed') }), // stored before models were recorded
  run(2, [use('a', 2, { costUsd: 0.5 }), use('b', 1)], { t1: res('passed', ['a', 'b'], 'one'), t2: res('failed', ['a'], 'two') }),
  run(3, [use('b', 6, { costUsd: 0.25, upperBound: true })], { t1: res('failed', ['b'], 'one') }),
  run(4, [use('a', 0, { replayedSteps: 3 })], { t1: res('passed', ['a'], 'one'), t2: res('skipped', ['a'], 'two') }),
];
const stats = (d: BuiltDoc): Record<string, string> => Object.fromEntries(d.doc.blocks.flatMap((b) => (b.type === 'stats' ? b.items.map((i) => [i.label, i.value]) : [])));
const text = (d: BuiltDoc): string => d.doc.blocks.flatMap((b) => (b.type === 'para' ? b.spans.map((s) => s.text) : [])).join('\n');
const table = (d: BuiltDoc, first: string): string[][] => {
  const t = d.doc.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table' && b.columns[0] === first)!;
  assert.ok(t.rows.every((r) => r.length === t.columns.length));
  return t.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')));
};

describe('modelSummary', () => {
  const s = modelSummary(RUNS);

  test('totals per model, most calls first', () => {
    assert.deepEqual(s.models, [
      { name: 'b', runs: 2, calls: 7, inputTokens: 700, outputTokens: 70, replayedSteps: 0, knownUsd: 0.25, unknownCostRuns: 1, upperBound: true, lastAt: RUNS[2]!.at, tests: 1, passRate: 0.5 },
      // A replay-only run is no called run, but it is the last use. The skipped result is not decided.
      { name: 'a', runs: 1, calls: 2, inputTokens: 200, outputTokens: 20, replayedSteps: 3, knownUsd: 0.5, unknownCostRuns: 0, upperBound: false, lastAt: RUNS[3]!.at, tests: 2, passRate: 2 / 3 },
    ]);
  });

  test('the models of one test are next to each other', () => {
    assert.deepEqual(s.tests.map((t) => [t.label, t.model, t.results, t.passRate, t.last]), [
      ['one', 'a', 2, 1, 'passed'],
      ['one', 'b', 2, 0.5, 'failed'],
      ['two', 'a', 2, 0, 'skipped'],
    ]);
  });

  test('a run without recorded models is counted apart; one without calls is not', () => {
    assert.equal(s.unnamedRuns, 1);
    const quiet = run(5, undefined, {});
    quiet.usage!.modelCalls = 0;
    assert.equal(modelSummary([quiet]).unnamedRuns, 0);
  });
});

describe('model summary view', () => {
  test('tiles, models, runs newest first; unknown cost is named, never 0', () => {
    const d = buildModelsDoc('p', RUNS, (id) => id === 't1');
    assert.deepEqual(stats(d), { Models: '2', 'Runs with models': '3 / 4', 'Model calls': '9', Tokens: '≤990', 'Known model cost': '$0.75 + 1 run(s) unknown' });
    const models = table(d, 'Model');
    assert.deepEqual(models.map((r) => r.slice(0, 9)), [
      ['b', '2', '7', '≤700', '≤70', '$0.25 + 1 run(s) unknown', '0', '1', '50%'],
      ['a', '1', '2', '200', '20', '$0.50', '3', '2', '67%'],
    ]);
    assert.deepEqual(table(d, 'Run').map((r) => r[2]), ['a (replayed)', 'b', 'a, b']);
    assert.match(text(d), /1 earlier run\(s\) made model calls but were stored before models were recorded/);
    assert.deepEqual([...d.actions.values()].filter((a) => a.kind === 'reveal'), [{ kind: 'reveal', variantId: 't1' }, { kind: 'reveal', variantId: 't1' }]);
    assert.deepEqual([...d.actions.values()].filter((a) => a.kind === 'report').map((a) => a.runId), ['r4', 'r3', 'r2']);
  });

  test('cost of a model: unknown in every run → unknown; only replayed → no cost', () => {
    const d = buildModelsDoc('p', [run(2, [use('a', 1), use('b', 0, { replayedSteps: 1 })], {})], () => false);
    assert.deepEqual(table(d, 'Model').map((r) => r[5]), ['unknown', '—']);
    assert.equal(stats(d)['Known model cost'], 'unknown');
  });

  test('ACP: marked in every table, turns instead of calls, and a note', () => {
    const d = buildModelsDoc('p', [run(2, [use('a', 1), use('claude', 6, { acp: true })], { t1: res('passed', ['claude'], 'one'), t2: res('passed', ['a'], 'two') })], () => false);
    assert.deepEqual(table(d, 'Model').map((r) => [r[0], r[2]]), [['claude (ACP)', '6 turns'], ['a', '1']]);
    assert.deepEqual(table(d, 'Test').map((r) => r[1]), ['claude (ACP)', 'a']);
    assert.deepEqual(table(d, 'Run').map((r) => r[2]), ['a, claude (ACP)']);
    assert.match(text(d), /prompt turns/);
    assert.doesNotMatch(text(buildModelsDoc('p', RUNS, () => false)), /ACP/);
  });

  test('empty states: no runs; runs that name no model', () => {
    assert.match(text(buildModelsDoc('p', [], () => false)), /No runs recorded yet/);
    const d = buildModelsDoc('p', [RUNS[0]!], () => false);
    assert.match(text(d), /None of the 1 stored run\(s\) names a model/);
    assert.match(text(d), /1 earlier run/);
    assert.ok(d.doc.blocks.every((b) => b.type === 'para'));
  });

  test('long lists are cut and say so', () => {
    const many = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`t${i}`, res('passed', ['a'], `test ${i}`)]));
    const d = buildModelsDoc('p', [run(2, [use('a', 1)], many)], () => false);
    assert.equal(table(d, 'Test').length, 100);
    assert.match(text(d), /and 30 more rows/);
  });
});
