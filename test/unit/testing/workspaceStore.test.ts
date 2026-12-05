import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { TestVariant } from '../../../src/model/types.ts';
import type { MementoLike } from '../../../src/testing/historyStore.ts';
import { WorkspaceStore } from '../../../src/testing/workspaceStore.ts';

const memento = (): MementoLike & { data: Map<string, unknown> } => {
  const data = new Map<string, unknown>();
  return {
    data,
    get: <T>(key: string) => data.get(key) as T | undefined,
    update: async (key, value) => void (value === undefined ? data.delete(key) : data.set(key, value)),
  };
};

const variant = (target: string): TestVariant => ({ target }) as unknown as TestVariant;

function setup(targets: string[] = ['wide', 'narrow', 'mobile']) {
  const m = memento();
  let changes = 0;
  const store = new WorkspaceStore(m, () => targets.map(variant), () => changes++);
  return { m, store, changes: () => changes };
}

describe('WorkspaceStore', () => {
  test('configs start enabled and toggle', async () => {
    const { store, changes } = setup();
    assert.equal(store.isEnabled('p1'), true);
    await store.setProjectEnabled('p1', false);
    assert.equal(store.isEnabled('p1'), false);
    assert.deepEqual(store.disabledProjects(), ['p1']);
    await store.setProjectEnabled('p1', true);
    assert.equal(store.isEnabled('p1'), true);
    assert.equal(changes(), 2);
  });

  test('all targets enabled is stored as undefined', async () => {
    const { store, m } = setup();
    await store.setTargets('p1', ['mobile', 'narrow', 'wide']);
    assert.equal(store.enabledTargets('p1'), undefined);
    assert.equal(m.data.size, 0);
    assert.deepEqual(store.effectiveTargets('p1'), ['mobile', 'narrow', 'wide']);
  });

  test('a subset is stored and unknown targets are dropped', async () => {
    const { store } = setup();
    await store.setTargets('p1', ['wide', 'gone']);
    assert.deepEqual(store.enabledTargets('p1'), ['wide']);
    assert.deepEqual(store.effectiveTargets('p1'), ['wide']);
  });

  test('the one-shot snapshot option round-trips', async () => {
    const { store } = setup();
    assert.equal(store.updateSnapshotsNextRun(), false);
    await store.setUpdateSnapshotsNextRun(true);
    assert.equal(store.updateSnapshotsNextRun(), true);
  });
});
