import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CurrentProcessNodeResolver, resolveNode } from '../../../src/projects/nodeResolvers.ts';

test('the agent server falls back to the Node running it', async () => {
  const found = await new CurrentProcessNodeResolver().resolve();
  assert.deepEqual(found, { executable: process.execPath, version: process.version, source: 'the agent server' });
});

test('it is the last resort: earlier resolvers win', async () => {
  const first = { id: 'first', resolve: async () => ({ executable: '/x/node', version: 'v24.0.0', source: 'setting' }) };
  assert.equal((await resolveNode([first, new CurrentProcessNodeResolver()]))?.source, 'setting');
});
