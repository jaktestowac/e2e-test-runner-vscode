import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { addRun, ledgerLabel, ledgerResult, previousRun, readLedgerRun, summarize, type LedgerRun } from '../../../src/history/ledger.ts';
import { LedgerStore, MAX_RUNS_PER_PROJECT } from '../../../src/history/ledgerStore.ts';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';

export const mkRun = (id: string, at: string, results: LedgerRun['results'], projectId = 'P'): LedgerRun => ({
  id,
  projectId,
  projectLabel: projectId,
  at,
  profileId: 'run',
  profileLabel: 'Run',
  cancelled: false,
  folders: [id],
  results,
});

class Memento {
  data = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    return this.data.get(key) as T | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

describe('ledger results from the captured report', () => {
  const raw = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url), 'utf8');
  const run = parseReport(raw, resolve('/proj/.e2e/vscode-runs/r1'));
  const titles = new Map<string, string>(JSON.parse(raw).run.results.map((r: { id: string; targetId: string; titlePath: string[] }) => [r.id, `${r.targetId}:${r.titlePath.join(' > ')}`]));
  const by = (t: string) => run.results.find((r) => titles.get(r.frameworkId) === t)!;

  test('keeps e2e verdicts (flaky, timed-out), attempts and duration', () => {
    const flaky = by('wide:is flaky');
    const r = ledgerResult('is flaky [wide]', 'tests/outcomes.e2e.ts', 'r1', 'errored', flaky);
    assert.equal(r.verdict, 'flaky');
    assert.equal(r.attempts, flaky.attempts.length);
    assert.ok(r.attempts >= 2);
    assert.equal(r.durationMs, flaky.durationMs);
    assert.equal(r.file, 'tests/outcomes.e2e.ts');
    assert.equal(ledgerResult('x', undefined, 'r1', 'errored', by('narrow:times out')).verdict, 'timed-out');
  });

  test('without a reported result the fallback verdict applies; no usage, no cost', () => {
    const r = ledgerResult('x', undefined, 'r1', 'interrupted', undefined);
    assert.deepEqual(r, { label: 'x', verdict: 'interrupted', attempts: 1, folder: 'r1' });
  });
});

describe('ledger', () => {
  test('label names describe path, target and a non-default agent', () => {
    assert.equal(ledgerLabel({ titlePath: ['a', 'b'], target: 'chromium', agent: 'default' }), 'a › b [chromium]');
    assert.equal(ledgerLabel({ titlePath: ['b'], target: 'chromium', agent: 'claude' }), 'b [chromium · claude]');
  });

  test('summary counts each verdict group', () => {
    const s = summarize(
      mkRun('r', '1', {
        a: { label: 'a', verdict: 'passed', attempts: 1, folder: 'r', durationMs: 100 },
        b: { label: 'b', verdict: 'flaky', attempts: 2, folder: 'r', durationMs: 50 },
        c: { label: 'c', verdict: 'timed-out', attempts: 1, folder: 'r' },
        d: { label: 'd', verdict: 'interrupted', attempts: 1, folder: 'r' },
        e: { label: 'e', verdict: 'unknown', attempts: 1, folder: 'r' },
      }),
    );
    assert.deepEqual(s, { total: 5, passed: 1, failed: 1, flaky: 1, skipped: 1, errored: 1, durationMs: 150 });
  });

  test('addRun keeps the newest N per project, oldest first, and replaces an entry with the same id', () => {
    let runs: LedgerRun[] = [];
    for (let i = 1; i <= 5; i++) runs = addRun(runs, mkRun(`p${i}`, `2026-01-0${i}`, {}), 3);
    runs = addRun(runs, mkRun('q1', '2026-01-02', {}, 'Q'), 3);
    assert.deepEqual(runs.map((r) => r.id), ['q1', 'p3', 'p4', 'p5']);
    runs = addRun(runs, { ...mkRun('p5', '2026-01-05', {}), cancelled: true }, 3);
    assert.equal(runs.filter((r) => r.id === 'p5').length, 1);
    assert.equal(runs.at(-1)!.cancelled, true);
    assert.equal(previousRun(runs, runs.at(-1)!)?.id, 'p4');
    assert.equal(previousRun(runs, runs[0]!), undefined);
  });

  test('stored data: malformed runs are dropped, malformed results and usage removed', () => {
    assert.equal(readLedgerRun({ id: 'x' }), undefined);
    assert.equal(readLedgerRun(null), undefined);
    const ok = readLedgerRun({
      ...mkRun('r', '1', {}),
      results: { good: { label: 'g', verdict: 'passed', attempts: 1, folder: 'r' }, bad: { label: 'b', verdict: 'green', attempts: 1, folder: 'r' }, worse: 3 },
      usage: { modelCalls: 'many' },
    });
    assert.deepEqual(Object.keys(ok!.results), ['good']);
    assert.equal(ok!.usage, undefined);
  });
});

describe('LedgerStore', () => {
  test('persists, survives malformed state, notifies, clears per project', async () => {
    const m = new Memento();
    let changes = 0;
    const store = new LedgerStore(m, () => changes++);
    assert.deepEqual(store.runs(), []);
    m.data.set('ledger.runs', 'garbage');
    assert.deepEqual(store.runs(), []);
    await Promise.all([store.add(mkRun('a', '1', {})), store.add(mkRun('b', '2', {}, 'Q'))]);
    assert.deepEqual(store.runs().map((r) => r.id), ['a', 'b'], 'concurrent adds both land');
    assert.equal(changes, 2);
    assert.equal(store.get('b')?.projectId, 'Q');
    await store.clear('Q');
    assert.deepEqual(store.runs().map((r) => r.id), ['a']);
    await store.clear();
    assert.deepEqual(store.runs(), []);
  });

  test('keeps at most MAX_RUNS_PER_PROJECT runs per project', async () => {
    const store = new LedgerStore(new Memento());
    for (let i = 0; i < MAX_RUNS_PER_PROJECT + 3; i++) await store.add(mkRun(`r${String(i).padStart(3, '0')}`, `2026-01-01T00:00:${String(i).padStart(3, '0')}`, {}));
    assert.equal(store.runs().length, MAX_RUNS_PER_PROJECT);
    assert.equal(store.runs()[0]!.id, 'r003');
  });
});
