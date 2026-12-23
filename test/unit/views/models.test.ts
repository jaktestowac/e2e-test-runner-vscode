// VSF-061: models in the stored run, the run report, the comparison and the insights.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ledgerResult, ledgerUsage, readLedgerRun, type LedgerRun } from '../../../src/history/ledger.ts';
import { mergeModels, modelNames } from '../../../src/model/modelUsage.ts';
import type { ModelUsage, NormalizedResult, RunUsage, TestUsage } from '../../../src/model/results.ts';
import { formatRunUsage } from '../../../src/stats/usageFormat.ts';
import type { Block, BuiltDoc } from '../../../src/views/doc.ts';
import { buildCompareDoc, buildInsightsDoc, buildReportDoc } from '../../../src/views/historyDocs.ts';

type Table = Extract<Block, { type: 'table' }>;
const A: ModelUsage = { name: 'openai/a', calls: 3, inputTokens: 1000, outputTokens: 50, replayedSteps: 0, costUsd: 0.5 };
const REPLAYED: ModelUsage = { name: 'openai/b', calls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 2 };

const testUsage = (models: ModelUsage[]): TestUsage => ({ agentSteps: 1, replayedSteps: 0, liveSteps: 1, modelCalls: 3, inputTokens: 1000, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, upperBound: false, models, incomplete: false });
const runUsage = (models: ModelUsage[]): RunUsage => ({ modelCalls: 3, inputTokens: 1000, outputTokens: 50, costUsd: 0.5, upperBound: false, incomplete: false, models });
const reported = (models: ModelUsage[]): NormalizedResult => ({ frameworkId: 'f', verdict: 'passed', attempts: [], artifacts: [], usage: testUsage(models) });

const run = (id: string, models: ModelUsage[]): LedgerRun => ({
  id,
  projectId: 'P',
  projectLabel: 'p',
  at: `2026-12-0${id}T10:00:00Z`,
  profileId: 'run',
  profileLabel: 'Run',
  cancelled: false,
  folders: [id],
  results: { x: ledgerResult('x', 'x.e2e.ts', id, 'errored', reported(models)), y: ledgerResult('y', 'y.e2e.ts', id, 'passed', undefined) },
  usage: ledgerUsage(runUsage(models)),
});
/** As stored before VSF-061. */
const old = (id: string): LedgerRun => {
  const r = run(id, []);
  delete r.usage!.models;
  return r;
};
const report = (r: LedgerRun, details?: ReadonlyMap<string, NormalizedResult>): BuiltDoc => buildReportDoc({ run: r, traces: new Map(), runDirs: [], exists: () => false, ...(details ? { details } : {}) });
const tables = (d: BuiltDoc): Table[] => d.doc.blocks.filter((b): b is Table => b.type === 'table');
const rows = (t: Table): string[][] => t.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')));
const modelTable = (d: BuiltDoc): Table | undefined => tables(d).find((t) => t.columns[0] === 'Model');
const results = (d: BuiltDoc): Table => tables(d).find((t) => t.caption === 'All results of this run')!;
const paras = (d: BuiltDoc): string[] => d.doc.blocks.flatMap((b) => (b.type === 'para' ? [b.spans.map((s) => s.text).join('')] : []));

describe('mergeModels', () => {
  test('sums per model, sorted by name; inputs are not changed', () => {
    const first = { ...A };
    assert.deepEqual(mergeModels([[REPLAYED, first], [A]]), [{ ...A, calls: 6, inputTokens: 2000, outputTokens: 100, costUsd: 1 }, REPLAYED]);
    assert.deepEqual(first, A);
  });

  test('a call without a cost makes that model unknown, in any order; a replay does not', () => {
    const { costUsd: _c, ...noCost } = A;
    for (const lists of [[[A], [noCost]], [[noCost], [A]], [[noCost, A], [A]]]) assert.equal('costUsd' in mergeModels(lists)[0]!, false);
    assert.equal(mergeModels([[A], [{ ...REPLAYED, name: A.name }]])[0]!.costUsd, 0.5);
  });

  test('a model that was only replayed is marked', () => assert.equal(modelNames([A, REPLAYED]), 'openai/a, openai/b (replayed)'));
});

test('run usage line names the models, also when all steps were replayed', () => {
  assert.match(formatRunUsage(runUsage([A])), /estimated cost \$0\.50 · openai\/a\.$/);
  const { costUsd: _c, ...u } = runUsage([REPLAYED]);
  assert.equal(formatRunUsage({ ...u, modelCalls: 0 }), 'Model usage: no model calls · openai/b (replayed).');
});

