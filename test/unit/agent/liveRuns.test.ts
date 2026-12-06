// The LiveRuns port and the ActiveRuns registry (VSF-043): ids, aliases, retire, recent results, and the
// read views (rows, snapshot, failures) without starting a run.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ActiveRuns, NO_LIVE_RUNS, liveFailures, liveListEntry, liveRows, liveSnapshot } from '../../../src/agent/liveRuns.ts';
import { variantId } from '../../../src/model/ids.ts';

// Ids made with ids.ts (one identity source), never written by hand.
const A = variantId('p', 'a');
const B = variantId('p', 'b');

const refs = (): Map<string, { variantId: string; label: string; file: string; line: number }> => new Map([[A, { variantId: A, label: 'a [wide]', file: 'a.e2e.ts', line: 3 }]]);

describe('ActiveRuns', () => {
  test('a run starts under pending-N, keeps that key as an alias once e2e names it, and is found by both', () => {
    const reg = new ActiveRuns();
    const run = reg.start('p', 'run', refs());
    assert.match(run.key, /^pending-\d+$/);
    const pending = run.key;
    reg.alias(run, '20261206T100000-aaaaaa');
    reg.alias(run, '20261206T100005-bbbbbb');
    assert.equal(run.key, '20261206T100000-aaaaaa', 'the first folder is the run id');
    for (const id of [pending, '20261206T100000-aaaaaa', '20261206T100005-bbbbbb']) assert.equal(reg.get(id), run);
    assert.deepEqual(reg.list(), [run], 'listed once');
  });

  test('retire drops every id and remembers the final result under each; newest per project', async () => {
    const reg = new ActiveRuns();
    const older = reg.start('p', 'run', refs());
    await new Promise((r) => setTimeout(r, 2));
    const newer = reg.start('p', 'live', refs());
    const other = reg.start('q', 'run', refs());
    assert.equal(reg.newest('p'), newer);
    assert.equal(reg.newest('q'), other);
    const pending = older.key;
    reg.alias(older, 'r1');
    older.final = Promise.resolve({ result: liveSnapshot(older), commands: [] });
    reg.retire(older);
    assert.equal(older.sessionDone, true);
    assert.equal(reg.get('r1'), undefined);
    assert.equal(reg.get(pending), undefined);
    assert.equal((await reg.recent(pending))!.result.runId, 'r1');
    assert.equal(reg.size, 2);
  });
});

describe('live views', () => {
  test('rows, snapshot, list entry and failures from the results mapped so far', () => {
    const reg = new ActiveRuns();
    const run = reg.start('p', 'run', refs());
    run.total = 2;
    run.results.set(A, { state: 'failed', message: 'expected 1', durationMs: 50, artifacts: [] });
    run.results.set(B, { state: 'passed', artifacts: [] });
    assert.deepEqual(liveRows(run)[0], { variantId: A, label: 'a [wide]', file: 'a.e2e.ts', line: 3, verdict: 'failed', attempts: 1, durationMs: 50 });
    const snap = liveSnapshot(run, ['x']);
    assert.deepEqual([snap.status, snap.summary.failed, snap.summary.passed, snap.failures[0]!.error, snap.notes], ['running', 1, 1, 'expected 1', ['2 of 2 result(s) so far', 'x']]);
    assert.deepEqual(Object.keys(liveListEntry(run)).sort(), ['at', 'profile', 'projectId', 'runId', 'source', 'status', 'summary']);
    assert.deepEqual(liveFailures(run).map((f) => [f.variantId, f.verdict, f.message]), [[A, 'failed', 'expected 1']]);
  });

  test('a service without run tools sees nothing running', () => {
    assert.deepEqual([NO_LIVE_RUNS.get('x'), NO_LIVE_RUNS.newest(), NO_LIVE_RUNS.list()], [undefined, undefined, []]);
  });
});
