import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compareRuns, costSeries, durationRegressions, estimateCost, flakyTests, median, overBudget, slowestTests, sparkline } from '../../../src/history/insights.ts';
import type { LedgerResult, LedgerRun } from '../../../src/history/ledger.ts';
import type { Verdict } from '../../../src/model/results.ts';

const res = (verdict: Verdict, extra: Partial<LedgerResult> = {}): LedgerResult => ({ label: extra.label ?? 'T', verdict, attempts: 1, folder: 'f', ...extra });
let n = 0;
const run = (results: Record<string, LedgerResult>, extra: Partial<LedgerRun> = {}): LedgerRun => {
  n++;
  const id = `r${String(n).padStart(3, '0')}`;
  return { id, projectId: 'P', projectLabel: 'P', at: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`, profileId: 'run', profileLabel: 'Run', cancelled: false, folders: [id], results, ...extra };
};

describe('flaky tests', () => {
  test('a reported flaky result marks the test', () => {
    const f = flakyTests([run({ a: res('passed') }), run({ a: res('flaky', { label: 'A' }) })]);
    assert.equal(f.length, 1);
    assert.deepEqual({ id: f[0]!.variantId, flaky: f[0]!.flaky, flips: f[0]!.flips, label: f[0]!.label }, { id: 'a', flaky: 1, flips: 0, label: 'A' });
  });

  test('two pass↔fail flips mark it; one flip (a fix or a break) does not', () => {
    assert.deepEqual(flakyTests([run({ a: res('passed') }), run({ a: res('failed') })]), []);
    const f = flakyTests([run({ a: res('passed') }), run({ a: res('failed') }), run({ a: res('passed') })]);
    assert.equal(f[0]!.flips, 2);
    assert.deepEqual(f[0]!.history, ['passed', 'failed', 'passed']);
  });

  test('skipped, errored and interrupted results neither count nor break a sequence', () => {
    const f = flakyTests([run({ a: res('passed') }), run({ a: res('interrupted') }), run({ a: res('skipped') }), run({ a: res('timed-out') }), run({ a: res('errored') }), run({ a: res('passed') })]);
    assert.equal(f[0]!.flips, 2);
    assert.equal(f[0]!.runs, 3);
  });

  test('only the last `window` results count', () => {
    const runs = [run({ a: res('flaky') }), ...Array.from({ length: 10 }, () => run({ a: res('passed') }))];
    assert.deepEqual(flakyTests(runs), []);
  });
});

describe('durations', () => {
  test('median', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
  });

  test('slowest by latest duration; skipped results ignored', () => {
    const runs = [run({ a: res('passed', { durationMs: 100 }), b: res('passed', { durationMs: 900 }) }), run({ a: res('passed', { durationMs: 2000 }), b: res('skipped', { durationMs: 0 }) })];
    assert.deepEqual(
      slowestTests(runs).map((s) => [s.variantId, s.latestMs]),
      [
        ['a', 2000],
        ['b', 900],
      ],
    );
    assert.equal(slowestTests(runs, 1).length, 1);
  });

  test('a regression needs 3 earlier samples, 1.5× the median and 1 s more', () => {
    const base = [1000, 1100, 1050].map((d) => run({ a: res('passed', { durationMs: d }), b: res('passed', { durationMs: 100 }) }));
    const runs = [...base, run({ a: res('passed', { durationMs: 2600 }), b: res('passed', { durationMs: 400 }) })];
    const r = durationRegressions(runs);
    assert.deepEqual(r.map((s) => [s.variantId, s.medianMs, s.latestMs]), [['a', 1050, 2600]]);
    assert.deepEqual(durationRegressions(runs.slice(1)), [], 'two earlier samples are not enough');
  });

  test('a median of 0 ms (instant errors) is no regression: the ratio would be Infinity (null in JSON)', () => {
    const runs = [0, 0, 0, 2000].map((d) => run({ a: res('errored', { durationMs: d }) }));
    assert.deepEqual(durationRegressions(runs), []);
  });
});

describe('compareRuns', () => {
  test('classifies verdict, presence, duration and cost changes', () => {
    const base = run({
      broke: res('passed'),
      fixed: res('failed'),
      still: res('timed-out'),
      gone: res('passed'),
      slow: res('passed', { durationMs: 1000 }),
      fast: res('passed', { durationMs: 5000 }),
      cost: res('passed', { costUsd: 0.01 }),
      same: res('passed', { durationMs: 1000, costUsd: 0.01 }),
      flake: res('errored'),
    });
    const head = run({
      broke: res('failed'),
      fixed: res('flaky'),
      still: res('failed'),
      added: res('passed'),
      slow: res('passed', { durationMs: 2500 }),
      fast: res('passed', { durationMs: 1000 }),
      cost: res('passed', { costUsd: 0.03 }),
      same: res('passed', { durationMs: 1200, costUsd: 0.01 }),
      flake: res('passed'),
    });
    const c = compareRuns(base, head);
    const ids = (l: { variantId: string }[]): string[] => l.map((t) => t.variantId);
    assert.deepEqual(ids(c.newFailures), ['broke']);
    assert.deepEqual(ids(c.fixed).sort(), ['fixed', 'flake']);
    assert.deepEqual(ids(c.stillFailing), ['still']);
    assert.deepEqual(ids(c.added), ['added']);
    assert.deepEqual(ids(c.removed), ['gone']);
    assert.deepEqual(ids(c.slower), ['slow']);
    assert.deepEqual(ids(c.faster), ['fast']);
    assert.deepEqual(ids(c.costChanged), ['cost']);
    assert.equal(c.unchanged, 1);
  });
});

describe('cost over time', () => {
  test('only tests with model usage; unknown cost kept as unknown, not 0', () => {
    const runs = [run({ a: res('passed', { modelCalls: 2, tokens: 100, costUsd: 0.02 }), b: res('passed', { modelCalls: 1, tokens: 50 }), c: res('passed') }), run({ a: res('passed', { modelCalls: 2, tokens: 120, costUsd: 0.04 }) })];
    const s = costSeries(runs);
    assert.deepEqual(s.map((x) => x.variantId), ['a', 'b']);
    assert.ok(Math.abs(s[0]!.knownUsd - 0.06) < 1e-9);
    assert.equal(s[1]!.unknownPoints, 1);
    assert.equal(s[1]!.points[0]!.costUsd, undefined);
  });

  test('sparkline scales to the maximum and marks unknown', () => {
    assert.equal(sparkline([0, 1, undefined, 2]), '▁▅?█');
    assert.equal(sparkline([0, 0]), '▁▁');
  });
});

describe('budget estimate', () => {
  const runs = [run({ a: res('passed', { modelCalls: 1, costUsd: 0.1 }), b: res('passed', { modelCalls: 3 }), c: res('passed') }), run({ a: res('passed', { modelCalls: 1, costUsd: 0.3 }) })];

  test('highest known cost per test; unknown and unseen counted apart', () => {
    const e = estimateCost(runs, ['a', 'b', 'c', 'new']);
    assert.ok(Math.abs(e.knownUsd - 0.3) < 1e-9);
    assert.deepEqual({ priced: e.priced, unknown: e.unknown, unseen: e.unseen }, { priced: 1, unknown: 1, unseen: 2 });
  });

  test('over budget only for a positive budget below the known estimate', () => {
    const e = estimateCost(runs, ['a']);
    assert.equal(overBudget(e, 0), false);
    assert.equal(overBudget(e, 0.5), false);
    assert.equal(overBudget(e, 0.25), true);
  });
});
