// The follower behind the Test Explorer mirror of agent runs (VSF-050): plan → queued, started, results,
// end → waiting tests skipped; unknown tests told apart; stale runs ended; a window opened mid-run replays
// from the start, but a run that already ended (or went stale) before it looked is not shown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProgressEvent } from '../../../src/testing/agentProgress.ts';
import { AgentRunFollower, STALE_MS, type FollowerPorts } from '../../../src/testing/agentRunFollower.ts';

function harness(knownIds: string[]) {
  const calls: string[] = [];
  const unknown: string[][] = [];
  const ports: FollowerPorts = {
    known: (id) => knownIds.includes(id),
    unknown: (ids) => void unknown.push([...ids]),
    begin: (label, ids) => {
      calls.push(`begin ${label} ${ids.join(',')}`);
      return {
        enqueued: (id) => void calls.push(`enqueued ${id}`),
        started: (id) => void calls.push(`started ${id}`),
        result: (id, r) => void calls.push(`${r.state} ${id}${r.message ? ` ${r.message}` : ''}`),
        skipped: (id) => void calls.push(`skipped ${id}`),
        note: (t) => void calls.push(`note ${t.trim()}`),
        end: () => void calls.push('end'),
      };
    },
  };
  /** A file whose lines are handed out as they are "written". */
  const file = () => {
    const pending: ProgressEvent[] = [];
    return { write: (...e: ProgressEvent[]) => pending.push(...e), read: () => pending.splice(0) };
  };
  return { calls, unknown, follower: new AgentRunFollower(ports), file };
}

test('live: queued, running, results as they come, end skips what never finished', () => {
  const { calls, unknown, follower, file } = harness(['a', 'b', 'c']);
  const f = file();
  f.write({ t: 'plan', ids: ['a', 'b', 'c', 'gone'], label: 'Run', pid: 1 });
  follower.poll('x.jsonl', f.read, 0);
  f.write({ t: 'started', id: 'a' }, { t: 'result', id: 'a', r: { state: 'passed' } });
  follower.poll('x.jsonl', f.read, 1);
  f.write({ t: 'started', id: 'b' }, { t: 'result', id: 'b', r: { state: 'failed', message: 'boom' } }, { t: 'result', id: 'b', r: { state: 'passed' } }, { t: 'started', id: 'gone' });
  follower.poll('x.jsonl', f.read, 2);
  f.write({ t: 'end', cancelled: true });
  follower.poll('x.jsonl', f.read, 3);
  assert.deepEqual(calls, ['begin Run a,b,c', 'enqueued a', 'enqueued b', 'enqueued c', 'started a', 'passed a', 'started b', 'failed b boom', 'note The coding agent cancelled this run.', 'skipped c', 'end']);
  assert.deepEqual(unknown, [['gone']]);
  f.write({ t: 'started', id: 'c' });
  follower.poll('x.jsonl', f.read, 4);
  assert.equal(calls.at(-1), 'end', 'nothing after end');
  assert.equal(follower.following, 0);
});

test('without a process check, a run with no new events for STALE_MS is ended; waiting tests are errored', () => {
  const { calls, follower, file } = harness(['a']);
  const f = file();
  f.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 1 });
  follower.poll('x.jsonl', f.read, 0);
  follower.tick(STALE_MS);
  assert.equal(calls.at(-1), 'enqueued a', 'not stale yet');
  follower.tick(STALE_MS + 1);
  assert.deepEqual(calls.slice(-2), ['errored a The agent run ended without a result for this test.', 'end']);
  assert.match(calls.at(-3)!, /^note The coding agent stopped reporting progress/);
  assert.equal(follower.done('x.jsonl'), true);
});

test('with a process check: a live server keeps a slow run open; a dead one ends it', () => {
  const { calls, follower, file } = harness(['a']);
  let up = true;
  (follower as unknown as { ports: { alive: (pid: number) => boolean } }).ports.alive = () => up;
  const f = file();
  f.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 42 });
  follower.poll('x.jsonl', f.read, 0);
  follower.tick(10 * STALE_MS);
  assert.equal(calls.at(-1), 'enqueued a', 'one slow test, server alive: still running');
  up = false;
  follower.tick(10 * STALE_MS + 1);
  assert.equal(calls.at(-1), 'end');
});

test('end: not cancelled → waiting tests errored; cancelled → skipped; truncated → left with a note; dispose ends open runs', () => {
  const cases: [ProgressEvent, string][] = [
    [{ t: 'end', cancelled: false }, 'errored b The agent run ended without a result for this test.'],
    [{ t: 'end', cancelled: true }, 'skipped b'],
    [{ t: 'end', cancelled: false, truncated: true }, 'note The progress file reached its size limit, so some results were not shown here; the run history has them all.'],
  ];
  for (const [end, expected] of cases) {
    const { calls, follower, file } = harness(['a', 'b']);
    const f = file();
    f.write({ t: 'plan', ids: ['a', 'b'], label: 'Run', pid: 1 }, { t: 'result', id: 'a', r: { state: 'passed' } }, end);
    follower.poll('x.jsonl', f.read, 0);
    assert.equal(calls.at(-2), expected, JSON.stringify(end));
    assert.equal(calls.at(-1), 'end');
  }
  const { calls, follower, file } = harness(['a']);
  const f = file();
  f.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 1 });
  follower.poll('x.jsonl', f.read, 0);
  follower.dispose();
  assert.deepEqual(calls.slice(-1), ['end'], 'closing the window ends the run, the waiting test left as it is');
});

test('a window opened mid-run replays from the start; ended or stale files found at startup are not shown', () => {
  const { calls, follower, file } = harness(['a']);
  const running = file();
  running.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 1 }, { t: 'started', id: 'a' });
  follower.poll('running.jsonl', running.read, 1000, { fromScan: true, mtimeMs: 900 });
  assert.deepEqual(calls, ['begin Run a', 'enqueued a', 'started a']);

  const done = file();
  done.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 1 }, { t: 'result', id: 'a', r: { state: 'passed' } }, { t: 'end', cancelled: false });
  follower.poll('done.jsonl', done.read, 1000, { fromScan: true, mtimeMs: 900 });
  const old = file();
  old.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 1 });
  follower.poll('old.jsonl', old.read, STALE_MS + 2000, { fromScan: true, mtimeMs: 1000 });
  assert.equal(calls.length, 3, calls.join(' | '));

  // A file found at startup whose writer process is gone (committed, copied, crashed) is not shown.
  const ghost = harness(['a']);
  (ghost.follower as unknown as { ports: { alive: (pid: number) => boolean } }).ports.alive = () => false;
  const planted = ghost.file();
  planted.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 99999 }, { t: 'result', id: 'a', r: { state: 'passed' } });
  ghost.follower.poll('planted.jsonl', planted.read, 1000, { fromScan: true, mtimeMs: 900 });
  assert.deepEqual(ghost.calls, []);

  // A run that starts and ends between two polls while the window watches is still shown.
  const fast = file();
  fast.write({ t: 'plan', ids: ['a'], label: 'Run', pid: 1 }, { t: 'result', id: 'a', r: { state: 'passed' } }, { t: 'end', cancelled: false });
  follower.poll('fast.jsonl', fast.read, 5000);
  assert.deepEqual(calls.slice(3), ['begin Run a', 'enqueued a', 'passed a', 'end']);
});
