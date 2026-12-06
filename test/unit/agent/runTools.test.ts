// Agent run tools (ADR 0002 step 4): run_tests, rerun_failed, cancel_run through runSession, with
// the real AdapterV026 and a fake e2e process (fakeE2e.ts). Refusals must never start e2e.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { AgentTools, DEFAULT_TIMEOUT_SEC, DEFAULT_WAIT_SEC, MAX_WAIT_SEC } from '../../../src/agent/runTools.ts';
import { ActiveRuns } from '../../../src/agent/liveRuns.ts';
import { variantId } from '../../../src/model/ids.ts';
import { getTestHistory } from '../../../src/agent/testHistoryQuery.ts';
import { triageRun } from '../../../src/agent/triage.ts';
import type { MappedResult } from '../../../src/testing/resultMapper.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError, type AgentErrorCode } from '../../../src/agent/types.ts';
import { RunLocks, lockPath } from '../../../src/artifacts/runLock.ts';
import { runDir } from '../../../src/artifacts/runPaths.ts';
import { writeRunFile } from '../../../src/history/runFiles.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-agent-run-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

async function setup(settings: Record<string, unknown> = {}, locks = new RunLocks('agent')) {
  const root = join(base, `p${n++}`);
  mkdirSync(root);
  makeProject(root, settings);
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 }, locks);
  const projectId = (await tools.listProjects()).projects[0]!.projectId;
  // Ids come from list_tests (one identity source), never rebuilt here.
  const items = (await tools.listTests({ includeSkipped: true, limit: 500 })).items;
  const pick = (title: string, target = 'wide'): string => items.find((t) => t.titlePath.at(-1) === title && t.target === target)!.variantId;
  return { root, fake, tools, projectId, pick };
}

const code = (c: AgentErrorCode) => (e: unknown) => e instanceof AgentError && e.code === c;

