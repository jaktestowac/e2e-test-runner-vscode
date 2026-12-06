// Listing cache of the agent server (VSF-023): `e2e list` is spawned again only when a source file
// under the project changed, appeared or disappeared, after diagnose_project, or after a failed listing.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { sourceFingerprint } from '../../../src/agent/listingCache.ts';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { AgentService } from '../../../src/agent/service.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError } from '../../../src/agent/types.ts';
import { AdapterV026, type RunProcess } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-agent-cache-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

function setup() {
  const root = join(base, `p${n++}`);
  mkdirSync(join(root, 'tests'), { recursive: true });
  makeProject(root);
  writeFileSync(join(root, 'tests', 'a.spec.ts'), 'test a');
  const fake = fakeE2e();
  let failNext = false;
  const exec: RunProcess = async (cmd, opts) => {
    if (failNext && cmd.args.includes('list')) {
      failNext = false;
      fake.lists.push(['(failed)']);
      return { signal: null, stderr: 'boom', stdout: '', timedOut: false, truncated: false, durationMs: 1, exitCode: 2, aborted: false };
    }
    return fake.exec(cmd, opts);
  };
  const service = new AgentService({ root, adapters: [new AdapterV026(exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode });
  return { root, fake, service, failNextList: () => (failNext = true) };
}

describe('agent listing cache', () => {
  test('a second call with no file changed reuses the listing; plan_run and get_stats share it', async () => {
    const { fake, service } = setup();
    const first = await service.listTests({ limit: 500 });
    assert.equal(fake.lists.length, 1);
    await service.listTests({ grep: 'passes' });
    await service.planRun({ selection: { variantIds: [first.items[0]!.variantId] } });
    await service.getStats({});
    assert.equal(fake.lists.length, 1, 'no further e2e list');
  });

  test('a changed, added or removed test file, or a changed config, lists again', async () => {
    const { root, fake, service } = setup();
    await service.listTests();
    writeFileSync(join(root, 'tests', 'a.spec.ts'), 'test a changed');
    await service.listTests();
    assert.equal(fake.lists.length, 2, 'changed file');
    writeFileSync(join(root, 'tests', 'b.spec.ts'), 'test b');
    await service.listTests();
    assert.equal(fake.lists.length, 3, 'added file');
    unlinkSync(join(root, 'tests', 'b.spec.ts'));
    await service.listTests();
    assert.equal(fake.lists.length, 4, 'removed file');
    writeFileSync(join(root, 'e2e.config.ts'), 'export default {}');
    await service.listTests();
    assert.equal(fake.lists.length, 5, 'changed config');
    await service.listTests();
    assert.equal(fake.lists.length, 5);
  });

  test('an mtime-only change, a package.json change and a helper outside tests/ list again; run_tests checks too', async () => {
    const { root, fake, service } = setup();
    await service.listTests();
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(root, 'tests', 'a.spec.ts'), later, later);
    await service.listTests();
    assert.equal(fake.lists.length, 2, 'mtime only');
    writeFileSync(join(root, 'package.json'), '{"name":"x"}');
    await service.listTests();
    assert.equal(fake.lists.length, 3, 'package.json');
    mkdirSync(join(root, 'shared'));
    writeFileSync(join(root, 'shared', 'helper.ts'), 'export const x = 1');
    await service.listTests();
    assert.equal(fake.lists.length, 4, 'helper');
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist', 'bundle.js'), 'built');
    await service.listTests();
    assert.equal(fake.lists.length, 4, 'dist is skipped like project discovery does');

    // The run tools resolve selections through the same check.
    const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode });
    const id = (await tools.listTests({ grep: 'passes' })).items[0]!.variantId;
    const before = fake.lists.length;
    writeFileSync(join(root, 'tests', 'a.spec.ts'), 'test a, edited before the run');
    await tools.runTests({ selection: { variantIds: [id] } });
    assert.ok(fake.lists.length > before, 'run_tests listed again after the edit');
  });

  test('a failed listing is never cached', async () => {
    const { fake, service, failNextList } = setup();
    failNextList();
    await assert.rejects(service.listTests(), (e: unknown) => e instanceof AgentError && e.code === 'E2E_CLI_ERROR');
    await service.listTests();
    assert.equal(fake.lists.length, 2);
    await service.listTests();
    assert.equal(fake.lists.length, 2);
  });

  test('diagnose_project drops the cached listing', async () => {
    const { fake, service } = setup();
    const projectId = (await service.listProjects()).projects[0]!.projectId;
    await service.listTests();
    await service.diagnoseProject({ projectId });
    await service.listTests();
    assert.equal(fake.lists.length, 2);
  });

  test('the fingerprint skips node_modules and dot folders and gives up above the file limit', () => {
    const { root } = setup();
    const before = sourceFingerprint(root);
    writeFileSync(join(root, 'node_modules', 'e2e', 'x.js'), '1');
    mkdirSync(join(root, '.e2e'), { recursive: true });
    writeFileSync(join(root, '.e2e', 'run.json'), '{}');
    writeFileSync(join(root, 'tests', 'notes.md'), 'not source');
    assert.equal(sourceFingerprint(root), before);
    assert.equal(sourceFingerprint(root, 1), undefined);
  });
});
