// Edge cases of the chart, insights and report-section code added in VSF-051..055: empty input, single
// items, boundaries, ties, caps and data that should not occur. Each expectation is worked out from the
// rule the code documents, not copied from its output.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { durationHistogram, groupStats, mostFailing, percentile, runTrend, slowestTests } from '../../../src/history/insights.ts';
import { BROKEN, DECIDED, outcomeOf, passRate, summarize, type LedgerResult, type LedgerRun } from '../../../src/history/ledger.ts';
import { folderOf } from '../../../src/model/paths.ts';
import type { NormalizedResult, RunInfo, Verdict } from '../../../src/model/results.ts';
import { computeStats } from '../../../src/stats/testStats.ts';
import { breakdownChart, histogramChart, niceScale, outcomeShare, rankChart } from '../../../src/views/charts.ts';
import { DocBuilder, type Block, type BuiltDoc } from '../../../src/views/doc.ts';
import { buildCompareDoc, buildInsightsDoc, buildReportDoc } from '../../../src/views/historyDocs.ts';
import { failureCauses, groupOutcomes, runDetailsTable, skippedTable, wallTimeMs } from '../../../src/views/reportSections.ts';
import { buildStatsDoc } from '../../../src/views/statsDoc.ts';
import { laneLayout, slowestStepsChart, stepTypeChart, summarizeTiming, timelineBlocks } from '../../../src/views/timingSections.ts';

const ALL: Verdict[] = ['passed', 'flaky', 'failed', 'timed-out', 'errored', 'skipped', 'interrupted', 'unknown'];
const res = (verdict: Verdict, extra: Partial<LedgerResult> = {}): LedgerResult => ({ label: extra.label ?? 'T', verdict, attempts: 1, folder: 'r1', ...extra });
let n = 0;
const run = (results: Record<string, LedgerResult>, extra: Partial<LedgerRun> = {}): LedgerRun => {
  n++;
  const id = `r${String(n).padStart(3, '0')}`;
  return { id, projectId: 'P', projectLabel: 'shop', at: `2026-01-01T00:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}Z`, profileId: 'run', profileLabel: 'Run', cancelled: false, folders: [id], results, ...extra };
};
type Chart = Extract<Block, { type: 'chart' }>;
type Table = Extract<Block, { type: 'table' }>;
type Stats = Extract<Block, { type: 'stats' }>;
const charts = (d: BuiltDoc): Chart[] => d.doc.blocks.filter((b): b is Chart => b.type === 'chart');
const cells = (t: Table): string[][] => t.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')));
const detail = (extra: Partial<NormalizedResult> = {}): NormalizedResult => ({ frameworkId: 'x', verdict: 'passed', attempts: [], artifacts: [], ...extra });
const iv = (startMs: number, endMs: number) => ({ startMs, endMs });
const info = (extra: Partial<RunInfo> = {}): RunInfo => ({ targets: [], browsers: [], ...extra });

describe('ledger rules for every verdict', () => {
  test('outcomeOf, DECIDED and BROKEN classify all eight verdicts', () => {
    assert.deepEqual(ALL.map(outcomeOf), ['passed', 'flaky', 'failed', 'failed', 'errored', 'skipped', 'skipped', 'errored']);
    assert.deepEqual(ALL.map(DECIDED), [true, true, true, true, true, false, false, false]);
    assert.deepEqual(ALL.map(BROKEN), [false, false, true, true, true, false, false, false]);
  });

  test('summarize: the five counts add up to the total, for one result of each verdict', () => {
    const s = summarize(run(Object.fromEntries(ALL.map((v, i) => [`t${i}`, res(v, { durationMs: 10 })]))));
    assert.deepEqual(s, { total: 8, passed: 1, flaky: 1, failed: 2, skipped: 2, errored: 2, durationMs: 80 });
    assert.equal(s.passed + s.flaky + s.failed + s.skipped + s.errored, s.total);
  });

  test('passRate: undefined without a decided result, never NaN', () => {
    assert.equal(passRate(ALL), 2 / 5);
    assert.equal(passRate([]), undefined);
    assert.equal(passRate(['skipped', 'interrupted', 'unknown']), undefined);
    assert.equal(passRate(['failed']), 0);
    assert.equal(passRate(['flaky']), 1);
  });

  test('runTrend: an empty run has no pass rate; cost is none, 0, unknown or a number', () => {
    const t = runTrend([
      run({}),
      run({ a: res('skipped') }, { usage: { modelCalls: 0, tokens: 0, upperBound: false } }),
      run({ a: res('passed') }, { usage: { modelCalls: 2, tokens: 9, upperBound: true } }),
      run({ a: res('failed') }, { usage: { modelCalls: 2, tokens: 9, costUsd: 0, upperBound: false } }),
    ]);
    assert.deepEqual(
      t.map((p) => [p.passRate, p.cost, p.summary.total]),
      [
        [undefined, 'none', 0],
        [undefined, 0, 1],
        [1, 'unknown', 1],
        [0, 0, 1],
      ],
    );
  });
});

