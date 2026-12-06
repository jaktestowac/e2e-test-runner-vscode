// VSF-042 through the agent: plan_run and the WIDENING_REQUIRED refusal say why no exact command exists
// and offer exact alternatives; an alternative's selection then runs without allowExtra.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError, type ProjectPlan } from '../../../src/agent/types.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-explain-'));
after(() => rmSync(base, { recursive: true, force: true }));

test('widened plan: why per strategy, exact alternatives; the refusal carries them; an alternative runs', async () => {
  const root = join(base, 'p');
  mkdirSync(root);
  makeProject(root);
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const items = (await tools.listTests({ limit: 500 })).items;
  const passes = items.find((t) => t.titlePath.at(-1) === 'passes' && t.target === 'wide')!;
  fake.greedyGrep = true;

  const plan = (await tools.planRun({ selection: { variantIds: [passes.variantId] } })).projects[0]!;
  assert.equal(plan.tier, 'widened');
  assert.deepEqual(plan.why!.map((w) => w.strategy), ['whole-project', 'whole-files', 'exact-tests', 'batch-by-target', 'batch-by-test']);
  assert.match(plan.why!.find((w) => w.strategy === 'exact-tests')!.reason, /would also run/);
  const alt = plan.alternatives!.find((a) => a.kind === 'files')!;
  assert.deepEqual([alt.tier, alt.dropCount, alt.addCount > 0, alt.adds.length <= 20], ['exact', 0, true, true]);
  assert.equal(alt.count, alt.selection.variantIds.length);

  const refusal = await tools.runTests({ selection: { variantIds: [passes.variantId] } }).then(
    () => undefined,
    (e: unknown) => e,
  );
  assert.ok(refusal instanceof AgentError && refusal.code === 'WIDENING_REQUIRED', String(refusal));
  assert.match((refusal as AgentError).message, /plan\.alternatives/);
  const refused = ((refusal as AgentError).data as { plan: ProjectPlan }).plan;
  assert.deepEqual(refused.alternatives!.map((a) => a.kind), plan.alternatives!.map((a) => a.kind));
  assert.equal(refused.tier, 'widened', "the session's own plan, not a second planning");
  assert.deepEqual(refused.why!.map((w) => w.strategy), plan.why!.map((w) => w.strategy));

  // The alternative runs exactly: no allowExtra needed.
  const ran = await tools.runTests({ selection: alt.selection });
  assert.equal(ran.runs.length, 1);
});

test('SELECTION_BLOCKED carries a blocked plan with its reason (only a setup selected)', async () => {
  const root = join(base, 'b');
  mkdirSync(root);
  makeProject(root);
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const setup = (await tools.listTests({ includeSkipped: true, limit: 500 })).items.find((t) => t.titlePath.at(-1) === 'log in')!;
  const e = await tools.runTests({ selection: { variantIds: [setup.variantId] } }).then(
    () => undefined,
    (x: unknown) => x,
  );
  assert.ok(e instanceof AgentError && e.code === 'SELECTION_BLOCKED', String(e));
  const blocked = ((e as AgentError).data as { plan: ProjectPlan }).plan;
  assert.deepEqual([blocked.tier, blocked.alternatives], ['blocked', []]);
  assert.match(blocked.reason!, /Setup tests run only/);
});

test('an exact plan has no why and no alternatives', async () => {
  const root = join(base, 'q');
  mkdirSync(root);
  makeProject(root);
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const passes = (await tools.listTests({ limit: 500 })).items.find((t) => t.titlePath.at(-1) === 'passes')!;
  const plan = (await tools.planRun({ selection: { variantIds: [passes.variantId] } })).projects[0]!;
  assert.equal(plan.tier, 'exact');
  assert.deepEqual([plan.why, plan.alternatives], [undefined, undefined]);
});
