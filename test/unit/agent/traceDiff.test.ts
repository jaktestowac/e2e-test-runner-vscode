// get_trace_diff (VSF-035): alignment by normalized step text, first difference with context, and the
// base choice: given, newest earlier pass with a trace, else an earlier failure with another error.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { alignSteps, differs, firstDifference, getTraceDiff, stepKey } from '../../../src/agent/traceDiff.ts';
import { AgentError, type TraceResult } from '../../../src/agent/types.ts';
import { runDir } from '../../../src/artifacts/runPaths.ts';
import { readRunFile, writeRunFile } from '../../../src/history/runFiles.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

type Step = TraceResult['steps'][number];
const s = (n: number, text: string, status: Step['status'] = 'pass', durationMs?: number): Step => ({ n, status, text, details: [], ...(durationMs !== undefined ? { durationMs } : {}) });

describe('alignSteps / differs', () => {
  test('same steps with other numbers align; added, missing, status and 3× slower are differences', () => {
    const base = [s(1, 'app.open / (595ms)', 'pass', 595), s(2, 'click "#buy-1842"', 'pass', 100), s(3, 'expect text', 'pass', 50)];
    const head = [s(1, 'app.open / (610ms)', 'pass', 610), s(2, 'wait for cookie banner', 'pass', 20), s(3, 'click "#buy-1907"', 'pass', 400), s(4, 'expect text', 'fail', 50)];
    const pairs = alignSteps(head, base);
    assert.deepEqual(pairs.map((p) => [p.head?.n, p.base?.n, differs(p)]), [
      [1, 1, undefined],
      [2, undefined, 'added'],
      [3, 2, 'slower'],
      [4, 3, 'status'],
    ]);
    assert.equal(differs({ base: base[0]! }), 'missing');
  });

  // Review cases (VSF-035): real e2e step text carries a duration and, when failing, a marker.
  test('the same step passing then failing aligns and is a status difference', () => {
    const passing = [s(1, '`app.open` `/` (595ms)', 'pass', 595), s(2, '`expect.toHaveText` `locator("h1")` (120ms)', 'pass', 120)];
    const failing = [s(1, '`app.open` `/` (1.2s)', 'pass', 1200), s(2, '`expect.toHaveText` `locator("h1")` (5.0s) — **ASSERTION_FAILED**', 'fail', 5000)];
    assert.equal(stepKey(failing[1]!.text), stepKey(passing[1]!.text));
    assert.deepEqual(firstDifference(alignSteps(failing, passing))!.kind, 'status');
  });

  test('different navigations stay different; a replaced step is one "changed" difference with both sides', () => {
    assert.notEqual(stepKey('`page.goto` `/orders/1`'), stepKey('`page.goto` `/users/22`'));
    assert.equal(stepKey('click `#row-18420`'), stepKey('click `#row-19071`'), 'long generated ids are replaced');
    const head = [s(1, 'open'), s(2, '`page.goto` `/users/22`'), s(3, 'done')];
    const base = [s(1, 'open'), s(2, '`page.goto` `/orders/1`'), s(3, 'done')];
    const d = firstDifference(alignSteps(head, base))!;
    assert.deepEqual([d.kind, d.pair.head?.n, d.pair.base?.n], ['changed', 2, 2]);
  });
});

const base = mkdtempSync(join(tmpdir(), 'e2e-tdiff-'));
after(() => rmSync(base, { recursive: true, force: true }));
const TRACE = readFileSync(new URL('../../fixtures/traces/0.26.1/failed-assertion.trace.md', import.meta.url), 'utf8');
const TEST_DIR = 'outcomes-fails-on-assertion-61ec727af7bebd70';

