// preflight_run (VSF-033): checks without running a test, taking a lock or (by default) loading the config.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { preflightRun } from '../../../src/agent/preflight.ts';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError } from '../../../src/agent/types.ts';
import { lockPath } from '../../../src/artifacts/runLock.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-preflight-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const GB = 4 * 1024 * 1024 * 1024;

async function setup(nodeResolvers = testNode) {
  const root = join(base, `p${n++}`);
  mkdirSync(root);
  makeProject(root);
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers });
  const projectId = (await tools.projects())[0]!.id;
  return { root, fake, tools, projectId };
}

const status = (r: Awaited<ReturnType<typeof preflightRun>>) => Object.fromEntries(r.checks.map((c) => [c.id, c.status]));

describe('preflight_run', () => {
  test('a healthy project passes every check; no e2e process, no lock, no doctor by default', async () => {
    const { root, fake, tools, projectId } = await setup();
    const r = await preflightRun(tools, { projectId }, async () =>GB);
    assert.deepEqual(status(r), { resolution: 'pass', node: 'pass', lock: 'pass', disk: 'pass' });
    assert.equal(r.ok, true);
    assert.equal(fake.runs.length + fake.lists.length + fake.doctors, 0);
    assert.equal(tools.inspectLock(root), undefined, 'no lock taken');
    assert.match(r.notes[0]!, /app URL is not checked/);
  });

  test('doctor: true adds the e2e doctor checks', async () => {
    const { fake, tools, projectId } = await setup();
    const r = await preflightRun(tools, { projectId, doctor: true }, async () =>GB);
    assert.equal(fake.doctors, 1);
    assert.equal(status(r)['doctor'], 'pass');
  });

  test('a run lock held by a live process fails; a stale one warns; low disk fails or warns', async () => {
    const { root, tools, projectId } = await setup();
    mkdirSync(join(root, '.e2e', 'vscode-runs'), { recursive: true });
    writeFileSync(lockPath(root), JSON.stringify({ owner: 'vscode', pid: process.ppid, runId: 'r1', at: '2026-12-06T10:00:00.000Z' }));
    let r = await preflightRun(tools, { projectId }, async () =>100 * 1024 * 1024);
    assert.deepEqual([status(r)['lock'], status(r)['disk'], r.ok], ['fail', 'fail', false]);
    assert.match(r.checks.find((c) => c.id === 'lock')!.message, /VS Code \(pid \d+\)/);
    writeFileSync(lockPath(root), JSON.stringify({ owner: 'agent', pid: 2_147_483_000, runId: 'r2', at: '2026-12-06T10:00:00.000Z' }));
    r = await preflightRun(tools, { projectId }, async () =>500 * 1024 * 1024);
    assert.deepEqual([status(r)['lock'], status(r)['disk'], r.ok], ['warn', 'warn', true]);
  });

  test("this server's own run: preflight fails the lock check and a second run_tests is RUN_LOCKED", async () => {
    const { fake, tools, projectId } = await setup();
    fake.runDelayMs = 3_000;
    const id = (await tools.listTests({ grep: 'passes', target: 'wide' })).items[0]!.variantId;
    const first = (await tools.runTests({ selection: { variantIds: [id] }, timeoutSec: 0.5 })).runs[0]!;
    assert.equal(first.status, 'running');
    const r = await preflightRun(tools, { projectId }, async () => GB);
    assert.equal(status(r)['lock'], 'fail');
    assert.match(r.checks.find((c) => c.id === 'lock')!.message, /this server is running/);
    await assert.rejects(tools.runTests({ selection: { variantIds: [id] } }), (e: unknown) => e instanceof AgentError && e.code === 'RUN_LOCKED');
    assert.equal(fake.runs.length, 1, 'the second run never started');
    tools.cancelRun({ runId: first.runId });
    await tools.waitForRun({ runId: first.runId, waitSec: 10 });
  });

  test('preflight keeps the cached listing (the next list_tests does not list again); the real statfs path answers', async () => {
    const { fake, tools, projectId } = await setup();
    await tools.listTests({});
    const lists = fake.lists.length;
    const r = await preflightRun(tools, { projectId });
    await tools.listTests({});
    assert.equal(fake.lists.length, lists, 'no new e2e list after preflight');
    assert.match(r.checks.find((c) => c.id === 'disk')!.message, /MB/);
  });

  test('a project that cannot resolve (no Node) fails resolution and node', async () => {
    const { tools, projectId } = await setup([]);
    const r = await preflightRun(tools, { projectId }, async () =>GB);
    assert.deepEqual([status(r)['resolution'], status(r)['node'], r.ok], ['fail', 'fail', false]);
    assert.ok(r.checks.find((c) => c.id === 'node')!.remedy);
  });
});