describe('insights edge cases', () => {
  test('no runs: every ranking is empty, the histogram has seven empty buckets', () => {
    assert.deepEqual(mostFailing([]), []);
    assert.deepEqual(groupStats([], 'file'), []);
    assert.deepEqual(groupStats([], 'folder'), []);
    assert.deepEqual(slowestTests([]), []);
    assert.deepEqual(
      durationHistogram([]).map((b) => b.tests),
      [0, 0, 0, 0, 0, 0, 0],
    );
  });

  test('durationHistogram: each bound belongs to the bucket above it; zero and negative durations are under 1 s', () => {
    const ms = [-5, 0, 999, 1000, 1999, 2000, 4999, 5000, 9999, 10_000, 29_999, 30_000, 59_999, 60_000, 3_600_000];
    const h = durationHistogram([run(Object.fromEntries(ms.map((d, i) => [`t${i}`, res('passed', { durationMs: d })])))]);
    assert.deepEqual(
      h.map((b) => [b.label, b.tests]),
      [
        ['< 1 s', 3],
        ['1–2 s', 2],
        ['2–5 s', 2],
        ['5–10 s', 2],
        ['10–30 s', 2],
        ['30–60 s', 2],
        ['≥ 1 min', 2],
      ],
    );
    assert.equal(
      h.reduce((sum, b) => sum + b.tests, 0),
      ms.length,
    );
  });

  test('durationHistogram: a skipped result has no duration to count, even when one is stored', () => {
    assert.equal(
      durationHistogram([run({ a: res('skipped', { durationMs: 500 }), b: res('passed') })]).reduce((sum, b) => sum + b.tests, 0),
      0,
    );
  });

  test('mostFailing: the newest label wins, the history keeps the last 10, limit 0 gives nothing', () => {
    const renamed = [run({ a: res('failed', { label: 'Old name' }) }), run({ a: res('failed', { label: 'New name' }) })];
    assert.deepEqual(
      mostFailing(renamed).map((t) => [t.label, t.failed]),
      [['New name', 2]],
    );
    const long = Array.from({ length: 12 }, (_, i) => run({ a: res(i % 2 ? 'failed' : 'passed') }));
    const [t] = mostFailing(long);
    assert.deepEqual([t!.failed, t!.decided, t!.history.length, t!.history[0], t!.history.at(-1)], [6, 12, 10, 'passed', 'failed']);
    assert.equal(t!.lastFailedAt, long.at(-1)!.at);
    assert.deepEqual(mostFailing(long, 0), []);
  });

  test('mostFailing: equal failures and equal rates fall back to the label', () => {
    const tie = [run({ b: res('failed', { label: 'Beta' }), a: res('failed', { label: 'Alpha' }) })];
    assert.deepEqual(
      mostFailing(tie).map((t) => t.label),
      ['Alpha', 'Beta'],
    );
  });

  test('groupStats: a file whose results were all skipped is listed with no decided result and no time', () => {
    const runs = [run({ a: res('skipped', { file: 'tests/skip.e2e.ts', durationMs: 900 }), b: res('interrupted', { file: 'tests/skip.e2e.ts' }) })];
    assert.deepEqual(groupStats(runs, 'file'), [{ key: 'tests/skip.e2e.ts', tests: 2, decided: 0, failed: 0, flaky: 0, latestMs: 0 }]);
  });

  test('groupStats: with equal failures and flaky results the slower group comes first, then the name', () => {
    const runs = [
      run({
        a: res('passed', { file: 'b.e2e.ts', durationMs: 100 }),
        b: res('passed', { file: 'a.e2e.ts', durationMs: 100 }),
        c: res('passed', { file: 'slow.e2e.ts', durationMs: 900 }),
      }),
    ];
    assert.deepEqual(
      groupStats(runs, 'file').map((g) => g.key),
      ['slow.e2e.ts', 'a.e2e.ts', 'b.e2e.ts'],
    );
  });

  test('percentile: nearest rank at the ends and for a single value; folderOf for root and nested files', () => {
    assert.equal(percentile([5], 95), 5);
    assert.deepEqual(
      [0, 50, 95, 100].map((p) => percentile([4, 1, 3, 2], p)),
      [1, 2, 4, 4],
    );
    assert.deepEqual(['a.e2e.ts', 'tests/a.e2e.ts', 'tests/x/y/a.e2e.ts'].map(folderOf), ['.', 'tests', 'tests/x/y']);
  });

  test('insights of runs without any result: three trend charts on a 0–1 axis, no ranking, no table of slowest tests left empty', () => {
    const d = buildInsightsDoc('shop', [run({}), run({})], () => true);
    const all = charts(d);
    assert.deepEqual(
      all.map((c) => [c.kind, c.max]),
      [
        ['bars', 1],
        ['line', 100],
        ['bars', 1],
      ],
    );
    assert.deepEqual(
      all[1]!.points.map((p) => [p.values[0], p.texts[0]]),
      [
        [undefined, '—'],
        [undefined, '—'],
      ],
    );
    assert.ok(all.every((c) => c.max > 0 && c.points.length === 2), 'nothing the client would refuse to draw');
  });

  test('insights: tests with model calls but no known cost get a cost table and no "most expensive" ranking', () => {
    const d = buildInsightsDoc('shop', [run({ a: res('passed', { modelCalls: 1, tokens: 5 }) }), run({ a: res('passed', { modelCalls: 2, tokens: 7 }) })], () => true);
    assert.ok(!charts(d).some((c) => c.caption.startsWith('Most expensive')));
    const cost = d.doc.blocks.find((b): b is Table => b.type === 'table' && b.caption.startsWith('Model cost per test'))!;
    assert.deepEqual(cells(cost)[0]!.slice(2), ['2', 'unknown', 'unknown', '2', '3', '12']);
  });
});

