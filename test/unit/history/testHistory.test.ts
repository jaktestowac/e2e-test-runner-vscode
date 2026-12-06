// History of one variant (VSF-030): newest first, limit, profile filter, aggregates per profile.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { LedgerResult, LedgerRun } from '../../../src/history/ledger.ts';
import { aggregate, percentile, testHistory, type HistoryEntry } from '../../../src/history/testHistory.ts';
import type { Verdict } from '../../../src/model/results.ts';

let n = 0;
const run = (at: string, profileId: string, r: Partial<LedgerResult> & { verdict: Verdict }, source?: 'agent'): LedgerRun => ({
  id: `20261201T0000${String(n++).padStart(2, '0')}-aaaaaa`,
  projectId: 'p',
  projectLabel: 'p',
  at,
  profileId,
  profileLabel: profileId,
  cancelled: false,
  folders: [],
  results: { v: { label: 'T', attempts: 1, folder: 'f', ...r } },
  ...(source ? { source } : {}),
});
const e = (verdict: Verdict, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({ runId: `r${n++}`, at: `2026-12-0${(n % 9) + 1}`, verdict, attempts: 1, profile: 'run', source: 'vscode', ...extra });

describe('testHistory', () => {
  const runs = [
    run('2026-12-01T10:00:00Z', 'run', { verdict: 'passed', durationMs: 100 }),
    run('2026-12-02T10:00:00Z', 'live', { verdict: 'failed', durationMs: 900, costUsd: 0.02 }, 'agent'),
    run('2026-12-03T10:00:00Z', 'run', { verdict: 'failed', durationMs: 300 }),
    run('2026-12-04T10:00:00Z', 'run', { verdict: 'timed-out', durationMs: 5000 }),
  ];

  test('newest first with run, time, verdict, duration, attempts, cost, profile and source; limit applies', () => {
    const h = testHistory(runs, 'v', 20);
    assert.deepEqual(h.entries.map((x) => [x.verdict, x.profile]), [['timed-out', 'run'], ['failed', 'run'], ['failed', 'live'], ['passed', 'run']]);
    assert.deepEqual(h.entries[2], { runId: runs[1]!.id, at: runs[1]!.at, verdict: 'failed', durationMs: 900, attempts: 1, costUsd: 0.02, profile: 'live', source: 'agent' });
    assert.equal(testHistory(runs, 'v', 2).entries.length, 2);
    assert.deepEqual(testHistory(runs, 'other', 20), { entries: [], byProfile: {}, total: 0 });
  });

  test('aggregates are per profile: a live failure does not count against replay runs; profile filter', () => {
    const h = testHistory(runs, 'v', 20);
    assert.deepEqual(Object.keys(h.byProfile).sort(), ['live', 'run']);
    assert.equal(h.byProfile['run']!.passRate, 1 / 3);
    assert.equal(h.byProfile['live']!.passRate, 0);
    assert.deepEqual(h.byProfile['run']!.lastPassed, { runId: runs[0]!.id, at: runs[0]!.at });
    assert.deepEqual(h.byProfile['run']!.firstFailureAfter, { runId: runs[2]!.id, at: runs[2]!.at }, 'the oldest failure after the last pass');
    assert.deepEqual(testHistory(runs, 'v', 20, 'live').entries.map((x) => x.profile), ['live']);
  });

  test('many recent live runs never push the replay runs out of their aggregate; total counts all', () => {
    const many = [run('2026-11-01T10:00:00Z', 'run', { verdict: 'passed' }), ...Array.from({ length: 5 }, (_, i) => run(`2026-12-1${i}T10:00:00Z`, 'live', { verdict: 'failed' }))];
    const h = testHistory(many, 'v', 3);
    assert.deepEqual(h.entries.map((x) => x.profile), ['live', 'live', 'live']);
    assert.equal(h.byProfile['run']!.passRate, 1);
    assert.equal(h.byProfile['live']!.results, 3, 'each profile: its own limit newest');
    assert.equal(h.total, 6);
    assert.deepEqual(testHistory(many, 'v', 3, 'strict'), { entries: [], byProfile: {}, total: 6 });
  });
});

describe('aggregate', () => {
  test('pass rate ignores skipped and interrupted; flaky counts as passing; median and p95 of real durations', () => {
    const a = aggregate([e('flaky', { durationMs: 10 }), e('skipped'), e('interrupted', { durationMs: 99 }), e('failed', { durationMs: 30 }), e('passed', { durationMs: 20 })]);
    assert.equal(a.passRate, 2 / 3);
    assert.equal(a.flaky, 1);
    assert.equal(a.medianMs, 20);
    assert.equal(a.p95Ms, 30, 'the interrupted duration is not a real duration');
    assert.equal(a.firstFailureAfter, undefined, 'the newest result passed');
  });

  test('never passed: no lastPassed; no decided results: no pass rate', () => {
    const a = aggregate([e('failed'), e('errored')]);
    assert.equal(a.lastPassed, undefined);
    assert.equal(a.passRate, 0);
    assert.equal(aggregate([e('skipped')]).passRate, undefined);
    assert.equal(aggregate([]).medianMs, undefined);
  });

  test('percentile is nearest-rank', () => {
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
    assert.equal(percentile([5], 95), 5);
    assert.equal(percentile([3, 1, 2], 50), 2);
  });
});
