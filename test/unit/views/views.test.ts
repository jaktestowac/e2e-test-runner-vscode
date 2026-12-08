import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import type { LedgerResult, LedgerRun } from '../../../src/history/ledger.ts';
import { isStrictlyInside } from '../../../src/model/paths.ts';
import type { NormalizedResult, RunInfo } from '../../../src/model/results.ts';
import type { TestVariant } from '../../../src/model/types.ts';
import { computeStats } from '../../../src/stats/testStats.ts';
import { niceScale, outcomeShare, rankChart } from '../../../src/views/charts.ts';
import { buildStatsDoc } from '../../../src/views/statsDoc.ts';
import { laneLayout, summarizeTiming } from '../../../src/views/timingSections.ts';
import { parseDocMessage, type Block, type BuiltDoc, type Span } from '../../../src/views/doc.ts';
import { buildCompareDoc, buildInsightsDoc, buildReportDoc } from '../../../src/views/historyDocs.ts';
import { latestResults } from '../../../src/history/ledger.ts';
import { lastResultText } from '../../../src/views/lensText.ts';
import { buildTraceDoc, inlineSpans } from '../../../src/views/traceDoc.ts';

const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/traces/0.26.1/${name}`, import.meta.url), 'utf8');
const root = resolve('/proj');
const resultsDir = join(root, '.e2e', 'vscode-runs', '20261204T203249-47b778', 'results');
const testDir = join(resultsDir, 'outcomes-fails-on-assertion-4e42c1e233c511ba');
const owned = (dir: string, p: string): boolean => isStrictlyInside(dir, p);

const allSpans = (b: Block): Span[] => {
  switch (b.type) {
    case 'para':
    case 'actions':
      return b.spans;
    case 'list':
      return b.items.flatMap((i) => [...i.spans, ...(i.sub ?? []).flat()]);
    case 'table':
      return b.rows.flat(2);
    default:
      return [];
  }
};
const text = (b: Block): string => allSpans(b).map((s) => s.text).join('');
const actionOf = (d: BuiltDoc, label: string) => {
  const s = d.doc.blocks.flatMap(allSpans).find((x) => x.text === label && x.action);
  return s && d.actions.get(s.action!);
};

describe('trace view from a captured trace.md', () => {
  const tracePath = join(testDir, 'trace.md');
  const d = buildTraceDoc({ markdown: fixture('failed-assertion.trace.md'), tracePath, testDir, resultsDir, projectRoot: root, owned });
  const blocks = d.doc.blocks;

  test('title, actions first, error code and message', () => {
    assert.equal(d.doc.title, '✗ fails on assertion');
    assert.equal(blocks[0]!.type, 'actions');
    assert.deepEqual(actionOf(d, 'Open as Markdown'), { kind: 'markdown', path: tracePath });
    assert.ok(blocks.some((b) => b.type === 'para' && b.spans.some((s) => s.text === 'ASSERTION_FAILED' && s.strong)));
    assert.ok(blocks.some((b) => b.type === 'code' && b.text.startsWith('expect.toHaveText failed')));
  });

  test('"Look at" file:line opens the source line inside the project', () => {
    assert.deepEqual(actionOf(d, 'tests/outcomes.e2e.ts:10'), { kind: 'openLine', path: join(root, 'tests', 'outcomes.e2e.ts'), line: 10 });
  });

  test('steps become an ordered list with pass/fail tones and sub-items', () => {
    const steps = blocks.find((b): b is Extract<Block, { type: 'list' }> => b.type === 'list' && b.ordered)!;
    assert.equal(steps.items.length, 2);
    assert.equal(steps.items[0]!.spans[0]!.tone, 'pass');
    assert.equal(steps.items[1]!.spans[0]!.tone, 'fail');
    assert.match(text({ type: 'list', ordered: true, items: [steps.items[1]!] }), /expect gave up after 50 reads/);
  });

  test('screenshot and evidence links stay inside the results folder', () => {
    const img = blocks.find((b): b is Extract<Block, { type: 'image' }> => b.type === 'image')!;
    assert.equal(img.path, join(testDir, 'attempt-1', 'screenshots', '001-failure.png'));
    assert.deepEqual(actionOf(d, 'screen'), { kind: 'openFile', path: join(testDir, 'attempt-1', 'screen-at-failure.txt') });
  });

  test('HTML tags are shown as text, never kept', () => {
    assert.ok(!blocks.some((b) => text(b).includes('<sub>')));
    assert.ok(blocks.some((b) => text(b).includes('the whole run is in report.json')));
  });

  test('flaky trace parses the same way', () => {
    const f = buildTraceDoc({ markdown: fixture('flaky.trace.md'), tracePath, testDir, resultsDir, projectRoot: root, owned });
    assert.equal(f.doc.title, '✗ is flaky');
    assert.ok(f.doc.blocks.some((b) => text(b).includes('Passed after 1 failed attempt')));
  });

  test('links outside the results folder, URLs and absolute paths are not offered', () => {
    const md = ['# t', '![x](../../../../../secret.png)', '- [url](file:///etc/passwd) and [abs](/etc/passwd) and [up](../../x.txt)', 'see `../../../etc/x.ts:3`'].join('\n');
    const t = buildTraceDoc({ markdown: md, tracePath, testDir, resultsDir, projectRoot: root, owned });
    assert.ok(!t.doc.blocks.some((b) => b.type === 'image'));
    const kinds = [...t.actions.values()].map((a) => a.kind);
    assert.deepEqual(kinds.sort(), ['markdown', 'revealFolder'], 'only the two fixed actions');
  });

  test('inline spans: code, bold, links and plain text', () => {
    const s = inlineSpans('a `b` **c** [d](e) f', () => undefined, () => undefined);
    assert.deepEqual(
      s.map((x) => [x.text, !!x.code, !!x.strong]),
      [
        ['a ', false, false],
        ['b', true, false],
        [' ', false, false],
        ['c', false, true],
        [' ', false, false],
        ['d', false, false],
        [' f', false, false],
      ],
    );
  });
});

describe('document messages', () => {
  test('only ready and known-shaped action ids are accepted', () => {
    assert.deepEqual(parseDocMessage({ type: 'ready' }), { type: 'ready' });
    assert.deepEqual(parseDocMessage({ type: 'action', id: 'a12' }), { type: 'action', id: 'a12' });
    for (const bad of [null, 'a1', { type: 'action', id: 'x1' }, { type: 'action', id: 'a1', path: '/etc' }, { type: 'action' }, { type: 'run', id: 'a1' }, { type: 'ready', extra: 1 }]) {
      assert.equal(parseDocMessage(bad), undefined, JSON.stringify(bad));
    }
  });
});

const res = (verdict: LedgerResult['verdict'], extra: Partial<LedgerResult> = {}): LedgerResult => ({ label: extra.label ?? 'T', verdict, attempts: 1, folder: 'r1', ...extra });
const ledgerRun = (id: string, at: string, results: Record<string, LedgerResult>, extra: Partial<LedgerRun> = {}): LedgerRun => ({
  id,
  projectId: 'P',
  projectLabel: 'shop',
  at,
  profileId: 'run',
  profileLabel: 'Run',
  cancelled: false,
  folders: [id],
  results,
  ...extra,
});

describe('run report', () => {
  const run = ledgerRun(
    'r2',
    '2026-12-04T10:00:00Z',
    { a: res('failed', { label: 'A', file: 'tests/a.e2e.ts', durationMs: 1200 }), b: res('passed', { label: 'B', modelCalls: 2 }), c: res('flaky', { label: 'C', attempts: 2 }) },
    { usage: { modelCalls: 2, tokens: 100, upperBound: false } },
  );
  const detail = { frameworkId: 'x', verdict: 'failed', attempts: [{ status: 'failed' }], message: 'expected 1', errorCode: 'ASSERTION_FAILED', expected: '1', actual: '2', artifacts: [] } as NormalizedResult;

  test('summary, failures with message, trace only when found, reveal only for existing tests', () => {
    const d = buildReportDoc({
      run,
      previous: ledgerRun('r1', '2026-12-03T10:00:00Z', {}),
      details: new Map([['a', detail]]),
      traces: new Map([['a', { path: '/t/trace.md', resultsDir: '/t', projectRoot: '/' }]]),
      runDirs: [],
      exists: (id) => id !== 'c',
    });
    const stats = d.doc.blocks.find((b): b is Extract<Block, { type: 'stats' }> => b.type === 'stats')!;
    assert.deepEqual(
      stats.items.filter((i) => ['Tests', 'Failed', 'Flaky', 'Model cost'].includes(i.label)).map((i) => i.value),
      ['3', '1', '1', 'unknown'],
      'cost unknown when model calls had no cost, never $0',
    );
    assert.ok(d.doc.blocks.some((b) => b.type === 'code' && b.text === 'ASSERTION_FAILED: expected 1'));
    assert.ok(d.doc.blocks.some((b) => b.type === 'code' && b.text.includes('actual:   2')));
    const kinds = [...d.actions.values()].map((a) => a.kind);
    assert.equal(kinds.filter((k) => k === 'trace').length, 1);
    assert.equal(kinds.filter((k) => k === 'compare').length, 1);
    assert.ok(![...d.actions.values()].some((a) => (a.kind === 'reveal' || a.kind === 'source') && a.variantId === 'c'));
    const table = d.doc.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table')!;
    assert.equal(table.rows.length, 3);
  });

  test('the report offers each output.log that exists (VSF-024), and none without them', () => {
    const one = buildReportDoc({ run, traces: new Map(), runDirs: ['/p/.e2e/vscode-runs/r2'], outputLogs: ['/p/.e2e/vscode-runs/r2/output.log'], exists: () => false });
    assert.deepEqual(
      [...one.actions.values()].filter((a) => a.kind === 'openFile'),
      [{ kind: 'openFile', path: '/p/.e2e/vscode-runs/r2/output.log' }],
    );
    const none = buildReportDoc({ run, traces: new Map(), runDirs: ['/p/.e2e/vscode-runs/r2'], exists: () => false });
    assert.equal([...none.actions.values()].filter((a) => a.kind === 'openFile').length, 0);
  });

  test('without details a note explains why', () => {
    const d = buildReportDoc({ run, detailsNote: 'folders deleted', traces: new Map(), runDirs: [], exists: () => false });
    assert.ok(d.doc.blocks.some((b) => b.type === 'para' && text(b) === 'folders deleted'));
  });
});

describe('comparison and insights docs', () => {
  test('comparison lists new failures and links both reports', () => {
    const d = buildCompareDoc(ledgerRun('r1', '1', { a: res('passed', { label: 'A' }) }), ledgerRun('r2', '2', { a: res('failed', { label: 'A' }) }), () => true);
    assert.ok(d.doc.blocks.some((b) => b.type === 'heading' && b.text === 'New failures (1)'));
    assert.deepEqual(
      [...d.actions.values()].filter((a) => a.kind === 'report').map((a) => (a as { runId: string }).runId),
      ['r1', 'r2'],
    );
  });

  test('identical runs say so', () => {
    const d = buildCompareDoc(ledgerRun('r1', '1', { a: res('passed') }), ledgerRun('r2', '2', { a: res('passed') }), () => true);
    assert.ok(d.doc.blocks.some((b) => text(b).startsWith('No differences')));
  });

  test('insights: empty history explained; flaky and cost tables when data exists', () => {
    assert.ok(buildInsightsDoc('shop', [], () => true).doc.blocks.some((b) => text(b).startsWith('No runs recorded yet')));
    const runs = [ledgerRun('r1', '1', { a: res('passed', { modelCalls: 1, costUsd: 0.01 }) }), ledgerRun('r2', '2', { a: res('flaky', { modelCalls: 1 }) })];
    const d = buildInsightsDoc('shop', runs, () => true);
    const captions = d.doc.blocks.filter((b): b is Extract<Block, { type: 'table' }> => b.type === 'table').map((t) => t.caption);
    assert.ok(captions.some((c) => c.startsWith('Flaky tests')));
    assert.ok(captions.some((c) => c.startsWith('Model cost per test')));
  });
});

describe('charts (VSF-051)', () => {
  type Chart = Extract<Block, { type: 'chart' }>;
  const charts = (d: BuiltDoc): Chart[] => d.doc.blocks.filter((b): b is Chart => b.type === 'chart');
  const runs = [
    ledgerRun('r1', '2026-12-01T10:00:00Z', { a: res('passed', { durationMs: 1000 }), b: res('failed', { durationMs: 500 }), c: res('skipped') }, { usage: { modelCalls: 0, tokens: 0, upperBound: false } }),
    ledgerRun('r2', '2026-12-02T10:00:00Z', { a: res('flaky', { durationMs: 2000 }), b: res('errored'), c: res('unknown'), d: res('timed-out') }, { cancelled: true, usage: { modelCalls: 3, tokens: 10, upperBound: false } }),
    ledgerRun('r3', '2026-12-03T10:00:00Z', { c: res('skipped'), e: res('interrupted') }, { usage: { modelCalls: 1, tokens: 5, costUsd: 0.3, upperBound: false } }),
  ];

  test('niceScale: round top at or above the maximum, at most 5 steps, whole steps for counts', () => {
    assert.deepEqual(niceScale(7), { max: 8, ticks: [0, 2, 4, 6, 8] });
    assert.deepEqual(niceScale(100), { max: 100, ticks: [0, 50, 100] });
    assert.deepEqual(niceScale(0.3), { max: 0.3, ticks: [0, 0.1, 0.2, 0.3] });
    assert.deepEqual(niceScale(2, true), { max: 2, ticks: [0, 1, 2] });
    assert.deepEqual(niceScale(0, true), { max: 1, ticks: [0, 1] }, 'an empty axis still has a height');
    for (const m of [1, 3, 9, 11, 49, 51, 999, 0.004, 12.5]) {
      const s = niceScale(m);
      assert.ok(s.max >= m && s.ticks.length <= 6 && s.ticks.at(-1) === s.max, `max ${m} → ${JSON.stringify(s)}`);
    }
  });

  test('insights: no chart with one run, and a line says when trends appear', () => {
    const d = buildInsightsDoc('shop', runs.slice(0, 1), () => true);
    assert.equal(charts(d).filter((c) => c.pointHeader === 'Run').length, 0);
    assert.ok(d.doc.blocks.some((b) => text(b) === 'Trends appear once 2 runs of this project are stored.'));
  });

  test('insights trends: outcomes as summarize counts them, each bar opens its run report', () => {
    const d = buildInsightsDoc('shop', runs, () => true);
    const [outcomes] = charts(d);
    assert.equal(outcomes!.kind, 'bars');
    assert.deepEqual(
      outcomes!.series.map((s) => s.label),
      ['✓ passed', '~ flaky', '✗ failed', '! errored', '– skipped'],
    );
    // r2: timed-out counts as failed, unknown as errored; r3: interrupted counts as skipped.
    assert.deepEqual(
      outcomes!.points.map((p) => p.values),
      [
        [1, 0, 1, 0, 1],
        [0, 1, 1, 2, 0],
        [0, 0, 0, 0, 2],
      ],
    );
    assert.deepEqual(outcomes!.points[1]!.texts, ['0', '1', '1', '2', '0']);
    assert.deepEqual(
      outcomes!.points.map((p) => d.actions.get(p.action!)),
      [
        { kind: 'report', runId: 'r1' },
        { kind: 'report', runId: 'r2' },
        { kind: 'report', runId: 'r3' },
      ],
    );
    assert.deepEqual(
      outcomes!.points.map((p) => p.note),
      [undefined, 'cancelled', undefined],
    );
    assert.equal(outcomes!.max, 4);
    assert.ok(outcomes!.points.every((p) => p.label.endsWith(' · Run')));
  });

  test('insights trends: pass rate by the history rule, no point for a run with nothing decided', () => {
    const rate = charts(buildInsightsDoc('shop', runs, () => true)).find((c) => c.kind === 'line')!;
    // r1: 1 of 2 (skipped not decided). r2: flaky passes; errored and timed-out fail; unknown not decided → 1 of 3.
    assert.deepEqual(
      rate.points.map((p) => p.values[0]),
      [50, (1 / 3) * 100, undefined],
    );
    assert.deepEqual(
      rate.points.map((p) => p.texts[0]),
      ['50%', '33%', '—'],
    );
    assert.equal(rate.max, 100);
  });

  test('insights trends: test time per run; cost unknown is marked, never drawn as 0', () => {
    const all = charts(buildInsightsDoc('shop', runs, () => true));
    assert.deepEqual(
      all.filter((c) => c.pointHeader === 'Run').map((c) => c.caption.split(' (')[0]),
      ['Outcomes per run', 'Pass rate per run', 'Test time per run', 'Model cost per run', 'Tokens per run'],
    );
    const tokens = all[4]!;
    assert.deepEqual(
      tokens.points.map((p) => [p.values[0], p.texts[0]]),
      [
        [0, '0 in 0 call(s)'],
        [10, '10 in 3 call(s)'],
        [5, '5 in 1 call(s)'],
      ],
    );
    const time = all[2]!;
    assert.deepEqual(
      time.points.map((p) => p.values[0]),
      [1500, 2000, 0],
    );
    assert.deepEqual(time.ticks.at(-1), { at: 2000, label: '2 s' });
    const cost = all[3]!;
    assert.deepEqual(
      cost.points.map((p) => [p.values[0], p.texts[0], p.unknown]),
      [
        [0, 'no model calls', undefined],
        [undefined, 'unknown', true],
        [0.3, '$0.30', undefined],
      ],
    );
    assert.equal(cost.ticks[0]!.label, '$0');
  });

  test('insights trends: no cost chart when no run made a model call; a run without usage shows "—"', () => {
    const plain = [ledgerRun('r1', '1', { a: res('passed') }), ledgerRun('r2', '2', { a: res('passed') }, { usage: { modelCalls: 0, tokens: 0, upperBound: false } })];
    assert.deepEqual(
      charts(buildInsightsDoc('shop', plain, () => true)).map((c) => c.caption.split(' (')[0]),
      ['Outcomes per run', 'Pass rate per run', 'Test time per run'],
    );
    const withCost = [...plain, ledgerRun('r3', '3', { a: res('passed') }, { usage: { modelCalls: 1, tokens: 1, costUsd: 0.02, upperBound: false } })];
    const cost = charts(buildInsightsDoc('shop', withCost, () => true))[3]!;
    assert.deepEqual(
      cost.points.map((p) => [p.values[0], p.texts[0]]),
      [
        [undefined, '—'],
        [0, 'no model calls'],
        [0.02, '$0.02'],
      ],
    );
  });

  test('run report: one outcome bar with the outcomes that occurred; none for a run without results', () => {
    const share = outcomeShare({ total: 8, passed: 6, failed: 1, flaky: 0, skipped: 1, errored: 0, durationMs: 0 })!;
    assert.equal(share.kind, 'share');
    assert.deepEqual(
      share.series.map((s) => s.label),
      ['✓ 6 passed · 75%', '✗ 1 failed · 13%', '– 1 skipped · 13%'],
    );
    assert.deepEqual(share.points[0]!.values, [6, 1, 1]);
    assert.equal(share.max, 8);
    assert.equal(outcomeShare({ total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0, errored: 0, durationMs: 0 }), undefined);
    const report = (r: LedgerRun) => charts(buildReportDoc({ run: r, traces: new Map(), runDirs: [], exists: () => false }));
    assert.deepEqual(report(runs[0]!)[0]!.points[0]!.values, [1, 1, 1]);
    assert.equal(report(ledgerRun('r0', '1', {})).length, 0);
  });

  test('rankChart: scale is the largest row (stacked sum, grouped maximum); nothing without rows or values', () => {
    const series = [
      { label: 'a', tone: 'fail' as const },
      { label: 'b', tone: 'warn' as const },
    ];
    const rows = [
      { label: 'x', values: [3, 4], texts: ['3', '4'] },
      { label: 'y', values: [5, 0], texts: ['5', '0'], value: 'five' },
    ];
    const stacked = rankChart({ caption: 'c', pointHeader: 'h', series, rows })!;
    assert.deepEqual([stacked.kind, stacked.max, stacked.grouped], ['hbars', 7, undefined]);
    assert.deepEqual(
      stacked.points.map((p) => p.value),
      ['3 · 4', 'five'],
    );
    assert.deepEqual([rankChart({ caption: 'c', pointHeader: 'h', series, rows, grouped: true })!.max, rankChart({ caption: 'c', pointHeader: 'h', series, rows, grouped: true })!.grouped], [5, true]);
    assert.equal(rankChart({ caption: 'c', pointHeader: 'h', series, rows: [] }), undefined);
    assert.equal(rankChart({ caption: 'c', pointHeader: 'h', series, rows: [{ label: 'z', values: [0, 0], texts: ['0', '0'] }] }), undefined);
  });

  test('insights (VSF-053): most-failing ranking, duration histogram, files, expensive tests', () => {
    const f = { file: 'tests/shop/cart.e2e.ts' };
    const g = { file: 'tests/login.e2e.ts' };
    const hist = [
      ledgerRun('r1', '2026-12-01T10:00:00Z', { a: res('failed', { label: 'A', durationMs: 500, ...f }), b: res('passed', { label: 'B', durationMs: 3000, ...g }), c: res('passed', { label: 'C', modelCalls: 2, tokens: 50, costUsd: 0.5, ...g }) }),
      ledgerRun('r2', '2026-12-02T10:00:00Z', { a: res('errored', { label: 'A', durationMs: 700, ...f }), b: res('flaky', { label: 'B', durationMs: 12_000, ...g }), c: res('passed', { label: 'C', modelCalls: 1, tokens: 20, ...g }) }),
      ledgerRun('r3', '2026-12-03T10:00:00Z', { a: res('passed', { label: 'A', durationMs: 900, ...f }), b: res('timed-out', { label: 'B', durationMs: 61_000, ...g }) }),
    ];
    const d = buildInsightsDoc('shop', hist, (id) => id !== 'b');
    const by = (prefix: string): Chart => charts(d).find((c) => c.caption.startsWith(prefix))!;

    const failing = by('Most-failing tests');
    assert.deepEqual(
      failing.points.map((p) => [p.label, p.values[0], p.value, p.action ? d.actions.get(p.action) : undefined]),
      [
        ['A', 2, '2 of 3 · 67%', { kind: 'reveal', variantId: 'a' }],
        ['B', 1, '1 of 3 · 33%', undefined],
      ],
      'most failures first; a test that no longer exists has no link',
    );
    const failingTable = d.doc.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table' && b.caption.startsWith('Most-failing'))!;
    assert.deepEqual(
      failingTable.rows.map((r) => r.map((c) => c.map((s) => s.text).join(''))[1]),
      ['✗ ! ✓', '✓ ~ ⏱'],
    );

    const histogram = by('Tests by latest duration');
    assert.equal(histogram.labelAll, true);
    // Latest durations: A 900 ms, B 61 s; C has none.
    assert.deepEqual(
      histogram.points.map((p) => [p.short, p.values[0]]),
      [
        ['< 1 s', 1],
        ['1–2 s', 0],
        ['2–5 s', 0],
        ['5–10 s', 0],
        ['10–30 s', 0],
        ['30–60 s', 0],
        ['≥ 1 min', 1],
      ],
    );

    const files = by('Failing and flaky results by file');
    assert.deepEqual(
      files.points.map((p) => [p.label, p.values, p.value]),
      [
        ['tests/shop/cart.e2e.ts', [2, 0], '2 failing · 0 flaky of 3'],
        ['tests/login.e2e.ts', [1, 1], '1 failing · 1 flaky of 5'],
      ],
    );
    assert.deepEqual(
      by('Failing and flaky results by folder').points.map((p) => p.label),
      ['tests/shop', 'tests'],
    );

    const slowest = d.doc.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table' && b.caption.startsWith('Slowest tests'))!;
    assert.deepEqual(slowest.columns, ['Test', 'Latest', 'Median before', 'p50', 'p95', 'Samples']);
    assert.deepEqual(
      slowest.rows[0]!.map((c) => c.map((s) => s.text).join('')),
      ['B', '1 min 1 s', '7.5 s', '12.0 s', '1 min 1 s', '3'],
    );

    const expensive = by('Most expensive tests');
    assert.deepEqual(
      expensive.points.map((p) => [p.label, p.values[0], p.value]),
      [['C', 0.5, '$0.50 · 3 calls · 70 tokens']],
    );
    const cost = d.doc.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table' && b.caption.startsWith('Model cost per test'))!;
    assert.deepEqual(
      cost.rows[0]!.slice(-2).map((c) => c[0]!.text),
      ['3', '70'],
    );
  });

  test('insights (VSF-053): sections say so when there is nothing to rank', () => {
    const d = buildInsightsDoc('shop', [ledgerRun('r1', '1', { a: res('passed') }), ledgerRun('r2', '2', { a: res('skipped') })], () => true);
    assert.ok(d.doc.blocks.some((b) => text(b).startsWith('None: no test failed, timed out or errored')));
    assert.ok(d.doc.blocks.some((b) => text(b) === 'No stored result names its test file.'));
    assert.deepEqual(
      charts(d).map((c) => c.kind),
      ['bars', 'line', 'bars'],
      'only the three trend charts: no ranking, no histogram without durations',
    );
  });

  test('comparison (VSF-052): outcome changes as one bar that adds up, duration changes largest first', () => {
    const base = ledgerRun('r1', '1', {
      a: res('passed', { label: 'A', durationMs: 1000 }),
      b: res('failed', { label: 'B', durationMs: 9000 }),
      c: res('failed', { label: 'C' }),
      d: res('passed', { label: 'D', durationMs: 2000 }),
      gone: res('passed', { label: 'Gone' }),
    });
    const head = ledgerRun('r2', '2', {
      a: res('failed', { label: 'A', durationMs: 4000 }),
      b: res('passed', { label: 'B', durationMs: 2000 }),
      c: res('errored', { label: 'C' }),
      d: res('passed', { label: 'D', durationMs: 2100 }),
      fresh: res('passed', { label: 'Fresh' }),
    });
    const d = buildCompareDoc(base, head, () => true);
    const [share, durations] = charts(d);
    assert.equal(share!.kind, 'share');
    assert.deepEqual(
      share!.series.map((s) => s.label),
      ['✗ 1 new failure(s) · 17%', '! 1 still failing · 17%', '✓ 1 fixed · 17%', '= 1 no pass/fail change · 17%', '+ 1 added · 17%', '− 1 removed · 17%'],
    );
    assert.equal(
      share!.points[0]!.values.reduce((x: number, y) => x + (y ?? 0), 0),
      share!.max,
      'the parts add up to the tests of both runs',
    );
    assert.deepEqual([durations!.kind, durations!.grouped], ['hbars', true]);
    assert.deepEqual(
      durations!.points.map((p) => [p.label, p.values, p.value]),
      [
        ['B', [9000, 2000], '−7.0 s'],
        ['A', [1000, 4000], '+3.0 s'],
      ],
      'D changed by 100 ms only and is not listed',
    );
    const same = buildCompareDoc(base, base, () => true);
    assert.deepEqual(
      charts(same).map((c) => c.series.map((s) => s.label)),
      [['! 2 still failing · 40%', '= 3 no pass/fail change · 60%']],
      'a run against itself: B and C still fail, nothing new, no duration chart',
    );
  });

  test('statistics view (VSF-052): tiles, links to the written files, rankings largest first with a note for the rest', () => {
    const variant = (i: number, file: string, tags: string[], describe?: string): TestVariant =>
      ({ id: `v${i}`, kind: 'test', file, titlePath: describe ? [describe, `t${i}`] : [`t${i}`], tags, target: i % 2 ? 'wide' : 'narrow', agent: 'default', disposition: i === 0 ? 'skip' : 'run', sessions: [], source: { file, line: 0, column: 0 } }) as unknown as TestVariant;
    const variants = [variant(0, 'tests/a.e2e.ts', ['smoke'], 'cart'), variant(1, 'tests/a.e2e.ts', ['smoke', 'slow'], 'cart'), variant(2, 'tests/sub/b.e2e.ts', []), ...Array.from({ length: 17 }, (_, i) => variant(10 + i, `tests/many/f${String(i).padStart(2, '0')}.e2e.ts`, []))];
    const stats = computeStats('shop', variants);
    const d = buildStatsDoc({ stats: [stats], generatedAt: '2026-12-08T10:00:00Z', files: [{ markdown: '/p/.e2e/stats/s.md', json: '/p/.e2e/stats/s.json' }] });
    const tiles = d.doc.blocks.find((b): b is Extract<Block, { type: 'stats' }> => b.type === 'stats')!;
    assert.deepEqual(
      tiles.items.filter((i) => ['Tests', 'Variants', 'Skipped'].includes(i.label)).map((i) => i.value),
      ['20', '20', '1'],
    );
    assert.deepEqual(
      [...d.actions.values()],
      [
        { kind: 'markdown', path: '/p/.e2e/stats/s.md' },
        { kind: 'openFile', path: '/p/.e2e/stats/s.json' },
      ],
    );
    const by = (prefix: string): Chart => charts(d).find((c) => c.caption === prefix)!;
    assert.deepEqual(
      by('Tests by tag').points.map((p) => [p.label, p.values[0]]),
      [
        ['(none)', 18],
        ['smoke', 2],
        ['slow', 1],
      ],
    );
    assert.deepEqual(
      by('Variants by target').points.map((p) => [p.label, p.values[0]]),
      [
        ['narrow', 11],
        ['wide', 9],
      ],
    );
    const files = by('Tests by file');
    assert.equal(files.points.length, 15);
    assert.equal(files.points[0]!.label, 'tests/a.e2e.ts');
    assert.equal(files.note, '… and 4 more rows (all in the Markdown file)');
    assert.equal(by('Tests by folder').note, undefined);
    // Two projects with the same label (two workspace folders of one name): both keep their bar and their own files.
    const two = buildStatsDoc({
      stats: [computeStats('shop', variants.slice(0, 2)), stats],
      generatedAt: 'x',
      files: [
        { markdown: '/one/s.md', json: '/one/s.json' },
        { markdown: '/two/s.md', json: '/two/s.json' },
      ],
      failed: ['broken'],
    });
    assert.deepEqual(
      charts(two)[0]!.points.map((p) => [p.label, p.values[0]]),
      [
        ['shop', 20],
        ['shop', 2],
      ],
    );
    assert.deepEqual(
      two.doc.blocks.filter((b) => b.type === 'heading').map((b) => (b as { text: string }).text),
      ['shop', 'shop'],
    );
    assert.deepEqual(
      [...two.actions.values()].map((a) => (a as { path: string }).path),
      ['/one/s.md', '/one/s.json', '/two/s.md', '/two/s.json'],
    );
    assert.ok(two.doc.blocks.some((b) => text(b) === 'Not listed (see the e2e output): broken'));
  });

  test('run report (VSF-054): run details, causes, outcomes by target and tag, skipped tests from the report', () => {
    const detail = (extra: Partial<NormalizedResult>): NormalizedResult => ({ frameworkId: 'x', verdict: 'passed', attempts: [], artifacts: [], ...extra });
    const run = ledgerRun('r1', '2026-12-04T10:00:00Z', {
      a: res('failed', { label: 'A', durationMs: 1000 }),
      b: res('timed-out', { label: 'B', durationMs: 5000 }),
      c: res('errored', { label: 'C' }),
      d: res('passed', { label: 'D', durationMs: 2000 }),
      e: res('skipped', { label: 'E' }),
      f: res('flaky', { label: 'F', durationMs: 500 }),
      g: res('failed', { label: 'G (no report entry)' }),
      h: res('interrupted', { label: 'H' }),
    }, { folders: ['r1', 'r1b'] });
    const details = new Map<string, NormalizedResult>([
      ['a', detail({ errorCode: 'ASSERTION_FAILED', errorPhase: 'body', errorCategory: 'test', target: 'wide', agent: 'default', tags: ['smoke', 'cart'] })],
      ['b', detail({ errorCode: 'TEST_TIMEOUT', errorPhase: 'body', errorCategory: 'test', target: 'narrow', agent: 'default', tags: [] })],
      ['c', detail({ errorCode: 'ASSERTION_FAILED', errorPhase: 'body', errorCategory: 'test', target: 'narrow', agent: 'default', tags: ['smoke'] })],
      ['d', detail({ target: 'wide', agent: 'default', tags: ['smoke'] })],
      ['e', detail({ target: 'wide', agent: 'default', skipCause: 'explicit', skipReason: 'not on wide' })],
      ['f', detail({ target: 'narrow', agent: 'default' })],
      ['h', detail({ target: 'wide', agent: 'default', skipCause: 'dependency' })],
    ]);
    const info: RunInfo[] = [
      { runnerVersion: '0.26.1', startedAt: '2026-12-04T10:00:00Z', durationMs: 9000, os: 'win32 10', arch: 'x64', runtime: 'node v24', ci: false, commit: '528f3cec93e1faf8', branch: 'main', dirty: true, targets: [{ id: 'wide', platform: 'web', engine: 'web 0.17.2' }, { id: 'narrow' }], browsers: ['chromium 159'] },
      { runnerVersion: '0.26.1', durationMs: 1000, os: 'win32 10', arch: 'x64', runtime: 'node v24', ci: false, commit: '528f3cec93e1faf8', branch: 'main', dirty: true, targets: [{ id: 'wide', platform: 'web', engine: 'web 0.17.2' }], browsers: ['chromium 159'] },
    ];
    const d = buildReportDoc({ run, details, info, traces: new Map(), runDirs: [], exists: (id) => id !== 'h' });
    const tiles = d.doc.blocks.find((b): b is Extract<Block, { type: 'stats' }> => b.type === 'stats')!;
    assert.equal(tiles.items.find((i) => i.label === 'Wall time')!.value, '10.0 s', 'both invocations added up');
    // One of the two reports gone, or one without a duration: no partial sum shown as the run's wall time.
    const { durationMs: _dropped, ...noDuration } = info[1]!;
    for (const partial of [info.slice(0, 1), [info[0]!, noDuration]]) {
      const p = buildReportDoc({ run, details, info: partial, traces: new Map(), runDirs: [], exists: () => true });
      assert.ok(!p.doc.blocks.some((b) => b.type === 'stats' && b.items.some((i) => i.label === 'Wall time')));
    }
    assert.ok(d.doc.blocks.some((b) => text(b).startsWith('1 result(s) of this run are not in the report')), 'G is in the ledger only');
    const onlyDirty = buildReportDoc({ run, details, info: [{ dirty: true, targets: [], browsers: [] }], traces: new Map(), runDirs: [], exists: () => true });
    assert.ok(onlyDirty.doc.blocks.some((b) => b.type === 'table' && b.rows.some((r) => r.map((c) => c[0]!.text).join('|') === 'Git|uncommitted changes')));
    const table = (caption: string) => d.doc.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table' && b.caption.startsWith(caption))!;
    const cells = (t: Extract<Block, { type: 'table' }>) => t.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')));
    assert.deepEqual(cells(table('Run details')).slice(1), [
      ['e2e', '0.26.1'],
      ['System', 'win32 10 · x64 · node v24'],
      ['Browser', 'chromium 159'],
      ['Git', 'main @ 528f3cec · uncommitted changes'],
      ['Targets', 'wide (web, engine web 0.17.2), narrow'],
    ]);
    const by = (prefix: string): Chart => charts(d).find((c) => c.caption.startsWith(prefix))!;
    assert.deepEqual(
      by('Failures by error code').points.map((p) => [p.label, p.values[0], p.value]),
      [
        ['ASSERTION_FAILED · body', 2, '2 tests · test'],
        ['no error code', 1, '1 test'],
        ['TEST_TIMEOUT · body', 1, '1 test · test'],
      ],
      'failed, timed-out and errored results; G has no report entry; flaky F is not a failure',
    );
    // Series order: passed, flaky, failed, errored, skipped. wide: A failed, D passed, E skipped, H interrupted (skipped).
    assert.deepEqual(
      by('Outcomes by target').points.map((p) => [p.label, p.values, p.value]),
      [
        ['wide', [1, 0, 1, 0, 2], '1 of 4 passed · 3.0 s'],
        ['narrow', [0, 1, 1, 1, 0], '1 of 3 passed or flaky · 5.5 s'],
      ],
    );
    assert.equal(by('Outcomes by agent'), undefined, 'one agent is no breakdown');
    assert.deepEqual(
      by('Outcomes by tag').points.map((p) => [p.label, p.values]),
      [
        ['(none)', [0, 1, 1, 0, 2]],
        ['smoke', [1, 0, 1, 1, 0]],
        ['cart', [0, 0, 1, 0, 0]],
      ],
      'A counts under both of its tags',
    );
    assert.deepEqual(cells(table('Skipped tests')), [['E', 'explicit', 'not on wide']], 'only skipped verdicts; an interrupted test is not a skip e2e explained');
    assert.deepEqual(
      d.doc.blocks.filter((b) => b.type === 'heading' && b.level === 2).map((b) => (b as { text: string }).text),
      ['Failures and flaky tests (5)', 'Breakdown', 'Skipped tests', 'All results'],
    );
  });

  test('run report (VSF-054): without the report there is no breakdown, no run details and no wall time', () => {
    const run = ledgerRun('r1', '1', { a: res('failed'), b: res('skipped') });
    for (const d of [buildReportDoc({ run, detailsNote: 'folders deleted', traces: new Map(), runDirs: [], exists: () => true }), buildReportDoc({ run, details: new Map(), info: [], traces: new Map(), runDirs: [], exists: () => true })]) {
      assert.deepEqual(
        d.doc.blocks.filter((b) => b.type === 'heading' && b.level === 2).map((b) => (b as { text: string }).text),
        ['Failures and flaky tests (1)', 'All results'],
      );
      assert.ok(!d.doc.blocks.some((b) => b.type === 'stats' && b.items.some((i) => i.label === 'Wall time')));
      assert.ok(!d.doc.blocks.some((b) => b.type === 'table' && b.caption.startsWith('Run details')));
    }
  });

  test('laneLayout (VSF-055): overlapping intervals get different rows, back-to-back ones share a row, rows are capped', () => {
    const iv = (startMs: number, endMs: number) => ({ startMs, endMs });
    assert.deepEqual(laneLayout([iv(0, 10), iv(5, 15), iv(10, 20), iv(12, 13), iv(15, 16)]), [0, 1, 0, 2, 1]);
    assert.deepEqual(laneLayout([iv(5, 6), iv(0, 10)]), [1, 0], 'returned in input order, laid out in start order');
    assert.deepEqual(laneLayout([iv(0, 9), iv(1, 9), iv(2, 9), iv(3, 9)], 2), [0, 1, 1, 1], 'beyond the cap they share the last row');
    assert.deepEqual(laneLayout([]), []);
  });

  test('summarizeTiming (VSF-055): span, busy time without gaps counted, peak of attempts at once', () => {
    const iv = (startMs: number, endMs: number) => ({ startMs, endMs });
    assert.deepEqual(summarizeTiming([iv(100, 200), iv(150, 300), iv(400, 500)]), { spanMs: 400, busyMs: 300, peak: 2, totalMs: 350 });
    assert.equal(summarizeTiming([iv(0, 10), iv(10, 20)])!.peak, 1, 'one ending as the next starts is not two at once');
    assert.deepEqual(summarizeTiming([iv(5, 5)]), { spanMs: 0, busyMs: 0, peak: 1, totalMs: 0 });
    assert.equal(summarizeTiming([]), undefined);
    // The peak is the number of rows the layout needs, for every mix (an instant attempt inside a long one too).
    for (const mix of [[iv(0, 10), iv(5, 5)], [iv(0, 10), iv(10, 10)], [iv(3, 3), iv(3, 3)], [iv(0, 4), iv(1, 5), iv(2, 6), iv(4, 8)]]) {
      assert.equal(summarizeTiming(mix)!.peak, Math.max(...laneLayout(mix, 99)) + 1, JSON.stringify(mix));
    }
    assert.equal(summarizeTiming([iv(0, 10), iv(5, 5)])!.peak, 2);
    assert.deepEqual(laneLayout([iv(0, 5), iv(1, 5)], 0), [0, 0], 'a cap below 1 is 1');
  });

  test('timeline (VSF-055): more attempts than can be drawn or laid out are cut, and the chart says so', () => {
    const t0 = Date.parse('2026-12-04T10:00:00.000Z');
    const results: Record<string, LedgerResult> = {};
    const details = new Map<string, NormalizedResult>();
    // 1600 attempts in 20 parallel streams: the i-th lasts 100 + i ms, so the longest are the last ones.
    for (let i = 0; i < 1600; i++) {
      results[`t${i}`] = res('passed', { label: `T${String(i).padStart(4, '0')}` });
      details.set(`t${i}`, { frameworkId: 'x', verdict: 'passed', attempts: [], artifacts: [], timings: [{ startMs: t0 + Math.floor(i / 20) * 2000, durationMs: 100 + i, status: 'passed' }] });
    }
    const d = buildReportDoc({ run: ledgerRun('r1', '1', results), details, traces: new Map(), runDirs: [], exists: () => false });
    const timeline = charts(d).find((c) => c.kind === 'timeline')!;
    assert.equal(timeline.points.length, 1500);
    assert.ok(!timeline.points.some((p) => p.label === 'T0099') && timeline.points.some((p) => p.label === 'T0100'), 'the 100 shortest are left out');
    assert.equal(Math.max(...timeline.points.map((p) => p.lane!)), 15, 'rows capped at 16');
    assert.equal(timeline.note, 'Rows only keep overlapping attempts apart; they are not workers. More than 16 attempts ran at once: the rest share the last row. Showing the 1500 longest of 1600 attempts.');
    const tiles = d.doc.blocks.filter((b): b is Extract<Block, { type: 'stats' }> => b.type === 'stats')[1]!;
    assert.deepEqual(
      tiles.items.slice(0, 2).map((i) => [i.label, i.value]),
      [
        ['Attempts', '1600'],
        ['Running at once (peak)', '20'],
      ],
      'the tiles count every attempt, not only the drawn ones',
    );
  });

  test('run report (VSF-055): timeline bars from the run start, tiles, step time by API and slowest tests by step kind', () => {
    const t0 = Date.parse('2026-12-04T10:00:00.000Z');
    const timing = (offset: number, durationMs: number, status = 'passed') => ({ startMs: t0 + offset, durationMs, status });
    const detail = (extra: Partial<NormalizedResult>): NormalizedResult => ({ frameworkId: 'x', verdict: 'passed', attempts: [], artifacts: [], ...extra });
    const run = ledgerRun('r1', '2026-12-04T10:00:00Z', { a: res('passed', { label: 'A' }), b: res('flaky', { label: 'B' }), c: res('failed', { label: 'C' }), d: res('skipped', { label: 'D' }) });
    const details = new Map<string, NormalizedResult>([
      ['a', detail({ timings: [timing(2000, 3000)], stepTimes: [{ kind: 'app', api: 'app.open', count: 2, ms: 1500 }, { kind: 'assertion', api: 'expect.toHaveText', count: 1, ms: 500 }] })],
      ['b', detail({ timings: [timing(3000, 1000, 'failed'), timing(4500, 500)], stepTimes: [{ kind: 'app', api: 'app.open', count: 2, ms: 600 }] })],
      ['c', detail({ timings: [timing(7000, 6000, 'timed-out')], stepTimes: [{ kind: 'agent', api: 'agent.act', count: 1, ms: 5000 }, { kind: 'mystery', api: 'x.y', count: 1, ms: 200 }] })],
      ['d', detail({})],
    ]);
    const info: RunInfo[] = [{ startedAt: '2026-12-04T10:00:00.000Z', durationMs: 14_000, targets: [], browsers: [] }];
    const d = buildReportDoc({ run, details, info, traces: new Map(), runDirs: [], exists: (id) => id !== 'c' });
    const by = (prefix: string): Chart => charts(d).find((c) => c.caption.startsWith(prefix))!;

    const timeline = by('Timeline');
    assert.equal(timeline.kind, 'timeline');
    assert.deepEqual(timeline.dataColumns, ['Started', 'Took', 'Status']);
    assert.deepEqual(
      timeline.points.map((p) => [p.label, p.values, p.lane, p.series, p.texts, p.action ? d.actions.get(p.action) : undefined]),
      [
        ['A', [2000, 3000], 0, 0, ['+2.0 s', '3.0 s', 'passed'], { kind: 'reveal', variantId: 'a' }],
        ['B · attempt 1 of 2', [3000, 1000], 1, 1, ['+3.0 s', '1.0 s', 'failed'], { kind: 'reveal', variantId: 'b' }],
        ['B · attempt 2 of 2', [4500, 500], 1, 0, ['+4.5 s', '500 ms', 'passed'], { kind: 'reveal', variantId: 'b' }],
        ['C', [7000, 6000], 0, 1, ['+7.0 s', '6.0 s', 'timed-out'], undefined],
      ],
      'offsets from the run start; B overlaps A so it sits in the second row; C no longer exists, so no link',
    );
    assert.equal(timeline.max, 13_000, 'the axis ends with the last attempt');
    assert.deepEqual(
      timeline.ticks.map((t) => [t.at, t.label]),
      [
        [0, '0 s'],
        [5000, '5 s'],
        [10_000, '10 s'],
      ],
    );
    assert.equal(new Set(timeline.points.filter((p) => p.label.startsWith('B')).map((p) => p.action)).size, 1, 'one action per test, not per bar');
    const tiles = d.doc.blocks.filter((b): b is Extract<Block, { type: 'stats' }> => b.type === 'stats')[1]!;
    assert.deepEqual(
      tiles.items.map((i) => [i.label, i.value, i.tone]),
      [
        ['Attempts', '4', undefined],
        ['Before the first test', '2.0 s', undefined],
        ['Running at once (peak)', '2', undefined],
        // 10.5 s of attempts over 9 s in which something ran (2–5 s and 7–13 s).
        ['Running at once (average while busy)', '1.2', undefined],
        // 2 s idle of an 11 s span is under the 20% that gets flagged.
        ['Idle between tests', '2.0 s', undefined],
      ],
    );
    // A run of two invocations also waits between them: the tile says so and is never flagged, however long.
    const gap = new Map(details).set('c', detail({ timings: [timing(60_000, 6000, 'timed-out')] }));
    const idleOf = (invocationFolders: string[]) => {
      const doc = buildReportDoc({ run: { ...run, folders: invocationFolders }, details: gap, info, traces: new Map(), runDirs: [], exists: () => true });
      return doc.doc.blocks.filter((b): b is Extract<Block, { type: 'stats' }> => b.type === 'stats')[1]!.items.at(-1)!;
    };
    assert.deepEqual(idleOf(['r1']), { label: 'Idle between tests', value: '55.0 s', tone: 'warn' });
    assert.deepEqual(idleOf(['r1', 'r1b']), { label: 'Idle between tests and 2 invocations', value: '55.0 s' });

    const steps = by('Where the time went');
    // Only the kinds that occur get a series (no locator or session step here), in the fixed order.
    const kinds = ['app steps', 'assertion steps', 'agent steps', 'other steps', 'outside steps (hooks, browser start, waiting)'];
    assert.deepEqual(
      steps.series.map((s) => [s.label, s.tone]),
      [
        [kinds[0], 'cat1'],
        [kinds[1], 'cat3'],
        [kinds[2], 'cat5'],
        [kinds[3], 'cat6'],
        [kinds[4], 'muted'],
      ],
      'categorical tones, never a status tone',
    );
    assert.deepEqual(
      steps.points.map((p) => [p.label, p.values, p.value]),
      [
        ['agent.act', [0, 0, 5000, 0, 0], '5.0 s · 1 step'],
        ['outside steps', [0, 0, 0, 0, 2700], '2.7 s'],
        ['app.open', [2100, 0, 0, 0, 0], '2.1 s · 4 steps'],
        ['expect.toHaveText', [0, 500, 0, 0, 0], '500 ms · 1 step'],
        ['x.y', [0, 0, 0, 200, 0], '200 ms · 1 step'],
      ],
      'an unknown kind goes under "other"; outside = attempt time minus step time (A 1.0 s, B 0.9 s, C 0.8 s)',
    );

    const slowest = by('Slowest tests: share of each test');
    assert.deepEqual(
      slowest.series.map((s) => s.label),
      kinds,
    );
    // Bars are shares of the test's own time (they add up to 100); the texts keep the times.
    assert.deepEqual(
      slowest.points.map((p) => [p.label, p.values.map((v) => Math.round(v ?? 0)), p.texts, p.value, p.action !== undefined]),
      [
        ['C', [0, 0, 83, 3, 13], ['—', '—', '5.0 s', '200 ms', '800 ms'], '6.0 s · agent.act 5.0 s', false],
        ['A', [50, 17, 0, 0, 33], ['1.5 s', '500 ms', '—', '—', '1.0 s'], '3.0 s · app.open 1.5 s', true],
        ['B', [40, 0, 0, 0, 60], ['600 ms', '—', '—', '—', '900 ms'], '1.5 s · app.open 600 ms', true],
      ],
    );
    assert.equal(slowest.max, 100);
    assert.deepEqual(
      d.doc.blocks.filter((b) => b.type === 'heading' && b.level === 2).map((b) => (b as { text: string }).text),
      ['Failures and flaky tests (2)', 'Timing', 'Breakdown', 'All results'],
      'Timing comes before the Breakdown (C failed, so its cause is listed there)',
    );
  });

  test('run report (VSF-055): no Timing section when the report has no attempt times; a run start after the first attempt is ignored', () => {
    const detail = (extra: Partial<NormalizedResult>): NormalizedResult => ({ frameworkId: 'x', verdict: 'passed', attempts: [], artifacts: [], ...extra });
    const run = ledgerRun('r1', '1', { a: res('passed', { label: 'A' }) });
    const none = buildReportDoc({ run, details: new Map([['a', detail({ target: 'wide' })]]), traces: new Map(), runDirs: [], exists: () => true });
    assert.ok(!none.doc.blocks.some((b) => b.type === 'heading' && b.text === 'Timing'));
    const t0 = Date.parse('2026-12-04T10:00:00.000Z');
    const late = buildReportDoc({ run, details: new Map([['a', detail({ timings: [{ startMs: t0, durationMs: 1000, status: 'passed' }] })]]), info: [{ startedAt: '2026-12-04T10:00:05.000Z', targets: [], browsers: [] }], traces: new Map(), runDirs: [], exists: () => true });
    const timeline = charts(late).find((c) => c.kind === 'timeline')!;
    assert.deepEqual(timeline.points[0]!.values, [0, 1000]);
    assert.ok(!late.doc.blocks.some((b) => b.type === 'stats' && b.items.some((i) => i.label === 'Before the first test')));
    assert.ok(!charts(late).some((c) => c.caption.startsWith('Where the time went')), 'no step, no step chart');
  });

  test('the client draws with DOM APIs only: no innerHTML, no style attribute, no remote resource', () => {
    const js = readFileSync(new URL('../../../src/views/webview/doc.js', import.meta.url), 'utf8');
    assert.ok(!/\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/.test(js));
    assert.ok(!/setAttribute\(\s*['"]style['"]|\bstyle\s*:/.test(js), 'the CSP blocks style attributes; colours are classes');
    assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(js));
    assert.ok(js.includes("case 'chart':"));
  });

  test('the document panel CSP stays strict: nothing inline, nothing remote', () => {
    const host = readFileSync(new URL('../../../src/views/docPanel.ts', import.meta.url), 'utf8');
    const csp = /const csp = \[(.+?)\]\.join/.exec(host)?.[1];
    assert.equal(csp, "`default-src 'none'`, `style-src ${w.cspSource}`, `script-src 'nonce-${nonce}'`, `img-src ${w.cspSource}`, `font-src ${w.cspSource}`");
  });

  test('niceScale survives denormal, huge and non-finite input; tiny costs keep readable ticks', () => {
    for (const m of [5e-324, 1.7e308, Number.NaN, Number.POSITIVE_INFINITY, -3]) {
      const s = niceScale(m);
      assert.ok(Number.isFinite(s.max) && s.max > 0 && s.ticks.length >= 2 && s.ticks.length <= 6, `${m} → ${JSON.stringify(s)}`);
    }
    const tiny = [ledgerRun('r1', '1', { a: res('passed') }, { usage: { modelCalls: 1, tokens: 1, costUsd: 0.00003, upperBound: false } }), ledgerRun('r2', '2', { a: res('passed') })];
    const cost = charts(buildInsightsDoc('shop', tiny, () => true))[3]!;
    assert.deepEqual(
      cost.ticks.map((t) => t.label),
      ['$0', '$0.0001', '$0.0002', '$0.0003', '$0.0004'],
    );
  });
});

describe('CodeLens last result', () => {
  const r1 = ledgerRun('r1', '2026-12-04T10:00:00Z', { a: res('passed', { durationMs: 1000 }), b: res('passed', { durationMs: 500 }) });
  const r2 = ledgerRun('r2', '2026-12-04T11:00:00Z', { a: res('failed', { durationMs: 2000 }), b: res('interrupted') }, { cancelled: true });

  test('cancelled interrupted results do not replace an earlier real result', () => {
    const latest = latestResults([r1, r2]);
    assert.equal(latest.get('a')!.result.verdict, 'failed');
    assert.equal(latest.get('b')!.result.verdict, 'passed');
  });

  test('worst verdict, total duration, age; unknown cost stays unknown', () => {
    const latest = latestResults([r1, r2]);
    const t = lastResultText([latest.get('a')!, latest.get('b')!], new Date('2026-12-04T11:05:00Z').getTime())!;
    assert.equal(t.text, '✗ 1/2 failed · 2.5 s · 5 min ago');
    assert.equal(t.runId, 'r2');
    const priced = lastResultText([{ run: r1, result: res('passed', { modelCalls: 1 }) }], 0)!;
    assert.match(priced.text, /cost unknown/);
    assert.equal(lastResultText([], 0), undefined);
  });
});