describe('chart builders at the edges', () => {
  test('niceScale: exact multiples keep their top; counts never get a fractional step', () => {
    assert.deepEqual(niceScale(4), { max: 4, ticks: [0, 1, 2, 3, 4] });
    assert.deepEqual(niceScale(5), { max: 6, ticks: [0, 2, 4, 6] });
    assert.deepEqual(niceScale(2.5, true), { max: 3, ticks: [0, 1, 2, 3] });
    assert.deepEqual(niceScale(0.5, true), { max: 1, ticks: [0, 1] });
    for (const m of [1, 2, 3, 7, 10, 11, 99, 100, 101, 12_345, 0.07]) {
      const s = niceScale(m);
      const steps = s.ticks.slice(1).map((t, i) => Number((t - s.ticks[i]!).toPrecision(6)));
      assert.equal(new Set(steps).size, 1, `even steps for ${m}: ${JSON.stringify(s.ticks)}`);
      assert.equal(s.ticks[0], 0);
      assert.ok(s.max >= m && s.max < m * 2.5 + 1e-9, `top of ${m} is ${s.max}`);
    }
  });

  test('rankChart: a negative value draws nothing and names no series; grouped keeps every series', () => {
    const series = [
      { label: 'a', tone: 'accent' as const },
      { label: 'b', tone: 'muted' as const },
    ];
    const rows = [{ label: 'x', values: [-5, 3], texts: ['-5', '3'] }];
    const stacked = rankChart({ caption: 'c', pointHeader: 'h', series, rows })!;
    assert.deepEqual([stacked.max, stacked.series.map((s) => s.label), stacked.points[0]!.values, stacked.points[0]!.texts, stacked.points[0]!.value], [3, ['b'], [3], ['3'], '-5 · 3']);
    const grouped = rankChart({ caption: 'c', pointHeader: 'h', series, rows, grouped: true })!;
    assert.deepEqual([grouped.max, grouped.series.length, grouped.points[0]!.values], [3, 2, [-5, 3]]);
    assert.equal(rankChart({ caption: 'c', pointHeader: 'h', series, rows: [{ label: 'x', values: [-1, -2], texts: ['', ''] }] }), undefined);
  });

  test('outcomeShare: one outcome is one full segment; thirds round to 33% each', () => {
    assert.deepEqual(
      outcomeShare({ total: 2, passed: 2, failed: 0, flaky: 0, skipped: 0, errored: 0, durationMs: 0 })!.series.map((s) => s.label),
      ['✓ 2 passed · 100%'],
    );
    assert.deepEqual(
      outcomeShare({ total: 3, passed: 1, failed: 1, flaky: 0, skipped: 1, errored: 0, durationMs: 0 })!.points[0]!.texts,
      ['1 of 3 (33%)', '1 of 3 (33%)', '1 of 3 (33%)'],
    );
  });

  test('breakdownChart: nothing for an empty or all-zero record; ties in name order; exactly 15 rows has no note', () => {
    assert.equal(breakdownChart('c', 'h', {}, 'Tests'), undefined);
    assert.equal(breakdownChart('c', 'h', { a: 0 }, 'Tests'), undefined);
    assert.deepEqual(
      breakdownChart('c', 'h', { b: 2, a: 2, c: 5 }, 'Tests')!.points.map((p) => p.label),
      ['c', 'a', 'b'],
    );
    const fifteen = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`k${i}`, 1]));
    assert.equal(breakdownChart('c', 'h', fifteen, 'Tests')!.note, undefined);
    assert.equal(breakdownChart('c', 'h', { ...fifteen, extra: 1 }, 'Tests')!.note, '… and 1 more rows (all in the Markdown file)');
  });

  test('histogramChart: nothing when every bucket is empty; a count axis otherwise', () => {
    assert.equal(histogramChart([{ label: 'a', tests: 0 }]), undefined);
    assert.equal(histogramChart([]), undefined);
    const h = histogramChart([
      { label: 'a', tests: 1 },
      { label: 'b', tests: 0 },
    ])!;
    assert.deepEqual([h.max, h.ticks.map((t) => t.label), h.labelAll], [1, ['0', '1'], true]);
  });

  test('comparison of two runs without results: no chart, and it says there is no difference', () => {
    const d = buildCompareDoc(run({}), run({}), () => true);
    assert.equal(charts(d).length, 0);
    assert.ok(d.doc.blocks.some((b) => b.type === 'para' && b.spans[0]!.text.startsWith('No differences')));
  });

  test('comparison: a test present in only one run is added or removed and never in the duration chart', () => {
    const d = buildCompareDoc(run({ gone: res('passed', { durationMs: 9000 }) }), run({ fresh: res('failed', { durationMs: 1 }) }), () => true);
    const all = charts(d);
    assert.deepEqual(
      all.map((c) => c.caption),
      ['What changed between the runs'],
    );
    assert.deepEqual(
      all[0]!.series.map((s) => s.label),
      ['+ 1 added · 50%', '− 1 removed · 50%'],
    );
  });

  test('statistics view: no project gives an empty document; a project without tests gives tiles of zeros and no ranking', () => {
    assert.equal(buildStatsDoc({ stats: [], generatedAt: 'x', files: [] }).doc.blocks.length, 0);
    const d = buildStatsDoc({ stats: [computeStats('empty', [])], generatedAt: 'x', files: [undefined] });
    assert.equal(charts(d).length, 0);
    assert.equal(d.actions.size, 0, 'no file, no link');
    const tiles = d.doc.blocks.find((b): b is Stats => b.type === 'stats')!;
    assert.ok(tiles.items.every((i) => i.value === '0'));
  });
});

