// compare_targets (VSF-038): one test across targets/agents in one run, the split line, the variants the
// run left out; input forms and their errors. Fake e2e with the 0.26.1 listing and report fixtures.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { compareTargets, parseLabel, splitLine } from '../../../src/agent/compareTargets.ts';
import type { AgentCore } from '../../../src/agent/core.ts';
import type { LedgerResult, LedgerRun } from '../../../src/history/ledger.ts';
import type { Verdict } from '../../../src/model/results.ts';
import type { ProjectId, VariantId } from '../../../src/model/types.ts';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError } from '../../../src/agent/types.ts';
import type { TestVariant } from '../../../src/model/types.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-targets-'));
after(() => rmSync(base, { recursive: true, force: true }));

const code = (c: string) => (e: unknown) => e instanceof AgentError && e.code === c;

test('a test across its targets in one run, the split, and the targets the run left out', async () => {
  const root = join(base, 'p');
  mkdirSync(root);
  makeProject(root);
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const items = (await tools.listTests({ includeSkipped: true, limit: 500 })).items;
  const of = (title: string) => items.filter((t) => t.titlePath.at(-1) === title);
  const failing = of('fails on assertion');
  assert.ok(failing.length >= 2, `fixture has the test on several targets: ${failing.map((t) => t.target).join()}`);
  const wide = failing.find((t) => t.target === 'wide')!;
  const runId = (await tools.runTests({ selection: { variantIds: [wide.variantId] } })).runs[0]!.runId;

  const r = await compareTargets(tools, { runId, variantId: wide.variantId });
  assert.deepEqual(r.titlePath, wide.titlePath);
  const ranIds = r.results.map((x) => x.variantId);
  const missingIds = r.notRun.map((x) => x.variantId);
  assert.deepEqual([...ranIds, ...missingIds].sort(), failing.map((t) => t.variantId).sort(), 'every variant of the test, ran or not');
  const row = r.results.find((x) => x.variantId === wide.variantId)!;
  assert.deepEqual([row.target, row.verdict], ['wide', 'failed']);
  assert.match(r.split, /fails on [^;]*wide/);
  assert.ok(row.error && row.error.length <= 200 + 40, row.error);
  assert.ok(r.notRun.length > 0 && r.runMissing !== undefined, `the run left a target out: ran ${ranIds.length}, split "${r.split}"`);
  for (const n of r.notRun) assert.ok(r.runMissing?.selection.variantIds.includes(n.variantId) === (n.disposition === 'run'), n.label);

  // Same answer by file and 1-based line.
  const byLine = await compareTargets(tools, { runId, file: wide.file!, line: wide.line! });
  assert.deepEqual(byLine.results.map((x) => x.variantId), ranIds);

  await assert.rejects(compareTargets(tools, { runId }), code('BAD_INPUT'));
  await assert.rejects(compareTargets(tools, { runId, variantId: wide.variantId, file: wide.file!, line: 1 }), code('BAD_INPUT'));
  await assert.rejects(compareTargets(tools, { runId, file: wide.file! }), code('BAD_INPUT'));
  await assert.rejects(compareTargets(tools, { runId, file: wide.file!, line: 99_999 }), code('UNKNOWN_VARIANT'));
  await assert.rejects(compareTargets(tools, { runId: 'nope', variantId: wide.variantId }), code('UNKNOWN_RUN'));
  const sameLine = items.find((t) => t.titlePath.at(-1) === 'same line A')!;
  await assert.rejects(compareTargets(tools, { runId, file: sameLine.file!, line: sameLine.line! }), (e: unknown) => code('BAD_INPUT')(e) && /same line A/.test((e as Error).message) && /same line B/.test((e as Error).message));
});

type Row = { target: string; agent: string; verdict: Verdict };
const row = (target: string, verdict: Verdict, agent = 'default'): Row => ({ target, agent, verdict });