describe('agent run tools', () => {
  test('run_tests runs one test, returns its failure with the report message, writes run.json and frees the lock', async () => {
    const { root, fake, tools, pick } = await setup();
    const id = pick('fails on assertion');
    const progress: string[] = [];
    const r = await tools.runTests({ selection: { variantIds: [id] } }, (p) => progress.push(p.message));
    assert.equal(fake.runs.length, 1);
    assert.equal(r.runs.length, 1);
    const run = r.runs[0]!;
    assert.equal(run.status, 'finished');
    assert.equal(run.source, 'agent');
    assert.equal(run.summary.failed, 1);
    assert.equal(run.failures[0]!.variantId, id);
    assert.ok(run.failures[0]!.error);
    assert.equal(r.commands.length, 1);
    assert.ok(progress.some((m) => m.startsWith('failed ')));
    assert.ok(existsSync(join(runDir(root, run.runId), 'run.json')));
    assert.equal(existsSync(lockPath(root)), false);
    assert.equal((await tools.getRun({ runId: run.runId })).summary.failed, 1);
  });

  test('live above the threshold is refused with the plan until confirmLive is given', async () => {
    const { fake, tools, pick } = await setup({ 'e2eRunner.liveConfirmThreshold': 1 });
    const ids = [pick('passes'), pick('passes', 'narrow')];
    await assert.rejects(tools.runTests({ selection: { variantIds: ids }, profile: 'live' }), (e: unknown) => code('LIVE_CONFIRM_REQUIRED')(e) && (e as AgentError).data?.['plan'] !== undefined);
    assert.equal(fake.runs.length, 0);
    const r = await tools.runTests({ selection: { variantIds: ids }, profile: 'live', confirmLive: true });
    assert.equal(r.runs[0]!.summary.passed, 2);
    assert.ok(fake.runs[0]!.includes('--no-cache'));
    assert.ok(r.commands[0]!.includes('--no-cache'), 'the equivalent command carries the live profile flags');
  });

  test('the budget is a hard stop: maxCostUsd can lower it but not raise it', async () => {
    const { root, fake, tools, projectId, pick } = await setup({ 'e2eRunner.costBudgetPerRun': 0.5 });
    const id = pick('passes');
    const old = '20261201T100000-cccccc';
    mkdirSync(runDir(root, old), { recursive: true });
    writeRunFile(root, { id: old, projectId, projectLabel: 'p', at: '2026-12-01T10:00:00.000Z', profileId: 'live', profileLabel: 'Live', cancelled: false, folders: [old], results: { [id]: { label: 'passes [wide]', verdict: 'passed', attempts: 1, folder: old, modelCalls: 3, tokens: 100, costUsd: 1 } }, source: 'agent' });
    await assert.rejects(tools.runTests({ selection: { variantIds: [id] } }), code('OVER_BUDGET'));
    await assert.rejects(tools.runTests({ selection: { variantIds: [id] }, maxCostUsd: 5 }), code('OVER_BUDGET'));
    await assert.rejects(tools.runTests({ selection: { variantIds: [id] }, maxCostUsd: -1 }), code('BAD_INPUT'));
    assert.equal(fake.runs.length, 0);
  });

  test('RUN_LOCKED names the holder while VS Code runs the project; nothing starts', async () => {
    const { root, fake, tools, pick } = await setup({}, new RunLocks('agent', { alive: () => true }));
    const held = new RunLocks('vscode', { pid: 4242, alive: () => true }).tryAcquire(root, 'theirs');
    assert.ok(held.ok);
    await assert.rejects(tools.runTests({ selection: { variantIds: [pick('passes')] } }), (e: unknown) => code('RUN_LOCKED')(e) && /VS Code \(pid 4242\)/.test((e as Error).message));
    assert.equal(fake.runs.length, 0);
    if (held.ok) held.release();
  });

  test('a run longer than timeoutSec returns "running"; get_run shows it; cancel_run stops it', async () => {
    const { fake, tools, pick } = await setup();
    fake.runDelayMs = 5_000;
    // 0.5 s: long enough for planning and the lock under load, so e2e has named the run (no pending-N id).
    const r = await tools.runTests({ selection: { variantIds: [pick('passes')] }, timeoutSec: 0.5 });
    const run = r.runs[0]!;
    assert.equal(run.status, 'running');
    assert.match(run.runId, /^\d{8}T\d{6}-[0-9a-f]{6}$/);
    const live = await tools.getRun({ runId: run.runId });
    assert.equal(live.status, 'running');
    assert.deepEqual(live.results, { items: [], total: 0 }, 'no result mapped yet');
    assert.deepEqual(tools.cancelRun({ runId: run.runId }), { runId: run.runId, cancelled: true });
    // The run settles shortly after the abort; then it is stored and no longer active.
    assert.equal((await tools.waitForRun({ runId: run.runId, waitSec: 10 })).status, 'cancelled');
    assert.equal((await tools.getRun({ runId: run.runId })).status, 'cancelled');
    assert.deepEqual(tools.cancelRun({ runId: run.runId }), { runId: run.runId, cancelled: false, reason: 'not-running' });
    assert.deepEqual(tools.cancelRun({ runId: 'nope' }), { runId: 'nope', cancelled: false, reason: 'not-running' });
  });

  test('wait_for_run returns "running" with results so far after waitSec, then the finished result; it never starts or stops a run', async () => {
    const { fake, tools, pick } = await setup();
    fake.runDelayMs = 400;
    const id = pick('fails on assertion');
    // The tests set minRunWaitMs: 0 (production waits at least 1 s), so the call returns after ~50 ms.
    const r = await tools.runTests({ selection: { variantIds: [id] }, timeoutSec: 0.05 });
    const runId = r.runs[0]!.runId;
    assert.equal(r.runs[0]!.status, 'running');
    assert.match(r.runs[0]!.notes.join(' '), /wait_for_run/);
    const still = await tools.waitForRun({ runId, waitSec: 0.05 });
    assert.equal(still.status, 'running');
    const done = await tools.waitForRun({ runId, waitSec: 10 });
    assert.equal(done.status, 'finished');
    assert.equal(done.summary.failed, 1);
    assert.equal(done.failures[0]!.variantId, id);
    assert.equal(fake.runs.length, 1, 'waiting starts no process');
  });

  test('wait_for_run on a stored run answers at once; an unknown id is UNKNOWN_RUN; waitSec is capped at 55', async () => {
    const { tools, pick } = await setup();
    const run = (await tools.runTests({ selection: { variantIds: [pick('passes')] } })).runs[0]!;
    const t0 = Date.now();
    const stored = await tools.waitForRun({ runId: run.runId });
    assert.ok(Date.now() - t0 < 2_000);
    assert.equal(stored.status, 'finished');
    assert.equal(stored.runId, run.runId);
    await assert.rejects(tools.waitForRun({ runId: '20000101T000000-000000', waitSec: 1 }), code('UNKNOWN_RUN'));
    await assert.rejects(tools.waitForRun({ runId: run.runId, waitSec: 60 }), code('BAD_INPUT'));
    assert.ok(DEFAULT_TIMEOUT_SEC < 60 && DEFAULT_WAIT_SEC < 60 && MAX_WAIT_SEC < 60, 'below the MCP SDK client 60 s request timeout');
  });

  test('get_run on a running run pages its mapped results (verdict, label, file, line, duration); summary and verdicts filter match', async () => {
    // e2e maps results per invocation; the fixture plans every selection as one invocation, so the
    // results an earlier invocation would have mapped are added through the registry the test passes in.
    const running = new ActiveRuns();
    const root = join(base, `p${n++}`);
    mkdirSync(root);
    makeProject(root);
    const fake = fakeE2e();
    const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 }, new RunLocks('agent'), running);
    const add = (runId: string, id: string, r: MappedResult): void => void running.get(runId)!.results.set(id, r);
    const items = (await tools.listTests({ includeSkipped: true, limit: 500 })).items;
    const failing = items.find((t) => t.titlePath.at(-1) === 'fails on assertion' && t.target === 'wide')!;
    const passing = items.find((t) => t.titlePath.at(-1) === 'passes' && t.target === 'wide')!;
    fake.runDelayMs = 5_000;
    const runId = (await tools.runTests({ selection: { variantIds: [failing.variantId, passing.variantId] }, timeoutSec: 0.05 })).runs[0]!.runId;
    add(runId, failing.variantId, { state: 'failed', message: 'expected 1', durationMs: 120, artifacts: [] });
    add(runId, passing.variantId, { state: 'passed', durationMs: 80, artifacts: [] });

    const first = await tools.getRun({ runId, limit: 1 });
    assert.equal(first.status, 'running');
    assert.equal(first.results.total, 2);
    assert.equal(first.results.items.length, 1);
    assert.ok(first.results.nextCursor);
    assert.deepEqual({ passed: first.summary.passed, failed: first.summary.failed, total: first.summary.total }, { passed: 1, failed: 1, total: 2 });
    const failed = await tools.getRun({ runId, verdicts: ['failed'] });
    assert.deepEqual(failed.results.items, [{ variantId: failing.variantId, label: failing.label, file: failing.file, line: failing.line, verdict: 'failed', attempts: 1, durationMs: 120 }]);
    assert.equal(failed.failures[0]!.error, 'expected 1');
    const triage = await triageRun(tools, { runId });
    assert.equal(triage.status, 'running');
    assert.deepEqual(triage.clusters.map((c) => [c.count, c.variantIds]), [[1, [failing.variantId]]]);
    assert.match(triage.notes[0]!, /still going/);
    assert.equal((await triageRun(tools, {})).status, 'running', 'without runId, a run still going is "the latest run"');
    const waited = await tools.waitForRun({ runId, waitSec: 0.05 });
    assert.equal(waited.status, 'running');
    assert.equal(waited.summary.total, 2, 'wait_for_run returns the results so far');
    tools.cancelRun({ runId });
    assert.equal((await tools.waitForRun({ runId, waitSec: 10 })).status, 'cancelled');
  });

  test('selection by tags / grep: the variants list_tests shows for the same filters; nothing → NOTHING_TO_RUN with the filters (VSF-031)', async () => {
    const { fake, tools, projectId } = await setup();
    const listed = async (f: { tags?: string[]; grep?: string; target?: string }) => (await tools.listTests({ projectId, ...f, limit: 500 })).items.filter((t) => t.kind === 'test').map((t) => t.variantId).sort();
    const planned = async (f: { tags?: string[]; grep?: string; target?: string }) => (await tools.planRun({ selection: { projectId, ...f } })).projects[0]!;

    const smoke = await planned({ tags: ['smoke'], target: 'wide' });
    assert.deepEqual(smoke.selected.map((v) => v.variantId).sort(), await listed({ tags: ['smoke'], target: 'wide' }));
    assert.equal(smoke.selected.length, 3);
    assert.ok(smoke.commands.length > 0, 'the equivalent CLI command is shown');
    const checkout = await planned({ grep: 'CHECKOUT' });
    assert.deepEqual(checkout.selected.map((v) => v.variantId).sort(), await listed({ grep: 'CHECKOUT' }));
    assert.equal(checkout.selected.length, 4, 'two tests on two targets');
    const both = await planned({ tags: ['smoke'], grep: 'pays' });
    assert.equal(both.selected.length, 2);

    await assert.rejects(tools.planRun({ selection: { projectId, tags: ['no-such-tag'] } }), (e: unknown) => code('NOTHING_TO_RUN')(e) && JSON.stringify((e as AgentError).data).includes('no-such-tag'));
    // Tags match all (list_tests' rule): smoke + a tag no test has selects nothing (any-of would select 3 per target).
    await assert.rejects(tools.planRun({ selection: { projectId, tags: ['smoke', 'no-such-tag'] } }), code('NOTHING_TO_RUN'));
    assert.deepEqual(await listed({ tags: ['smoke', 'no-such-tag'] }), []);
    await assert.rejects(tools.planRun({ selection: { projectId } }), code('BAD_INPUT'));
    const r = await tools.runTests({ selection: { projectId, tags: ['smoke'], target: 'wide' } });
    assert.equal(r.runs[0]!.status, 'finished');
    assert.equal(fake.runs.length, 1);
    assert.ok(fake.runs[0]!.includes('wide'), 'run with the target of the filter');
  });

  test('triage_run groups the failures by cause, largest first; nothing dropped; flaky apart; a running run says so', async () => {
    const { tools, pick } = await setup();
    const ids = ['fails on assertion', 'times out'].flatMap((t) => [pick(t), pick(t, 'narrow')]).concat(pick('is flaky'), pick('passes'));
    const run = (await tools.runTests({ selection: { variantIds: ids } })).runs[0]!;
    const t = await triageRun(tools, { runId: run.runId });
    const s = run.summary;
    assert.equal(t.clusters.reduce((n, c) => n + c.count, 0), s.failed + s.errored, 'every failed, errored and timed-out result is in a cluster');
    const assertion = t.clusters.find((c) => c.code === 'ASSERTION_FAILED')!;
    assert.deepEqual(assertion.variantIds.sort(), [pick('fails on assertion'), pick('fails on assertion', 'narrow')].sort());
    assert.equal(assertion.message, 'expect.toHaveText failed\nlocator: locator("h1")\nexpected: text "Something else"');
    assert.match(assertion.representative.error!.message, /observed: text "Fixture home"/, 'the representative keeps the full error');
    assert.deepEqual(assertion.rerun, { selection: { variantIds: assertion.variantIds } });
    assert.ok(t.clusters.every((c, i) => i === 0 || c.count <= t.clusters[i - 1]!.count));
    assert.deepEqual(t.flaky.map((f) => f.variantId), s.flaky > 0 ? [pick('is flaky')] : []);
    assert.equal((await triageRun(tools, {})).runId, run.runId, 'default: the latest run');
    // Paged (VSF-044): one cluster per page here, the cursor gives the next.
    const p1 = await triageRun(tools, { runId: run.runId, limit: 1 });
    assert.deepEqual([p1.clusters.length, p1.totalClusters, p1.nextCursor], [1, t.clusters.length, '1']);
    const p2 = await triageRun(tools, { runId: run.runId, limit: 1, cursor: p1.nextCursor });
    assert.deepEqual(p2.clusters[0]!.message, t.clusters[1]!.message);
    const last = await triageRun(tools, { runId: run.runId, limit: 1, cursor: String(t.clusters.length - 1) });
    assert.deepEqual([last.clusters.length, last.nextCursor], [1, undefined], 'the last page has no cursor');
    const past = await triageRun(tools, { runId: run.runId, cursor: '99' });
    assert.deepEqual(past.clusters, []);
    assert.match(past.notes.join(' '), /cursor 99 is past the last/);
    await assert.rejects(triageRun(tools, { runId: run.runId, cursor: 'x' }), code('BAD_INPUT'));
  });

  test('triage_run lists at most 100 variant ids per cluster; count stays the full number', async () => {
    const running = new ActiveRuns();
    const root = join(base, `p${n++}`);
    mkdirSync(root);
    makeProject(root);
    const tools = new AgentTools({ root, adapters: [], settings: readAgentSettings(root), bridgePath: '', minRunWaitMs: 0 }, new RunLocks('agent'), running);
    const live = running.start('p', 'run', new Map());
    for (let i = 0; i < 150; i++) live.results.set(variantId('p', `t${i}`), { state: 'failed', message: 'same cause', artifacts: [] });
    const t = await triageRun(tools, { runId: live.key });
    assert.deepEqual([t.clusters[0]!.count, t.clusters[0]!.variantIds.length, t.clusters[0]!.variantIdsCapped, t.clusters[0]!.rerun.selection.variantIds.length], [150, 100, true, 100]);
  });

  test('get_test_history: stored results newest first, per-profile aggregates; listed but never run is empty; unknown id errors', async () => {
    const { root, tools, pick, projectId } = await setup();
    const id = pick('fails on assertion');
    const older = (await tools.runTests({ selection: { variantIds: [id] } })).runs[0]!;
    await new Promise((r) => setTimeout(r, 5));
    const newer = (await tools.runTests({ selection: { variantIds: [id] } })).runs[0]!;
    const h = await getTestHistory(tools, { variantId: id });
    assert.equal(h.projectId, projectId);
    assert.deepEqual(h.entries.map((x) => x.runId), [newer.runId, older.runId], 'newest first');
    assert.equal(h.byProfile['run']!.passRate, 0);
    assert.equal(h.entries[0]!.source, 'agent');
    const live = await getTestHistory(tools, { variantId: id, profile: 'live' });
    assert.deepEqual([live.entries, live.notes], [[], ['no stored result with profile live; 2 with other profiles']]);
    const never = await getTestHistory(tools, { variantId: pick('passes', 'narrow') });
    assert.deepEqual([never.entries, never.notes], [[], ['no stored result yet']]);
    // Ids of tests that do not exist, made with ids.ts (one identity source), never in the listing.
    await assert.rejects(getTestHistory(tools, { variantId: variantId(projectId, 'nope') }), code('UNKNOWN_VARIANT'));
    // A test deleted from the source but with stored results is known history, under any profile filter.
    const gone = variantId(projectId, 'deleted');
    const old = '20261101T100000-dddddd';
    mkdirSync(runDir(root, old), { recursive: true });
    writeRunFile(root, { id: old, projectId, projectLabel: 'p', at: '2026-11-01T10:00:00.000Z', profileId: 'run', profileLabel: 'Run', cancelled: false, folders: [old], results: { [gone]: { label: 'deleted [wide]', verdict: 'passed', attempts: 1, folder: old } }, source: 'agent' });
    assert.equal((await getTestHistory(tools, { variantId: gone })).entries.length, 1);
    assert.equal((await getTestHistory(tools, { variantId: gone, profile: 'live' })).entries.length, 0);
    await assert.rejects(getTestHistory(tools, { variantId: variantId('other', 'x') }), code('UNKNOWN_VARIANT'));
  });

  test('e2e output is kept in output.log (redacted) and get_run names it; a stored run without it still loads', async () => {
    const { root, fake, tools, pick } = await setup();
    fake.runOutput = { stderr: `running in ${root}\n`, stdout: 'stdout line\n' };
    const run = (await tools.runTests({ selection: { variantIds: [pick('passes')] } })).runs[0]!;
    const log = join(runDir(root, run.runId), 'output.log');
    assert.deepEqual(run.output, { logs: [log] });
    const text = readFileSync(log, 'utf8');
    assert.match(text, /running in <workspace0>/);
    assert.match(text, /stdout line/);
    assert.deepEqual((await tools.getRun({ runId: run.runId })).output, { logs: [log] });
    rmSync(log);
    assert.equal((await tools.getRun({ runId: run.runId })).output, undefined);
  });

  test('a run where e2e fails before any test returns the last lines of its output', async () => {
    const { fake, tools, pick } = await setup();
    fake.runWithoutReport = true;
    fake.runOutput = { stderr: 'Error: config failed to load\n', stdout: '    at load (e2e.config.ts:3)\n' };
    const run = (await tools.runTests({ selection: { variantIds: [pick('passes')] } })).runs[0]!;
    assert.equal(run.summary.errored, run.summary.total);
    assert.ok(run.output?.tail?.includes('Error: config failed to load'), JSON.stringify(run.output));
    assert.ok(run.output?.tail?.includes('    at load (e2e.config.ts:3)'), 'stdout is in the tail too');
    assert.equal(run.output?.logs.length, 1);
    assert.ok(run.notes.some((n) => n.startsWith('no test ran')));
  });

  test('rerun_failed reruns only the failed variants; with no failures no process starts', async () => {
    const { fake, tools, pick } = await setup();
    const first = await tools.runTests({ selection: { variantIds: [pick('fails on assertion'), pick('passes')] } });
    assert.equal(first.runs[0]!.summary.failed, 1);
    const before = fake.runs.length;
    const again = await tools.rerunFailed({ runId: first.runs[0]!.runId });
    assert.equal(fake.runs.length, before + 1);
    assert.deepEqual(again.runs[0]!.failures.map((f) => f.variantId), [pick('fails on assertion')]);
    assert.equal(again.runs[0]!.summary.total, 1);

    const green = await tools.runTests({ selection: { variantIds: [pick('passes')] } });
    const count = fake.runs.length;
    const none = await tools.rerunFailed({ runId: green.runs[0]!.runId });
    assert.deepEqual(none.runs, []);
    assert.match(none.notes[0]!, /nothing to rerun/);
    assert.equal(fake.runs.length, count);
  });
});