describe('run report sections at the edges', () => {
  const entries = (results: Record<string, LedgerResult>) => Object.entries(results);
  const name = (_id: string, label: string) => ({ text: label });

  test('run details: nothing to show gives no table; CI is named; values repeated across invocations appear once', () => {
    assert.equal(runDetailsTable([]), undefined);
    assert.equal(runDetailsTable([info()]), undefined);
    assert.equal(runDetailsTable([info({ ci: false, dirty: false })]), undefined, 'false flags alone say nothing');
    const t = runDetailsTable([info({ os: 'linux', ci: true, browsers: ['chromium 1'] }), info({ os: 'linux', ci: true, browsers: ['chromium 1', 'firefox 2'] })]) as Table;
    assert.deepEqual(cells(t), [
      ['System', 'linux · CI'],
      ['Browser', 'chromium 1, firefox 2'],
    ]);
  });

  test('wall time: only when every invocation reported a duration; zero is a duration', () => {
    assert.equal(wallTimeMs([], 0), undefined);
    assert.equal(wallTimeMs([], 1), undefined);
    assert.equal(wallTimeMs([info({ durationMs: 0 })], 1), 0);
    assert.equal(wallTimeMs([info({ durationMs: 5 })], 2), undefined);
    assert.equal(wallTimeMs([info({ durationMs: 5 }), info()], 2), undefined);
    assert.equal(wallTimeMs([info({ durationMs: 5 }), info({ durationMs: 7 })], 2), 12);
  });

  test('failure causes: no failing result gives no chart; equal counts in name order; a code without a phase stands alone', () => {
    assert.equal(failureCauses(entries({ a: res('passed'), b: res('flaky'), c: res('skipped') }), new Map([['a', detail({ errorCode: 'STALE' })]])), undefined);
    const c = failureCauses(
      entries({ a: res('failed'), b: res('errored'), c: res('unknown') }),
      new Map([
        ['a', detail({ errorCode: 'ZED', errorPhase: 'body' })],
        ['b', detail({ errorCode: 'ALPHA' })],
      ]),
    )!;
    assert.deepEqual(
      c.points.map((p) => [p.label, p.values[0]]),
      [
        ['ALPHA', 1],
        ['no error code', 1],
        ['ZED · body', 1],
      ],
    );
  });

  test('outcomes by group: one key is no breakdown; untagged results alone are no tag breakdown; more than 15 keys are cut with a note', () => {
    const two = entries({ a: res('passed'), b: res('failed') });
    assert.equal(groupOutcomes(two, new Map([['a', detail({ target: 'wide' })], ['b', detail({ target: 'wide' })]]), 'target'), undefined);
    assert.equal(groupOutcomes(two, new Map([['a', detail({ tags: [] })], ['b', detail()]]), 'tag'), undefined);
    assert.equal(groupOutcomes(two, new Map(), 'agent'), undefined, 'nothing in the report, nothing to group');
    const one = groupOutcomes(two, new Map([['a', detail({ tags: ['smoke'] })], ['b', detail()]]), 'tag')!;
    assert.deepEqual(
      one.points.map((p) => p.label),
      ['(none)', 'smoke'],
      'one tag next to untagged results is a breakdown',
    );
    const many: Record<string, LedgerResult> = {};
    const d = new Map<string, NormalizedResult>();
    for (let i = 0; i < 17; i++) {
      many[`t${i}`] = res('passed');
      d.set(`t${i}`, detail({ target: `t${String(i).padStart(2, '0')}` }));
    }
    const cut = groupOutcomes(entries(many), d, 'target')!;
    assert.deepEqual([cut.points.length, cut.points[0]!.label, cut.points.at(-1)!.label, cut.note], [15, 't00', 't14', '… and 2 more targets']);
  });

  test('outcomes by group: the same tag twice on a result counts once', () => {
    const c = groupOutcomes(Object.entries({ a: res('passed'), b: res('passed') }), new Map([['a', detail({ tags: ['x', 'x'] })], ['b', detail({ tags: ['y'] })]]), 'tag')!;
    assert.deepEqual(
      c.points.map((p) => [p.label, p.values.reduce((s: number, v) => s + (v ?? 0), 0)]),
      [
        ['x', 1],
        ['y', 1],
      ],
    );
  });

  test('skipped tests: nothing without an explained skip; a missing cause or reason is a dash', () => {
    assert.equal(skippedTable(entries({ a: res('skipped'), b: res('passed') }), new Map([['a', detail()], ['b', detail({ skipReason: 'stale' })]]), name), undefined);
    const t = skippedTable(entries({ a: res('skipped', { label: 'A' }), b: res('skipped', { label: 'B' }) }), new Map([['a', detail({ skipCause: 'explicit' })], ['b', detail({ skipReason: 'later' })]]), name) as Table;
    assert.deepEqual(cells(t), [
      ['A', 'explicit', '—'],
      ['B', '—', 'later'],
    ]);
  });

  test('a report that lists none of the run’s results adds no section but keeps the note', () => {
    const d = buildReportDoc({ run: run({ a: res('failed') }), details: new Map([['other', detail({ target: 'wide', timings: [{ startMs: 1, durationMs: 1, status: 'passed' }] })]]), traces: new Map(), runDirs: [], exists: () => true });
    assert.deepEqual(
      d.doc.blocks.filter((b) => b.type === 'heading' && b.level === 2).map((b) => (b as { text: string }).text),
      ['Failures and flaky tests (1)', 'Breakdown', 'All results'],
      'the failure is still counted as a cause without a code',
    );
    assert.ok(d.doc.blocks.some((b) => b.type === 'para' && b.spans[0]!.text.startsWith('1 result(s) of this run are not in the report')));
    assert.ok(!charts(d).some((c) => c.kind === 'timeline'));
  });
});

