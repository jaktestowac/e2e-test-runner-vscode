import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { projectId, variantId } from '../../../src/model/ids.ts';
import type { TestVariant } from '../../../src/model/types.ts';
import type { MementoLike } from '../../../src/testing/historyStore.ts';
import { ListingCache, MAX_CACHED_VARIANTS } from '../../../src/testing/listingCache.ts';

const memento = (): MementoLike & { data: Map<string, unknown> } => {
  const data = new Map<string, unknown>();
  return {
    data,
    get: <T>(key: string) => data.get(key) as T | undefined,
    update: async (key, value) => void (value === undefined ? data.delete(key) : data.set(key, value)),
  };
};

const P = projectId('/ws/a', '/ws/a/e2e.config.ts');
const Q = projectId('/ws/b', '/ws/b/e2e.config.ts');
const variant = (project: string, title: string): TestVariant => ({ id: variantId(project, title), frameworkId: title, projectId: project, file: 'a.e2e.ts', titlePath: [title], target: 'wide', agent: 'default', kind: 'test', tags: [], disposition: 'run', sessions: [] });

describe('ListingCache', () => {
  test('a stored listing survives a JSON round trip (as workspace state does) and comes back per project', async () => {
    const m = memento();
    await new ListingCache(m, '1.0.0').set(P, [variant(P, 'a'), variant(P, 'b')]);
    for (const [k, v] of m.data) m.data.set(k, JSON.parse(JSON.stringify(v)));
    const cache = new ListingCache(m, '1.0.0');
    assert.deepEqual(cache.get(P), [variant(P, 'a'), variant(P, 'b')]);
    assert.equal(cache.get(Q), undefined);
  });

  test('an entry of another extension version is ignored', async () => {
    const m = memento();
    await new ListingCache(m, '1.0.0').set(P, [variant(P, 'a')]);
    assert.equal(new ListingCache(m, '1.0.1').get(P), undefined);
    assert.equal(new ListingCache(m, '1.0.0').get(P)?.length, 1);
  });

  test('an entry whose variants belong to another project is ignored', async () => {
    const m = memento();
    const cache = new ListingCache(m, '1.0.0');
    await cache.set(P, [variant(P, 'a'), variant(Q, 'b')]);
    assert.equal(cache.get(P), undefined);
  });

  test('damaged state is ignored, not thrown', () => {
    const m = memento();
    m.data.set(`listing:${P}`, { version: '1.0.0', variants: 'nope' });
    assert.equal(new ListingCache(m, '1.0.0').get(P), undefined);
    m.data.set(`listing:${P}`, { version: '1.0.0', variants: [null] });
    assert.equal(new ListingCache(m, '1.0.0').get(P), undefined);
  });

  test('a listing over the size limit is not stored and drops the older entry', async () => {
    const m = memento();
    const cache = new ListingCache(m, '1.0.0');
    await cache.set(P, [variant(P, 'a')]);
    await cache.set(P, Array.from({ length: MAX_CACHED_VARIANTS + 1 }, (_, i) => variant(P, `t${i}`)));
    assert.equal(cache.get(P), undefined);
    assert.equal(m.data.size, 0);
  });

  test('delete removes the entry', async () => {
    const m = memento();
    const cache = new ListingCache(m, '1.0.0');
    await cache.set(P, [variant(P, 'a')]);
    await cache.delete(P);
    assert.equal(m.data.size, 0);
  });
});
