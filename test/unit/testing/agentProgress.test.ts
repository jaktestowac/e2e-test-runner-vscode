// Agent run progress files (VSF-050): event format, writer (cap, pruning, never throws), incremental reader
// (torn lines, a UTF-8 character split across reads, a replaced file), and an agent run that writes them.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { PROGRESS_CAP, ProgressTail, ProgressWriter, parseEvent, progressDir, type ProgressEvent } from '../../../src/testing/agentProgress.ts';
import { fakeE2e, makeProject, testNode } from '../agent/fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-progress-'));
after(() => rmSync(base, { recursive: true, force: true }));

test('events round-trip; unknown or malformed lines are ignored', () => {
  const events: ProgressEvent[] = [
    { t: 'plan', ids: ['p::a', 'p::b'], label: 'Run', pid: 7 },
    { t: 'started', id: 'p::a' },
    { t: 'result', id: 'p::a', r: { state: 'failed', message: 'boom', expected: '1', actual: '2', durationMs: 5 } },
    { t: 'result', id: 'p::b', r: { state: 'failed', message: 'boom', failedAt: { file: 'tests/a.e2e.ts', line: 12, column: 3 } } },
    { t: 'end', cancelled: false },
  ];
  for (const bad of [{ file: 'a.ts', line: 0 }, { file: 'a.ts', line: 1.5 }, { file: 7, line: 1 }, 'a.ts:1'])
    assert.deepEqual(parseEvent(JSON.stringify({ t: 'result', id: 'x', r: { state: 'failed', failedAt: bad } })), { t: 'result', id: 'x', r: { state: 'failed' } });
  for (const e of events) assert.deepEqual(parseEvent(JSON.stringify(e)), e);
  for (const bad of ['{', '[]', '{"t":"other"}', '{"t":"started"}', '{"t":"plan","ids":[1],"label":"x","pid":1}', '{"t":"result","id":"x","r":{}}', '{"t":"result","id":"x","r":{"state":"weird"}}']) assert.equal(parseEvent(bad), undefined, bad);
  // Only plain strings and numbers reach VS Code: an object shaped like a trusted MarkdownString is dropped.
  const planted = parseEvent(JSON.stringify({ t: 'result', id: 'x', r: { state: 'failed', message: { value: '[x](command:evil)', isTrusted: true }, expected: 1, durationMs: '5', extra: 'y' } }));
  assert.deepEqual(planted, { t: 'result', id: 'x', r: { state: 'failed' } });
  assert.equal((parseEvent(JSON.stringify({ t: 'result', id: 'x', r: { state: 'failed', message: 'm'.repeat(50_000) } })) as { r: { message: string } }).r.message.length, 20_000);
});

test('nothing is written before the plan: a refused run leaves no file', () => {
  const w = new ProgressWriter(join(base, 'refused'), 'k');
  w.write({ t: 'result', id: 'p::a', r: { state: 'skipped' } });
  w.write({ t: 'end', cancelled: false });
  assert.throws(() => readFileSync(w.path), /ENOENT/);
});

test('the tail reads only new complete lines, across a torn line and a split UTF-8 character', () => {
  const root = join(base, 'tail');
  const w = new ProgressWriter(root, 'k');
  const tail = new ProgressTail(w.path);
  assert.deepEqual(tail.read(), [], 'no file yet');
  w.write({ t: 'plan', ids: ['p::a'], label: 'Run', pid: 1 });
  w.write({ t: 'started', id: 'p::a' });
  assert.deepEqual(tail.read(), [{ t: 'plan', ids: ['p::a'], label: 'Run', pid: 1 }, { t: 'started', id: 'p::a' }]);
  assert.deepEqual(tail.read(), [], 'nothing new');
  const line = Buffer.from(`${JSON.stringify({ t: 'result', id: 'p::ą', r: { state: 'passed' } })}\n`, 'utf8');
  const split = line.indexOf(Buffer.from('ą', 'utf8')) + 1; // inside the two-byte character
  appendFileSync(w.path, line.subarray(0, split));
  assert.deepEqual(tail.read(), [], 'a torn line waits');
  appendFileSync(w.path, line.subarray(split));
  assert.deepEqual(tail.read(), [{ t: 'result', id: 'p::ą', r: { state: 'passed' } }]);
  writeFileSync(w.path, `${JSON.stringify({ t: 'end', cancelled: true })}\n`); // replaced, shorter
  assert.deepEqual(tail.read(), [{ t: 'end', cancelled: true }]);
});