describe('stored run', () => {
  test('models survive the JSON round trip', () => {
    const r = run('1', [A, REPLAYED]);
    const back = readLedgerRun(JSON.parse(JSON.stringify(r)))!;
    assert.deepEqual(back.usage!.models, [A, REPLAYED]);
    assert.deepEqual(back.results['x']!.models, ['openai/a', 'openai/b']);
  });

  test('malformed models are dropped; the result and the usage stay', () => {
    for (const bad of ['a', [1], [{ name: 'x' }], null]) {
      const raw = JSON.parse(JSON.stringify(run('1', [A])));
      raw.usage.models = bad;
      raw.results.x.models = bad === 'a' ? 'a' : [1];
      const back = readLedgerRun(raw)!;
      assert.equal('models' in back.usage!, false, JSON.stringify(bad));
      assert.equal(back.usage!.modelCalls, 3);
      assert.equal('models' in back.results['x']!, false);
      assert.equal(back.results['x']!.modelCalls, 3);
    }
  });
});

describe('run report', () => {
  test('one row per model, and a Models column in the results', () => {
    const d = report(run('1', [A, REPLAYED]));
    assert.deepEqual(rows(modelTable(d)!), [
      ['openai/a', '3', '1,000', '50', '0', '$0.50'],
      ['openai/b', '0', '—', '—', '2', '—'],
    ]);
    assert.equal(results(d).columns.at(-1), 'Models');
    assert.deepEqual(rows(results(d)).map((r) => r.at(-1)), ['openai/a, openai/b', '—']);
  });

  test('an ACP agent is marked in the table, the results and the insights', () => {
    const r = run('1', [{ ...A, acp: true }]);
    assert.deepEqual(rows(modelTable(report(r))!)[0]!.slice(0, 2), ['openai/a (ACP)', '3 turns']);
    assert.equal(rows(results(report(r)))[0]!.at(-1), 'openai/a (ACP)');
    const cost = tables(buildInsightsDoc('p', [r], () => false)).find((t) => t.caption.startsWith('Model cost per test'))!;
    assert.equal(rows(cost)[0]!.at(-1), 'openai/a (ACP)');
  });

  test('no models → no table and no column', () => {
    const d = report(run('1', []));
    assert.equal(modelTable(d), undefined);
    assert.equal(results(d).columns.at(-1), 'Cost');
    assert.ok(rows(results(d)).every((r) => r.length === results(d).columns.length));
  });

  test('a run stored before models were kept takes them from its report', () => {
    const o = old('1');
    assert.equal(modelTable(report(o)), undefined);
    const d = report(o, new Map([['x', reported([A])]]));
    assert.equal(rows(modelTable(d)!)[0]![0], 'openai/a');
    assert.equal(rows(results(d))[0]!.at(-1), 'openai/a');
  });
});

describe('comparison and insights', () => {
  const models = (d: BuiltDoc): string[] => paras(d).filter((p) => p.startsWith('Models:'));
  test('comparison: changed, same, and silent when a run did not record its models', () => {
    assert.deepEqual(models(buildCompareDoc(run('1', [A]), run('2', [REPLAYED]), () => false)), ['Models: openai/a → openai/b (replayed)']);
    assert.deepEqual(models(buildCompareDoc(run('1', [A]), run('2', [A]), () => false)), ['Models: openai/a (same in both runs)']);
    assert.deepEqual(models(buildCompareDoc(run('1', []), run('2', [A]), () => false)), ['Models: none → openai/a']);
    assert.deepEqual(models(buildCompareDoc(old('1'), run('2', [A]), () => false)), []);
    assert.deepEqual(models(buildCompareDoc(run('1', []), run('2', []), () => false)), []);
  });

  test('comparison: called, then replayed, is the same model: no warning', () => {
    const { costUsd: _c, ...called } = A;
    const tone = (head: ModelUsage): unknown => buildCompareDoc(run('1', [A]), run('2', [head]), () => false).doc.blocks.flatMap((b) => (b.type === 'para' ? b.spans : [])).find((s) => s.text.startsWith('Models:'))!.tone;
    assert.equal(tone({ ...called, calls: 0, replayedSteps: 1 }), undefined);
    assert.equal(tone(REPLAYED), 'warn');
  });

  test('insights: every model a test used over its runs', () => {
    const cost = tables(buildInsightsDoc('p', [run('1', [REPLAYED]), run('2', [A]), run('3', [A])], () => false)).find((t) => t.caption.startsWith('Model cost per test'))!;
    assert.equal(cost.columns.at(-1), 'Models');
    assert.deepEqual(rows(cost).map((r) => r.at(-1)), ['openai/a, openai/b']);
  });
});
