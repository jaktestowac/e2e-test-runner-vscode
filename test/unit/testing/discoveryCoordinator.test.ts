import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DiscoveryCoordinator, type CoordinatorDeps, type ProjectState, type Timers } from '../../../src/testing/discoveryCoordinator.ts';
import type { TestVariant } from '../../../src/model/types.ts';

const variant = (title: string): TestVariant => ({ id: `p|v:${title}`, frameworkId: title, projectId: 'p', file: 'a.e2e.ts', titlePath: [title], target: 'wide', agent: 'default', kind: 'test', tags: [], disposition: 'run', sessions: [] });

class ManualTimers implements Timers {
  private next = 1;
  readonly queue = new Map<number, () => void>();
  setTimeout = (fn: () => void): unknown => {
    const id = this.next++;
    this.queue.set(id, fn);
    return id;
  };
  clearTimeout = (h: unknown): void => void this.queue.delete(h as number);
  flush(): void {
    const fns = [...this.queue.values()];
    this.queue.clear();
    for (const fn of fns) fn();
  }
}

interface Deferred {
  resolve: (v: TestVariant[]) => void;
  reject: (e: Error) => void;
  signal: AbortSignal;
}

function setup(over: Partial<CoordinatorDeps> = {}) {
  const calls: Deferred[] = [];
  const changes: ProjectState[] = [];
  const timers = new ManualTimers();
  let trusted = true;
  const coordinator = new DiscoveryCoordinator({
    discover: (_id, signal) => new Promise((resolve, reject) => calls.push({ resolve, reject, signal })),
    isTrusted: () => trusted,
    debounceMs: () => 500,
    onChange: (_id, s) => changes.push(s),
    timers,
    ...over,
  });
  return { coordinator, calls, changes, timers, setTrusted: (t: boolean) => (trusted = t) };
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('DiscoveryCoordinator', () => {
  test('a save storm coalesces into one listing', async () => {
    const { coordinator, calls, timers } = setup();
    for (let i = 0; i < 10; i++) coordinator.schedule(['p']);
    assert.equal(timers.queue.size, 1);
    timers.flush();
    assert.equal(calls.length, 1);
  });

  test('a successful listing publishes variants', async () => {
    const { coordinator, calls, changes } = setup();
    const done = coordinator.refreshNow('p');
    calls[0]!.resolve([variant('a')]);
    await done;
    assert.deepEqual(changes.at(-1), { variants: [variant('a')], stale: false, generation: 1, listed: true });
  });

  test('newest generation wins: the older listing is aborted and ignored', async () => {
    const { coordinator, calls, changes } = setup();
    const first = coordinator.refreshNow('p');
    const second = coordinator.refreshNow('p');
    assert.equal(calls[0]!.signal.aborted, true);
    calls[1]!.resolve([variant('new')]);
    await second;
    calls[0]!.resolve([variant('old')]); // a misbehaving discover that resolves after abort
    await first;
    assert.equal(changes.length, 1);
    assert.equal(changes[0]!.variants[0]!.frameworkId, 'new');
  });

  test('a failed listing keeps the last good tree marked stale, then recovers', async () => {
    const { coordinator, calls, changes } = setup();
    let p = coordinator.refreshNow('p');
    calls[0]!.resolve([variant('a')]);
    await p;
    p = coordinator.refreshNow('p');
    calls[1]!.reject(new Error('COLLECTION_ERROR: broken.e2e.ts'));
    await p;
    assert.deepEqual(changes.at(-1), { variants: [variant('a')], stale: true, error: 'COLLECTION_ERROR: broken.e2e.ts', generation: 2, listed: true });
    p = coordinator.refreshNow('p');
    calls[2]!.resolve([variant('a'), variant('b')]);
    await p;
    assert.equal(changes.at(-1)!.stale, false);
    assert.equal(changes.at(-1)!.error, undefined);
    assert.equal(changes.at(-1)!.variants.length, 2);
  });

  test('a first listing that fails is an error, not stale', async () => {
    const { coordinator, calls, changes } = setup();
    const p = coordinator.refreshNow('p');
    calls[0]!.reject(new Error('E2E_NOT_INSTALLED'));
    await p;
    assert.equal(changes[0]!.stale, false);
    assert.equal(changes[0]!.listed, false);
    assert.equal(changes[0]!.error, 'E2E_NOT_INSTALLED');
  });

  test('untrusted workspace: nothing is executed', async () => {
    const { coordinator, calls, setTrusted, timers } = setup();
    setTrusted(false);
    await coordinator.refreshNow('p');
    coordinator.schedule(['p']);
    timers.flush();
    await tick();
    assert.equal(calls.length, 0);
  });

  test('dispose aborts in-flight listings and drops their results', async () => {
    const { coordinator, calls, changes } = setup();
    const p = coordinator.refreshNow('p');
    coordinator.dispose();
    assert.equal(calls[0]!.signal.aborted, true);
    calls[0]!.resolve([variant('a')]);
    await p;
    assert.equal(changes.length, 0);
  });

  test('projects are independent', async () => {
    const { coordinator, calls, changes } = setup();
    const a = coordinator.refreshNow('a');
    const b = coordinator.refreshNow('b');
    assert.equal(calls[0]!.signal.aborted, false);
    calls[0]!.resolve([variant('a')]);
    calls[1]!.resolve([variant('b')]);
    await Promise.all([a, b]);
    assert.equal(changes.length, 2);
  });

  test('maxParallel: extra listings wait for a slot and start in order', async () => {
    const started: string[] = [];
    const { coordinator, calls } = setup({ maxParallel: () => 2, onListing: (id) => started.push(id) });
    const all = ['a', 'b', 'c', 'd'].map((id) => coordinator.refreshNow(id));
    await tick();
    assert.deepEqual(started, ['a', 'b', 'c', 'd']); // every project reports "listing" at once
    assert.equal(calls.length, 2); // only two discover calls run
    assert.equal(coordinator.isListing('d'), true); // a queued listing still counts as listing

    calls[0]!.reject(new Error('TIMEOUT')); // a failed listing frees its slot too
    await tick();
    assert.equal(calls.length, 3);
    assert.equal(coordinator.isListing('a'), false);
    assert.equal(coordinator.state('a')?.error, 'TIMEOUT');

    calls[1]!.resolve([variant('b')]);
    await tick();
    assert.equal(calls.length, 4);
    calls[2]!.resolve([variant('c')]);
    calls[3]!.resolve([variant('d')]);
    await Promise.all(all);
    assert.equal(coordinator.state('d')?.listed, true);
    assert.equal(coordinator.isListing('d'), false);

    // All slots are free again: two more start at once.
    void coordinator.refreshNow('a');
    void coordinator.refreshNow('b');
    await tick();
    assert.equal(calls.length, 6);
  });

  test('maxParallel: a listing superseded or forgotten while queued never runs and takes no slot', async () => {
    const { coordinator, calls, changes } = setup({ maxParallel: () => 1 });
    const a = coordinator.refreshNow('a');
    const b1 = coordinator.refreshNow('b'); // queued
    const b2 = coordinator.refreshNow('b'); // replaces b1 in the queue
    const c = coordinator.refreshNow('c'); // queued
    coordinator.forget('c');
    await Promise.all([b1, c]); // both return without a discover call
    assert.equal(calls.length, 1);

    calls[0]!.resolve([variant('a')]);
    await a;
    await tick();
    assert.equal(calls.length, 2); // only b2 took the freed slot
    calls[1]!.resolve([variant('b')]);
    await b2;
    assert.equal(changes.length, 2);
    assert.equal(coordinator.state('c'), undefined);

    void coordinator.refreshNow('d'); // the slot was released exactly once
    await tick();
    assert.equal(calls.length, 3);
  });

  test('seed: a stored listing shows until the first listing ends, and a failure marks it stale', async () => {
    const { coordinator, calls, changes } = setup();
    assert.equal(coordinator.seed('p', [variant('stored')]), true);
    assert.equal(changes.length, 0); // a seed is not a listing result
    assert.deepEqual(coordinator.state('p'), { variants: [variant('stored')], stale: false, generation: 0, listed: true });

    const first = coordinator.refreshNow('p');
    assert.equal(coordinator.state('p')?.variants[0]!.frameworkId, 'stored'); // still shown while listing
    calls[0]!.reject(new Error('TIMEOUT'));
    await first;
    assert.deepEqual(changes.at(-1), { variants: [variant('stored')], stale: true, error: 'TIMEOUT', generation: 1, listed: true });

    const second = coordinator.refreshNow('p');
    calls[1]!.resolve([variant('fresh')]);
    await second;
    assert.deepEqual(changes.at(-1), { variants: [variant('fresh')], stale: false, generation: 2, listed: true });
  });

  test('seed never replaces a state the project already has', async () => {
    const { coordinator, calls } = setup();
    const done = coordinator.refreshNow('p');
    assert.equal(coordinator.seed('p', [variant('stored')]), false); // listing in flight
    calls[0]!.resolve([variant('fresh')]);
    await done;
    assert.equal(coordinator.seed('p', [variant('stored')]), false);
    assert.equal(coordinator.state('p')?.variants[0]!.frameworkId, 'fresh');
  });

  test('isListing is true from the request until the result, also for a re-listing', async () => {
    const seen: boolean[] = [];
    const { coordinator, calls } = setup({ onListing: (id) => seen.push(coordinator.isListing(id)) });
    assert.equal(coordinator.isListing('p'), false);
    const first = coordinator.refreshNow('p');
    calls[0]!.resolve([variant('a')]);
    await first;
    assert.equal(coordinator.isListing('p'), false);
    const second = coordinator.refreshNow('p');
    assert.equal(coordinator.isListing('p'), true);
    calls[1]!.reject(new Error('boom'));
    await second;
    assert.equal(coordinator.isListing('p'), false);
    assert.deepEqual(seen, [true, true]);
  });
});
