import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { RunQueue, type Concurrency, type QueuedTask, type RunKind } from '../../../src/testing/runQueue.ts';

function controllable(projectId: string, kind: RunKind = 'run') {
  let finish!: () => void;
  const events: string[] = [];
  let started = false;
  const task: QueuedTask = {
    projectId,
    kind,
    start: () => {
      started = true;
      return new Promise<void>((r) => (finish = r));
    },
    onPosition: (p, b) => events.push(`${p}${b ? `:${b}` : ''}`),
  };
  return { task, finish: () => finish(), started: () => started, events };
}
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('RunQueue', () => {
  const make = (c: Concurrency) => new RunQueue(() => c);

  test('serial: a second project waits for the first', async () => {
    const q = make('serial');
    const a = controllable('A');
    const b = controllable('B');
    const pa = q.enqueue(a.task);
    const pb = q.enqueue(b.task);
    assert.ok(a.started() && !b.started());
    assert.deepEqual(b.events, ['1:run']);
    a.finish();
    await pa;
    await tick();
    assert.ok(b.started());
    b.finish();
    await pb;
  });

  test('perProject: different projects run in parallel, the same project never does', async () => {
    const q = make('perProject');
    const a1 = controllable('A');
    const a2 = controllable('A');
    const b = controllable('B');
    void q.enqueue(a1.task);
    void q.enqueue(a2.task);
    void q.enqueue(b.task);
    assert.ok(a1.started() && b.started() && !a2.started());
    a1.finish();
    await tick();
    await tick();
    assert.ok(a2.started());
  });

  test('debug lane does not block other projects even in serial mode', async () => {
    const q = make('serial');
    const debug = controllable('A', 'debug');
    const other = controllable('B');
    const same = controllable('A');
    void q.enqueue(debug.task);
    void q.enqueue(other.task);
    void q.enqueue(same.task);
    assert.ok(debug.started() && other.started());
    assert.ok(!same.started());
    assert.ok(same.events.includes('1:debug'), same.events.join());
  });

  test('a queued task cancelled before start never runs', async () => {
    const q = make('serial');
    const a = controllable('A');
    const b = controllable('B');
    void q.enqueue(a.task);
    const controller = new AbortController();
    const pb = q.enqueue(b.task, controller.signal);
    controller.abort();
    await pb;
    a.finish();
    await tick();
    await tick();
    assert.equal(b.started(), false);
    assert.equal(q.size, 0);
  });

  test('a failing task frees its lane', async () => {
    const q = make('serial');
    const failing: QueuedTask = { projectId: 'A', kind: 'run', start: () => Promise.reject(new Error('boom')) };
    const next = controllable('B');
    await assert.rejects(q.enqueue(failing), /boom/);
    void q.enqueue(next.task);
    assert.ok(next.started());
  });
});
