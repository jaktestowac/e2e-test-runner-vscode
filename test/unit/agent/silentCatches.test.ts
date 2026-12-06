// VSF-046: the two catches whose silence hid a cause now log it (once per folder or file).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { AgentService } from '../../../src/agent/service.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError } from '../../../src/agent/types.ts';
import { runDir } from '../../../src/artifacts/runPaths.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-catch-'));
after(() => rmSync(base, { recursive: true, force: true }));

test('a report that cannot be read is logged once with the reason, and still answers with no results', async () => {
  const root = join(base, 'p');
  mkdirSync(root);
  makeProject(root);
  const lines: string[] = [];
  // No Node resolver: the project cannot resolve, so its reports cannot be read.
  const service = new AgentService({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: [], log: (m) => lines.push(m) });
  const info = (await service.projects())[0]!;
  assert.equal((await service.reportResults(info, '20261201T100000-aaaaaa')).size, 0);
  await service.reportResults(info, '20261201T100000-aaaaaa');
  const logged = lines.filter((l) => l.includes('was not read'));
  assert.equal(logged.length, 1, 'once per folder');
  assert.match(logged[0]!, /run folder 20261201T100000-aaaaaa was not read: /);
});

test('a trace that cannot be read is logged once with the reason; get_trace still answers NO_TRACE', async () => {
  const root = join(base, 'q');
  mkdirSync(root);
  makeProject(root);
  const lines: string[] = [];
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0, log: (m) => lines.push(m) });
  const id = (await tools.listTests({ grep: 'fails on assertion', target: 'wide' })).items[0]!.variantId;
  const runId = (await tools.runTests({ selection: { variantIds: [id] } })).runs[0]!.runId;
  // A folder where trace.md should be: found as evidence, but not readable as a file.
  mkdirSync(join(runDir(root, runId), 'results', 'outcomes-fails-on-assertion-61ec727af7bebd70', 'trace.md'), { recursive: true });
  await assert.rejects(tools.getTrace({ runId, variantId: id }), (e: unknown) => e instanceof AgentError && e.code === 'NO_TRACE');
  await assert.rejects(tools.getTrace({ runId, variantId: id }));
  const logged = lines.filter((l) => /trace .*trace\.md was not read: /.test(l));
  assert.equal(logged.length, 1, lines.join('\n'));
});