/** Two runs of the failing variant; the first is rewritten as needed for each case. */
async function twoRuns() {
  const root = join(base, `p${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(root);
  makeProject(root);
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  const projectId = (await tools.projects())[0]!.id;
  const id = (await tools.listTests({ grep: 'fails on assertion', target: 'wide' })).items[0]!.variantId;
  const r1 = (await tools.runTests({ selection: { variantIds: [id] } })).runs[0]!.runId;
  await new Promise((r) => setTimeout(r, 5));
  const r2 = (await tools.runTests({ selection: { variantIds: [id] } })).runs[0]!.runId;
  const trace = (runId: string, text: string): void => {
    const dir = join(runDir(root, runId), 'results', TEST_DIR);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'trace.md'), text);
  };
  const setVerdict = (runId: string, verdict: 'passed' | 'failed' | 'flaky'): void => {
    const run = readRunFile(root, runId, projectId)!;
    writeRunFile(root, { ...run, results: { ...run.results, [id]: { ...run.results[id]!, verdict } } });
  };
  return { root, tools, id, r1, r2, trace, setVerdict };
}

describe('get_trace_diff', () => {
  test('against the newest earlier pass: the failing step is the first difference, with context', async () => {
    const { tools, id, r1, r2, trace, setVerdict } = await twoRuns();
    trace(r2, TRACE);
    // A realistic passing trace: the step passed fast and carries no failure marker.
    const passing = TRACE.replace(/2\. ✗ (.*) \(5\.0s\) — \*\*ASSERTION_FAILED\*\*/, '2. ✓ $1 (120ms)');
    assert.notEqual(passing, TRACE, 'the fixture line was rewritten');
    trace(r1, passing);
    setVerdict(r1, 'passed');
    const d = await getTraceDiff(tools, { runId: r2, variantId: id });
    assert.deepEqual(d.base, { runId: r1, at: d.base.at, verdict: 'passed', kind: 'passed' });
    assert.equal(d.identical, false);
    assert.deepEqual([d.firstDifference!.kind, d.firstDifference!.head!.n, d.firstDifference!.base!.n], ['status', 2, 2]);
    assert.deepEqual(d.context.before.map((p) => [p.head?.n, p.base?.n]), [[1, 1]]);
  });

  test('no passing trace: an earlier failure with another error, labelled; same error only → NO_TRACE', async () => {
    const { root, tools, id, r1, r2, trace } = await twoRuns();
    trace(r2, TRACE);
    trace(r1, TRACE);
    await assert.rejects(getTraceDiff(tools, { runId: r2, variantId: id }), (e: unknown) => e instanceof AgentError && e.code === 'NO_TRACE');
    // Give the first run another error in its report: it becomes the base.
    const report = join(runDir(root, r1), 'report.json');
    writeFileSync(report, readFileSync(report, 'utf8').replaceAll('expect.toHaveText failed', 'navigation timed out'));
    const d = await getTraceDiff(tools, { runId: r2, variantId: id });
    assert.equal(d.base.kind, 'other-failure');
    assert.equal(d.identical, true);
    assert.match(d.notes.join(' '), /no earlier passing run has a trace/);
  });

  test('a flaky earlier run is its own kind of base, with a note', async () => {
    const { tools, id, r1, r2, trace, setVerdict } = await twoRuns();
    trace(r2, TRACE);
    trace(r1, TRACE);
    setVerdict(r1, 'flaky');
    const d = await getTraceDiff(tools, { runId: r2, variantId: id });
    assert.equal(d.base.kind, 'flaky');
    assert.match(d.notes.join(' '), /flaky run/);
    await assert.rejects(getTraceDiff(tools, { runId: r2, variantId: id, baseRunId: r2 }), (e: unknown) => e instanceof AgentError && e.code === 'BAD_INPUT');
  });

  test('baseRunId is used as given; a run without a trace is NO_TRACE', async () => {
    const { tools, id, r1, r2, trace } = await twoRuns();
    trace(r2, TRACE);
    await assert.rejects(getTraceDiff(tools, { runId: r2, variantId: id, baseRunId: r1 }), (e: unknown) => e instanceof AgentError && e.code === 'NO_TRACE' && /base run/.test((e as Error).message));
    trace(r1, TRACE);
    assert.equal((await getTraceDiff(tools, { runId: r2, variantId: id, baseRunId: r1 })).base.kind, 'given');
    await assert.rejects(getTraceDiff(tools, { runId: r1, variantId: id }), (e: unknown) => e instanceof AgentError && e.code === 'NO_TRACE' && /no earlier run/.test((e as Error).message));
  });
});
