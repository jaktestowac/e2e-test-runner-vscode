// get_test_details (VSF-036) on the 0.26.1 listing fixture: setups and consumers (the panel's rule),
// skip reason, serial group, last result; unknown ids.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { latestResults, type LedgerRun } from '../../../src/history/ledger.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { getTestDetails } from '../../../src/agent/testDetails.ts';
import { AgentError } from '../../../src/agent/types.ts';
import { variantId } from '../../../src/model/ids.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-details-'));
after(() => rmSync(base, { recursive: true, force: true }));

test('setup and consumer, skip reason, serial group, last result; unknown id → UNKNOWN_VARIANT', async () => {
  const root = join(base, 'p');
  mkdirSync(root);
  makeProject(root);
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const items = (await tools.listTests({ includeSkipped: true, limit: 500 })).items;
  const pick = (title: string): string => items.find((t) => t.titlePath.at(-1) === title && t.target === 'wide')!.variantId;

  const consumer = await getTestDetails(tools, { variantId: pick('uses the saved session') });
  const listed = items.find((t) => t.variantId === consumer.variantId)!;
  assert.deepEqual([consumer.titlePath, consumer.tags, consumer.agent, consumer.file, consumer.target], [listed.titlePath, listed.tags, listed.agent, listed.file, 'wide']);
  assert.equal(consumer.titlePath.at(-1), 'uses the saved session');
  assert.equal(consumer.consumesSession, 'user');
  assert.deepEqual(consumer.needsSetups.map((s) => s.variantId), [pick('log in')]);
  assert.deepEqual(consumer.usedBy, []);

  const setup = await getTestDetails(tools, { variantId: pick('log in') });
  assert.equal(setup.kind, 'setup');
  assert.ok(setup.producesSessions.includes('user'));
  assert.ok(setup.usedBy.some((t) => t.variantId === pick('uses the saved session')));
  assert.ok(setup.usedBy.every((t) => t.label.includes('[wide]')), 'only consumers on the setup target');

  const skipped = await getTestDetails(tools, { variantId: pick('is skipped') });
  assert.deepEqual([skipped.disposition, skipped.reason], ['skip', 'fixture: intentional skip']);
  const pays = await getTestDetails(tools, { variantId: pick('pays') });
  assert.ok(pays.serialGroup?.includes('checkout'));
  assert.ok(pays.serialMates.length > 0, 'the serial group runs together');
  assert.ok(pays.serialMates.every((m) => m.variantId !== pays.variantId && m.label.includes('[wide]')));
  assert.deepEqual(consumer.serialMates, []);

  const failing = pick('fails on assertion');
  const before = await getTestDetails(tools, { variantId: failing });
  assert.deepEqual([before.lastVerdict, before.lastRunId, before.agentBacked], [undefined, undefined, 'unknown']);
  const runId = (await tools.runTests({ selection: { variantIds: [failing] } })).runs[0]!.runId;
  const after1 = await getTestDetails(tools, { variantId: failing });
  assert.deepEqual([after1.lastVerdict, after1.lastRunId, after1.agentBacked, after1.line], ['failed', runId, false, 10]);

  const projectId = items[0]!.projectId;
  const unknownVariant = (e: unknown): boolean => e instanceof AgentError && e.code === 'UNKNOWN_VARIANT' && /list_tests/.test((e as Error).message);
  await assert.rejects(getTestDetails(tools, { variantId: variantId(projectId, 'renamed') }), unknownVariant, 'known project, unlisted variant');
  await assert.rejects(getTestDetails(tools, { variantId: variantId('no-such-project' as typeof projectId, 'x') }), unknownVariant, 'no project owns the id');
});

test('a cancelled run\'s interrupted result does not become the last verdict (the CodeLens rule)', () => {
  const run = (id: string, at: string, verdict: 'failed' | 'interrupted', cancelled = false) => ({ id, at, results: { v: { label: 'v', verdict, attempts: 1, folder: id } }, ...(cancelled ? { cancelled } : {}) }) as unknown as LedgerRun;
  const last = latestResults([run('a', '2026-12-01T00:00:00Z', 'failed'), run('b', '2026-12-02T00:00:00Z', 'interrupted', true)]).get('v')!;
  assert.deepEqual([last.result.verdict, last.run.id], ['failed', 'a']);
});