test('the writer prunes day-old files, stops at the cap (but still writes end) and never throws', () => {
  const root = join(base, 'writer');
  const dir = progressDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'old.jsonl'), '');
  utimesSync(join(dir, 'old.jsonl'), new Date(Date.now() - 2 * 86_400_000), new Date(Date.now() - 2 * 86_400_000));
  writeFileSync(join(dir, 'recent.jsonl'), '');
  const w = new ProgressWriter(root, 'big');
  assert.deepEqual(readdirSync(dir).sort(), ['recent.jsonl'], 'old file removed, recent kept');
  w.write({ t: 'plan', ids: ['p::0'], label: 'Run', pid: 1 });
  // Two-byte characters: the cap counts bytes, not characters.
  const message = 'ż'.repeat(10_000);
  for (let i = 0; i < 400; i++) w.write({ t: 'result', id: `p::${i}`, r: { state: 'failed', message } });
  w.write({ t: 'end', cancelled: false });
  const bytes = readFileSync(w.path);
  assert.ok(bytes.length <= PROGRESS_CAP + 100, `${bytes.length} bytes`);
  assert.ok(bytes.toString('utf8').trimEnd().endsWith('{"t":"end","cancelled":false,"truncated":true}'), 'end is written past the cap and says results are missing');
  // The reader gets every line, including the end past the first read chunk, in one call.
  const events = new ProgressTail(w.path).read();
  assert.deepEqual(events.at(-1), { t: 'end', cancelled: false, truncated: true });

  const blocked = join(base, 'blocked');
  writeFileSync(blocked, 'a file where the runs folder should be');
  const broken = new ProgressWriter(blocked, 'k');
  assert.doesNotThrow(() => broken.write({ t: 'started', id: 'p::a' }));
});

test('an agent run writes plan, started, results and end; runs in VS Code write none', async () => {
  const root = join(base, 'agent');
  mkdirSync(root);
  makeProject(root);
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const items = (await tools.listTests({ limit: 500 })).items;
  const ids = items.filter((t) => ['passes', 'fails on assertion'].includes(t.titlePath.at(-1)!) && t.target === 'wide').map((t) => t.variantId);
  await tools.runTests({ selection: { variantIds: ids } });
  const files = readdirSync(progressDir(root));
  assert.equal(files.length, 1);
  const events = new ProgressTail(join(progressDir(root), files[0]!)).read();
  const plan = events.find((e) => e.t === 'plan');
  assert.ok(plan && plan.t === 'plan' && ids.every((id) => plan.ids.includes(id)));
  assert.deepEqual(events.at(-1), { t: 'end', cancelled: false });
  const results = new Map(events.flatMap((e) => (e.t === 'result' ? [[e.id, e.r.state] as const] : [])));
  assert.deepEqual(ids.map((id) => results.get(id)).sort(), ['failed', 'passed']);
  assert.ok(events.every((e) => e.t !== 'result' || !('artifacts' in e.r)), 'no artifact paths in the progress file');
  // VS Code runs (runHandler → runSession) never write progress: only the agent's ports do.
  for (const f of ['../../../src/testing/runHandler.ts', '../../../src/testing/runSession.ts']) assert.ok(!readFileSync(new URL(f, import.meta.url), 'utf8').includes('ProgressWriter'), f);
});
