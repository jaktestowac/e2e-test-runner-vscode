import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContinuousTrigger } from '../../../src/testing/continuous.ts';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function gate() {
  const waiters: (() => void)[] = [];
  return { wait: () => new Promise<void>((r) => waiters.push(r)), release: () => waiters.shift()?.() };
}

test('a trigger starts a rerun', async () => {
  let runs = 0;
  const t = new ContinuousTrigger(async () => void runs++);
  t.trigger();
  await tick();
  assert.equal(runs, 1);
});

test('triggers during a rerun coalesce into exactly one more rerun', async () => {
  const g = gate();
  let runs = 0;
  const t = new ContinuousTrigger(async () => {
    runs++;
    await g.wait();
  });
  t.trigger();
  t.trigger();
  t.trigger();
  t.trigger();
  await tick();
  assert.equal(runs, 1);
  g.release();
  await tick();
  assert.equal(runs, 2);
  g.release();
  await tick();
  assert.equal(runs, 2);
  assert.equal(t.active, false);
});

test('stop() prevents pending and future reruns', async () => {
  const g = gate();
  let runs = 0;
  const t = new ContinuousTrigger(async () => {
    runs++;
    await g.wait();
  });
  t.trigger();
  t.trigger();
  t.stop();
  g.release();
  await tick();
  t.trigger();
  await tick();
  assert.equal(runs, 1);
});

test('a failing rerun is reported and does not end continuous mode', async () => {
  const errors: unknown[] = [];
  let runs = 0;
  const t = new ContinuousTrigger(async () => {
    runs++;
    if (runs === 1) throw new Error('boom');
  }, (e) => errors.push(e));
  t.trigger();
  await tick();
  t.trigger();
  await tick();
  assert.equal(runs, 2);
  assert.equal(errors.length, 1);
});