test('split line: problems first, names by what differs (target, agent or both), not-run count', () => {
  assert.equal(splitLine([row('firefox', 'failed'), row('chromium', 'passed'), row('webkit', 'failed')]), 'fails on firefox, webkit; passes on chromium');
  assert.equal(splitLine([row('web', 'passed', 'a'), row('web', 'timed-out', 'b')]), 'times out on agent b; passes on agent a');
  assert.equal(splitLine([row('x', 'flaky', 'a'), row('y', 'passed', 'b')]), 'is flaky on x · a; passes on y · b');
  assert.equal(splitLine([row('x', 'passed'), row('y', 'passed')]), 'same verdict everywhere it ran: passes');
  assert.equal(splitLine([row('x', 'passed'), row('y', 'passed')], 2), 'same verdict everywhere it ran: passes (2 not run)');
  assert.equal(splitLine([row('x', 'failed'), row('x', 'failed'), row('y', 'passed')]), 'fails on x; passes on y', 'a repeated name is said once');
  assert.equal(splitLine([row('x', 'failed')]), 'only one variant ran: fails on x');
  assert.equal(splitLine([]), 'the run has no result for this test');
});

test('labels parse back to title, target and agent', () => {
  assert.deepEqual(parseLabel('a › b [wide]'), { title: 'a › b', target: 'wide', agent: 'default' });
  assert.deepEqual(parseLabel('a [x] b [wide · bot]'), { title: 'a [x] b', target: 'wide', agent: 'bot' });
});

// A core with one listed test on two targets and a stored run that also holds a target removed since and
// a long error: the run decides what ran, the listing adds what it left out.
function stubCore(): { core: AgentCore; reads: string[] } {
  const P = 'p1' as ProjectId;
  const variant = (target: string, line = 4): TestVariant => ({ id: `${P}::${target}`, frameworkId: target, file: 'tests/a.e2e.ts', titlePath: ['suite', 'logs in'], source: { file: 'tests/a.e2e.ts', line: line - 1, column: 0 }, target, agent: 'default', kind: 'test', tags: [], disposition: 'run', sessions: [] }) as unknown as TestVariant;
  const listed = [variant('chromium'), variant('webkit')];
  const result = (target: string, verdict: Verdict): LedgerResult => ({ label: `suite › logs in [${target}]`, file: 'tests/a.e2e.ts', verdict, attempts: 1, folder: 'f1', durationMs: 10 });
  const run = { id: 'r1', at: '2026-12-01T00:00:00Z', results: { [`${P}::chromium`]: result('chromium', 'passed'), [`${P}::firefox`]: result('firefox', 'failed') } } as unknown as LedgerRun;
  const reads: string[] = [];
  const core = {
    findRun: async (id: string) => {
      if (id !== 'r1') throw new AgentError('UNKNOWN_RUN', id);
      return { info: { id: P }, run, runs: [run] };
    },
    listedVariants: async () => listed,
    reportResults: async (_info: unknown, folder: string) => {
      reads.push(folder);
      return new Map([[`${P}::firefox`, { message: 'x'.repeat(500) }]]);
    },
  } as unknown as AgentCore;
  return { core, reads };
}

test('the run decides what ran: a removed target is kept as unlisted, a new one is not run; errors clipped', async () => {
  const { core, reads } = stubCore();
  const r = await compareTargets(core, { runId: 'r1', variantId: 'p1::chromium' as VariantId });
  assert.deepEqual(r.results.map((x) => [x.target, x.verdict, x.unlisted ?? false]), [['chromium', 'passed', false], ['firefox', 'failed', true]]);
  assert.equal(r.split, 'fails on firefox; passes on chromium (1 not run)');
  assert.deepEqual(r.notRun.map((x) => x.target), ['webkit']);
  assert.deepEqual(r.runMissing, { selection: { variantIds: ['p1::webkit'] } });
  const firefox = r.results.find((x) => x.target === 'firefox')!;
  assert.ok(firefox.error!.startsWith('x'.repeat(200)) && firefox.error!.includes('300 more characters'), 'error clipped at 200');
  assert.equal(r.results.find((x) => x.target === 'chromium')!.error, undefined);
  assert.deepEqual(reads, ['f1'], 'one report read, only for the failing row');

  // The id of the removed target (no longer listed) still names the test.
  const byStored = await compareTargets(core, { runId: 'r1', variantId: 'p1::firefox' as VariantId });
  assert.deepEqual([byStored.titlePath, byStored.results.length], [['suite', 'logs in'], 2]);
});
