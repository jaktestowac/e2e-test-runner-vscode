import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import type { LedgerResult, LedgerRun } from '../../../src/history/ledger.ts';
import { isStrictlyInside } from '../../../src/model/paths.ts';
import type { NormalizedResult } from '../../../src/model/results.ts';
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
