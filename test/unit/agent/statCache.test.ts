// StatCache: one load while the file is unchanged, a new load after a change, failures and missing files
// never cached, concurrent loads shared, least recently used evicted. Plus the agent paths that used to
// parse the same report.json per cluster / per trace page, and concurrent listings.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { StatCache } from '../../../src/agent/statCache.ts';
import { triageRun } from '../../../src/agent/triage.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const dir = mkdtempSync(join(tmpdir(), 'e2e-statcache-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('loads once while unchanged; again after a change; failures and missing files are not kept', async () => {
  const file = join(dir, 'a.json');
  writeFileSync(file, '1');
  const cache = new StatCache<string>(4);
  let loads = 0;
  const load = async (): Promise<string> => `v${++loads}`;
  assert.equal(await cache.get(file, load), 'v1');
  assert.equal(await cache.get(file, load), 'v1');
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(await cache.get(file, load), 'v2', 'mtime changed');

  const bad = join(dir, 'bad.json');
  writeFileSync(bad, 'x');
  await assert.rejects(cache.get(bad, async () => Promise.reject(new Error('locked'))));
  assert.equal(await cache.get(bad, async () => 'ok'), 'ok', 'a failure is not cached');

  const gone = join(dir, 'gone.json');
  let missing = 0;
  await cache.get(gone, async () => `m${++missing}`);
  await cache.get(gone, async () => `m${++missing}`);
  assert.equal(missing, 2, 'a missing file is loaded each time (nothing to key on)');
});

test('concurrent loads share one promise; the least recently used entry goes first', async () => {
  const cache = new StatCache<number>(2);
  const files = ['p', 'q', 'r'].map((n) => {
    const f = join(dir, `${n}.json`);
    writeFileSync(f, n);
    return f;
  });
  let loads = 0;
  const load = async (): Promise<number> => ++loads;
  const [x, y] = await Promise.all([cache.get(files[0]!, load), cache.get(files[0]!, load)]);
  assert.deepEqual([x, y, loads], [1, 1, 1]);
  await cache.get(files[1]!, load); // 2
  await cache.get(files[0]!, load); // hit, p now most recent
  await cache.get(files[2]!, load); // 3, evicts q
  assert.equal(cache.size, 2);
  assert.equal(await cache.get(files[0]!, load), 1, 'p kept');
  assert.equal(await cache.get(files[1]!, load), 4, 'q was evicted and loads again');
});

test('agent: a run report is parsed once across triage, get_failure and trace pages; concurrent listings share one e2e list', async () => {
  const root = join(dir, 'proj');
  mkdirSync(root);
  makeProject(root);
  const fake = fakeE2e();
  const adapter = new AdapterV026(fake.exec, {});
  let reads = 0;
  const readReport = adapter.readReport.bind(adapter);
  adapter.readReport = (...a) => {
    reads++;
    return readReport(...a);
  };
  const tools = new AgentTools({ root, adapters: [adapter], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });

  const before = fake.lists.length;
  await Promise.all([tools.listTests({ limit: 5 }), tools.listTests({ limit: 5 }), tools.listTests({ limit: 5 })]);
  assert.equal(fake.lists.length - before, 1, 'one e2e list for three concurrent calls');

  const items = (await tools.listTests({ limit: 500 })).items;
  const failing = items.filter((t) => t.lastVerdict === undefined && /fails|times out/.test(t.titlePath.at(-1)!)).map((t) => t.variantId);
  const runId = (await tools.runTests({ selection: { variantIds: failing } })).runs[0]!.runId;
  const afterRun = reads;
  const triage = await triageRun(tools, { runId });
  assert.ok(triage.clusters.length >= 2, `several clusters: ${triage.clusters.length}`);
  for (const id of failing.slice(0, 3)) await tools.getFailure({ runId, variantId: id });
  await tools.getTrace({ runId, variantId: failing[0]!, fromStep: 1, maxSteps: 1 }).catch(() => undefined);
  await tools.getTrace({ runId, variantId: failing[0]!, fromStep: 2, maxSteps: 1 }).catch(() => undefined);
  assert.ok(afterRun >= 1, 'the run read its report');
  // Without the cache: once per triage call, once per cluster trace, once per get_failure, once per page.
  assert.equal(reads - afterRun, 0, `report read ${reads - afterRun} more times after the run`);
});
