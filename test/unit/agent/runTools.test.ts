// Agent run tools (ADR 0002 step 4): run_tests, rerun_failed, cancel_run through runSession, with
// the real AdapterV026 and a fake e2e process (fakeE2e.ts). Refusals must never start e2e.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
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
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode }, locks);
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
    const r = await tools.runTests({ selection: { variantIds: [pick('passes')] }, timeoutSec: 0.2 });
    const run = r.runs[0]!;
    assert.equal(run.status, 'running');
    assert.match(run.runId, /^\d{8}T\d{6}-[0-9a-f]{6}$/);
    assert.equal((await tools.getRun({ runId: run.runId })).status, 'running');
    assert.deepEqual(tools.cancelRun({ runId: run.runId }), { runId: run.runId, cancelled: true });
    // The run settles shortly after the abort; then it is stored and no longer active.
    for (let i = 0; i < 100 && tools.cancelRun({ runId: run.runId }).cancelled; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal((await tools.getRun({ runId: run.runId })).status, 'cancelled');
    assert.deepEqual(tools.cancelRun({ runId: 'nope' }), { runId: 'nope', cancelled: false, reason: 'not-running' });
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