describe('timing at the edges', () => {
  test('laneLayout: identical intervals each get a row; an interval inside another gets the next row', () => {
    assert.deepEqual(laneLayout([iv(0, 5), iv(0, 5), iv(0, 5)]), [0, 1, 2]);
    assert.deepEqual(laneLayout([iv(0, 100), iv(10, 20), iv(30, 40), iv(15, 35)]), [0, 1, 1, 2]);
    assert.deepEqual(laneLayout([iv(7, 7)]), [0]);
  });

  test('summarizeTiming: intervals inside another add no busy time; one interval is its own span', () => {
    assert.deepEqual(summarizeTiming([iv(0, 100), iv(10, 20), iv(30, 40)]), { spanMs: 100, busyMs: 100, peak: 2, totalMs: 120 });
    assert.deepEqual(summarizeTiming([iv(50, 80)]), { spanMs: 30, busyMs: 30, peak: 1, totalMs: 30 });
    assert.deepEqual(summarizeTiming([iv(0, 10), iv(20, 30), iv(40, 50)]), { spanMs: 50, busyMs: 30, peak: 1, totalMs: 30 });
  });

  test('timeline: no attempt time gives no block; a single instant attempt still gives a bar and sane tiles', () => {
    const b = new DocBuilder();
    const e = Object.entries({ a: res('passed', { label: 'A' }) });
    assert.deepEqual(timelineBlocks(b, e, new Map([['a', detail()]]), [], () => true), []);
    assert.deepEqual(timelineBlocks(b, e, new Map(), [], () => true), []);
    const [chart, tiles] = timelineBlocks(b, e, new Map([['a', detail({ timings: [{ startMs: 1000, durationMs: 0, status: 'passed' }] })]]), [], () => true) as [Chart, Stats];
    assert.deepEqual([chart.points.length, chart.points[0]!.values, chart.points[0]!.lane, chart.max > 0], [1, [0, 0], 0, true]);
    assert.deepEqual(
      tiles.items.map((i) => [i.label, i.value]),
      [
        ['Attempts', '1'],
        ['Running at once (peak)', '1'],
        ['Idle between tests', '0 ms'],
      ],
      'no average without busy time, no startup without a run start',
    );
  });

  test('timeline: attempts in the report that are out of start order are laid out by start, and an unknown status is "other"', () => {
    const b = new DocBuilder();
    const e = Object.entries({ a: res('passed', { label: 'A' }), z: res('errored', { label: 'Z' }) });
    const d = new Map([
      ['a', detail({ timings: [{ startMs: 5000, durationMs: 1000, status: 'passed' }] })],
      ['z', detail({ timings: [{ startMs: 1000, durationMs: 1000, status: 'crashed' }] })],
    ]);
    const [chart] = timelineBlocks(b, e, d, [], () => false) as [Chart];
    assert.deepEqual(
      chart.points.map((p) => [p.label, p.values[0], p.lane, p.series, p.action]),
      [
        ['Z', 0, 0, 2, undefined],
        ['A', 4000, 0, 0, undefined],
      ],
    );
  });

  test('step time: no step gives no chart; one API under two kinds is two rows; tests without attempt time are left out', () => {
    const e = Object.entries({ a: res('passed', { label: 'A' }), b: res('passed', { label: 'B' }) });
    assert.equal(stepTypeChart(e, new Map([['a', detail({ timings: [{ startMs: 0, durationMs: 50, status: 'passed' }] })]])), undefined);
    assert.equal(slowestStepsChart(new DocBuilder(), e, new Map([['a', detail({ stepTimes: [{ kind: 'app', api: 'app.open', count: 1, ms: 5 }] })]]), () => true), undefined);
    const d = new Map([
      [
        'a',
        detail({
          timings: [{ startMs: 0, durationMs: 100, status: 'passed' }],
          stepTimes: [
            { kind: 'agent', api: 'do', count: 1, ms: 30 },
            { kind: 'app', api: 'do', count: 2, ms: 10 },
          ],
        }),
      ],
    ]);
    const c = stepTypeChart(e, d)!;
    assert.deepEqual(
      c.series.map((s) => s.label.split(' ')[0]),
      ['app', 'agent', 'outside'],
    );
    assert.deepEqual(
      c.points.map((p) => [p.label, p.values, p.value]),
      [
        ['outside steps', [0, 0, 60], '60 ms'],
        ['do', [0, 30, 0], '30 ms · 1 step'],
        ['do', [10, 0, 0], '10 ms · 2 steps'],
      ],
    );
  });

  test('slowest tests: step time above the attempt time leaves nothing outside and still fills the bar', () => {
    const e = Object.entries({ a: res('passed', { label: 'A' }) });
    const d = new Map([['a', detail({ timings: [{ startMs: 0, durationMs: 100, status: 'passed' }], stepTimes: [{ kind: 'app', api: 'app.open', count: 1, ms: 150 }] })]]);
    const c = slowestStepsChart(new DocBuilder(), e, d, () => true)!;
    assert.deepEqual([c.series.map((s) => s.label), c.points[0]!.values, c.points[0]!.value, c.max], [['app steps'], [100], '100 ms · app.open 150 ms', 100]);
    assert.deepEqual(stepTypeChart(e, d)!.points.map((p) => p.label), ['app.open'], 'no "outside steps" row below zero');
  });

  test('slowest tests: more than 12 are cut with a note; equal times in name order', () => {
    const results: Record<string, LedgerResult> = {};
    const d = new Map<string, NormalizedResult>();
    for (let i = 0; i < 14; i++) {
      results[`t${i}`] = res('passed', { label: `T${String(13 - i).padStart(2, '0')}` });
      d.set(`t${i}`, detail({ timings: [{ startMs: 0, durationMs: 500, status: 'passed' }] }));
    }
    const c = slowestStepsChart(new DocBuilder(), Object.entries(results), d, () => false)!;
    assert.deepEqual([c.points.length, c.points[0]!.label, c.points.at(-1)!.label, c.note, c.points[0]!.action], [12, 'T00', 'T11', '… and 2 more tests', undefined]);
  });
});
