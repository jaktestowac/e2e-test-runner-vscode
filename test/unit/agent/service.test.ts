// Agent service, read-only tools (ADR 0002 step 3): real AdapterV026 parsing the 0.26.1 contract
// fixtures; only the e2e process is faked (list output filtered like e2e's positionals/--grep/--target).
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { AgentService, resultUsage } from '../../../src/agent/service.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError } from '../../../src/agent/types.ts';
import { runDir } from '../../../src/artifacts/runPaths.ts';
import { ledgerLabel, ledgerResult, type LedgerRun } from '../../../src/history/ledger.ts';
import { writeRunFile } from '../../../src/history/runFiles.ts';
import { variantId } from '../../../src/model/ids.ts';
import type { TestVariant } from '../../../src/model/types.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';
import { REPORT_URL as REPORT, fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const fake = fakeE2e();
const fakeExec = fake.exec;
const root = mkdtempSync(join(tmpdir(), 'e2e-agent-'));
after(() => rmSync(root, { recursive: true, force: true }));
makeProject(root);
writeFileSync(join(root, '.vscode', 'settings.json'), '{\n  // JSONC\n  "e2eRunner.liveConfirmThreshold": 1,\n  "e2eRunner.costBudgetPerRun": 0.5,\n}\n');

const service = new AgentService({ root, adapters: [new AdapterV026(fakeExec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode });

let projectId = '';
let variants: TestVariant[] = [];
const find = (title: string, target = 'wide'): TestVariant => variants.find((v) => v.titlePath.at(-1) === title && v.target === target)!;

const RUN1 = '20261204T100000-aaaaaa';
const RUN2 = '20261204T110000-bbbbbb';

/** A stored run built like runSession builds it: ledger results from the parsed report fixture. */
function storeRun(id: string, at: string, verdictOverride?: Record<string, LedgerRun['results'][string]['verdict']>): LedgerRun {
  const dir = runDir(root, id);
  mkdirSync(dir, { recursive: true });
  copyFileSync(REPORT, join(dir, 'report.json'));
  const report = parseReport(readFileSync(REPORT, 'utf8'), dir);
  const results: LedgerRun['results'] = {};
  for (const r of report.results) {
    const v = variants.find((x) => x.frameworkId === r.frameworkId);
    if (!v) continue;
    const res = ledgerResult(ledgerLabel(v), v.file, id, r.verdict, r);
    results[v.id] = verdictOverride?.[v.id] ? { ...res, verdict: verdictOverride[v.id]! } : res;
  }
  const run: LedgerRun = { id, projectId, projectLabel: 'e2e.config.ts', at, profileId: 'run', profileLabel: 'Run', cancelled: false, folders: [id], results, source: 'vscode', usage: { modelCalls: 0, tokens: 0, upperBound: false } };
  writeRunFile(root, run);
  return run;
}

describe('agent service (read-only tools)', () => {
  before(async () => {
    const { projects } = await service.listProjects();
    projectId = projects[0]!.projectId;
    variants = (await new AdapterV026(fakeExec, {}).discover({ id: projectId, rootPath: root, configPath: join(root, 'e2e.config.ts'), e2eVersion: '0.26.1', cliEntry: '', nodeExecutable: process.execPath }, new AbortController().signal, 1000)).variants;
  });

  test('settings come from .vscode/settings.json (JSONC) with defaults for the rest', () => {
    const s = readAgentSettings(root);
    assert.equal(s.liveConfirmThreshold, 1);
    assert.equal(s.costBudgetPerRun, 0.5);
    assert.equal(s.discoveryTimeoutMs, 30_000);
    assert.equal(readAgentSettings(root, { costBudgetPerRun: 2 }).costBudgetPerRun, 2);
  });

  test('list_projects finds the project, its e2e version and status', async () => {
    const { projects } = await service.listProjects();
    assert.equal(projects.length, 1);
    assert.equal(projects[0]!.status, 'ok');
    assert.equal(projects[0]!.e2eVersion, '0.26.1');
    assert.equal(projects[0]!.config, join(root, 'e2e.config.ts'));
  });

  test('list_tests filters and pages; lines are 1-based; agent use is unknown without history', async () => {
    const page1 = await service.listTests({ file: 'tests/outcomes.e2e.ts', target: 'wide', limit: 3 });
    assert.equal(page1.items.length, 3);
    assert.ok(page1.total > 3);
    assert.equal(page1.nextCursor, '3');
    const page2 = await service.listTests({ file: 'tests/outcomes.e2e.ts', target: 'wide', limit: 3, cursor: page1.nextCursor! });
    assert.notDeepEqual(page2.items[0]!.variantId, page1.items[0]!.variantId);
    const passes = (await service.listTests({ grep: 'PASSES', target: 'wide' })).items;
    assert.deepEqual(passes.map((t) => [t.titlePath.at(-1), t.line, t.agentBacked]), [['passes', 5, 'unknown']]);
    const skippedHidden = (await service.listTests({ grep: 'is skipped' })).items;
    const skippedShown = (await service.listTests({ grep: 'is skipped', includeSkipped: true })).items;
    assert.ok(skippedShown.length >= skippedHidden.length);
  });

  test('plan_run: a single test is an exact plan with the equivalent CLI command', async () => {
    const v = find('fails on assertion');
    const r = await service.planRun({ selection: { variantIds: [v.id] } });
    const p = r.projects[0]!;
    assert.equal(p.tier, 'exact');
    assert.deepEqual(p.selected.map((s) => s.variantId), [v.id]);
    assert.deepEqual(p.requires, []);
    assert.equal(p.commands.length, 1);
    assert.match(p.commands[0]!, /^npx e2e run tests\/outcomes\.e2e\.ts:\d+ .*--config e2e\.config\.ts/);
  });

  test('plan_run: by file and line, both tests declared on that line are selected', async () => {
    const a = find('same line A');
    const r = await service.planRun({ selection: { projectId, files: [{ file: a.file, line: a.source!.line + 1 }], target: 'wide' } });
    assert.deepEqual(r.projects[0]!.selected.map((s) => s.label).sort(), ['same line A [wide]', 'same line B [wide]']);
  });

  test('plan_run: live above the threshold requires confirmLive (D5 counts every planned variant)', async () => {
    const ids = [find('passes').id, find('passes', 'narrow').id];
    const r = await service.planRun({ selection: { variantIds: ids }, profile: 'live' });
    assert.equal(r.profile, 'live');
    assert.equal(r.projects[0]!.plannedCount, 2);
    assert.deepEqual(r.projects[0]!.requires, ['confirmLive']);
  });

  test('bad input is an AgentError with a code', async () => {
    await assert.rejects(service.planRun({ selection: { variantIds: [variantId(projectId, 'nope')] } }), (e: unknown) => e instanceof AgentError && e.code === 'UNKNOWN_VARIANT');
    await assert.rejects(service.planRun({ selection: { projectId, files: [{ file: 'tests/none.e2e.ts' }] } }), (e: unknown) => e instanceof AgentError && e.code === 'UNKNOWN_VARIANT');
    await assert.rejects(service.planRun({ selection: { variantIds: [find('passes').id] }, profile: 'debug' as 'run' }), (e: unknown) => e instanceof AgentError && e.code === 'BAD_INPUT');
    await assert.rejects(service.getRun({ runId: 'nope' }), (e: unknown) => e instanceof AgentError && e.code === 'UNKNOWN_RUN');
    await assert.rejects(service.listTests({ projectId: 'p:nope' }), (e: unknown) => e instanceof AgentError && e.code === 'UNKNOWN_PROJECT');
  });

  test('get_run: latest stored run with summary, failures and their report messages', async () => {
    storeRun(RUN1, '2026-12-04T10:00:00.000Z');
    const r = await service.getRun({ verdicts: ['failed', 'timed-out'] });
    assert.equal(r.runId, RUN1);
    assert.equal(r.status, 'finished');
    assert.equal(r.summary.failed, 4);
    assert.deepEqual(r.results.items.map((x) => x.verdict).sort(), ['failed', 'failed', 'timed-out', 'timed-out']);
    const fail = r.failures.find((f) => f.verdict === 'failed')!;
    assert.ok(fail.error && fail.error.length > 0, 'no error message from the report');
  });

  test('get_failure: error details, history across runs and a rerun selection', async () => {
    const v = find('fails on assertion');
    storeRun(RUN2, '2026-12-04T11:00:00.000Z', { [v.id]: 'passed' });
    const d = await service.getFailure({ runId: RUN1, variantId: v.id });
    assert.equal(d.verdict, 'failed');
    assert.ok(d.error?.message);
    assert.deepEqual(d.history.map((h) => h.verdict), ['failed', 'passed']);
    assert.deepEqual(d.rerun, { selection: { variantIds: [v.id] } });
    assert.deepEqual(d.evidence.screenshots, []);
    // VSF-004 AC6: the MCP evidence shape stays as it was before the EvidenceHandler registry.
    const keys = Object.keys(d.evidence);
    assert.ok(keys.every((k) => ['testDir', 'trace', 'screenshots', 'logs', 'other'].includes(k)), keys.join());
    assert.ok(['screenshots', 'logs', 'other'].every((k) => keys.includes(k)), keys.join());
  });

  test('get_failure on a flaky result: every attempt with its error and evidence, the passing (last) one decides (VSF-037)', async (t) => {
    const v = find('is flaky');
    const run = '20261204T120000-cccccc';
    storeRun(run, '2026-12-04T12:00:00.000Z');
    t.after(() => rmSync(runDir(root, run), { recursive: true, force: true })); // later tests count the stored runs
    // The report links these files to attempt 1; evidence lists only files that exist in the run folder.
    const attemptDir = join(runDir(root, run), 'results', 'outcomes-is-flaky-3d877cf0537ed0bf', 'attempt-1');
    mkdirSync(join(attemptDir, 'screenshots'), { recursive: true });
    writeFileSync(join(attemptDir, 'screenshots', '001-failure.png'), 'png');
    writeFileSync(join(attemptDir, 'screen-at-failure.txt'), 'screen');
    const d = await service.getFailure({ runId: run, variantId: v.id });
    assert.equal(d.verdict, 'flaky');
    assert.equal(d.attempts, 2);
    const [first, second] = d.attemptList!;
    assert.deepEqual([first!.attempt, first!.status, first!.message], [1, 'failed', 'fixture: first attempt fails']);
    assert.deepEqual([second!.attempt, second!.status, second!.message, second!.evidence], [2, 'passed', undefined, []]);
    assert.ok(first!.evidence.some((p) => p.endsWith('001-failure.png')), first!.evidence.join());
    assert.ok(first!.evidence.every((p) => d.evidence.screenshots.includes(p) || d.evidence.logs.includes(p) || d.evidence.other.includes(p)), 'attempt evidence is a subset of the checked evidence');
    assert.equal(d.decidingAttempt, 2);
  });

  test('get_failure on a one-attempt failure: a one-item list, the last attempt decides, other fields unchanged (VSF-037)', async () => {
    const v = find('fails on assertion');
    const d = await service.getFailure({ runId: RUN1, variantId: v.id });
    assert.equal(d.attempts, 1);
    assert.equal(d.attemptList!.length, 1);
    assert.deepEqual([d.attemptList![0]!.status, d.decidingAttempt], ['failed', 1]);
    assert.equal(d.attemptList![0]!.message, d.error?.message);
    // AC3: only new optional fields are added (VSF-037 attempts, VSF-040 location); the rest keeps its names and types.
    const before = ['attempts', 'error', 'evidence', 'file', 'history', 'label', 'line', 'rerun', 'runId', 'traceTail', 'usage', 'variantId', 'verdict'];
    const extra = Object.keys(d).filter((k) => !before.includes(k));
    assert.deepEqual(extra.sort(), ['attemptList', 'decidingAttempt', 'declaration', 'location', 'notes']);
    // Windows capture: no step source, so the location is the declaration and a note says why (VSF-040).
    assert.deepEqual([d.location?.from, d.location?.line, d.declaration?.line], ['declaration', 10, 10]);
    assert.equal(typeof d.attempts, 'number');
  });

  test('usage of a result names its models, also when every step was replayed (VSF-061)', () => {
    const r = { label: 'x', verdict: 'failed' as const, attempts: 1, folder: RUN1 };
    assert.deepEqual(resultUsage({ ...r, modelCalls: 0, tokens: 0, models: ['p/m'] }), { modelCalls: 0, tokens: 0, upperBound: false, models: ['p/m'] });
    assert.deepEqual(resultUsage({ ...r, modelCalls: 2, tokens: 9, costUsd: 1, models: ['p/m'] }), { modelCalls: 2, tokens: 9, upperBound: false, costUsd: 1, models: ['p/m'] });
    assert.equal(resultUsage(r), undefined);
  });

  test('list_tests shows the last verdict and that no model was used', async () => {
    const t = (await service.listTests({ grep: 'fails on assertion', target: 'wide' })).items[0]!;
    assert.equal(t.lastVerdict, 'passed');
    assert.equal(t.agentBacked, false);
  });

  test('compare_runs and get_insights read the same stored runs', async () => {
    const c = await service.compareRuns({ baseRunId: RUN1, headRunId: RUN2 });
    assert.deepEqual(c.fixed.map((x) => x.label), ['fails on assertion [wide]']);
    assert.equal(c.costDeltaUsd, undefined);
    const ins = await service.getInsights({ projectId });
    assert.equal(ins.runs, 2);
    // Flaky = an e2e "flaky" verdict or two pass/fail flips (insights.ts); one flip is not enough.
    assert.deepEqual(ins.flaky.map((f) => [f.label, f.flakyCount]), [['is flaky [wide]', 2]]);
    assert.equal(ins.cost.totalKnownUsd, 0);
  });

  test('list_runs: newest first, paged, filtered by source', async () => {
    const all = await service.listRuns({ projectId });
    assert.deepEqual(all.items.map((r) => [r.runId, r.status, r.source]), [
      [RUN2, 'finished', 'vscode'],
      [RUN1, 'finished', 'vscode'],
    ]);
    assert.equal(all.items[1]!.summary.failed, 4);
    const first = await service.listRuns({ limit: 1 });
    assert.deepEqual([first.items[0]!.runId, first.nextCursor], [RUN2, '1']);
    assert.equal((await service.listRuns({ source: 'agent' })).total, 0);
  });

  test('get_trace: steps, paging and sections from the trace.md in the run folder', async () => {
    const v = find('fails on assertion');
    const dir = join(runDir(root, RUN1), 'results', `outcomes-fails-on-assertion-${v.frameworkId.slice(0, 16)}`);
    mkdirSync(dir, { recursive: true });
    copyFileSync(new URL('../../fixtures/traces/0.26.1/failed-assertion.trace.md', import.meta.url), join(dir, 'trace.md'));
    const t = await service.getTrace({ runId: RUN1, variantId: v.id });
    assert.equal(t.trace, join(dir, 'trace.md'));
    assert.deepEqual([t.stepsTotal, t.steps.length, t.nextStep], [2, 2, undefined]);
    const paged = await service.getTrace({ runId: RUN1, variantId: v.id, maxSteps: 1 });
    assert.deepEqual([paged.steps.map((s) => s.n), paged.nextStep], [[1], 2]);
    const problems = await service.getTrace({ runId: RUN1, variantId: v.id, onlyProblems: true, sections: ['screen at failure'] });
    assert.deepEqual(problems.steps.map((s) => [s.n, s.status]), [[2, 'fail']]);
    assert.deepEqual([problems.sections.map((s) => s.heading), problems.otherSections], [['Screen at failure'], ['Evidence']]);
    await assert.rejects(service.getTrace({ runId: RUN2, variantId: v.id }), (e: unknown) => e instanceof AgentError && e.code === 'NO_TRACE');
  });

  test('get_regressions: a test 5× slower than the median of 3 earlier runs; other tests have too little history', async () => {
    const v = find('passes');
    const at = (n: number): string => `2026-12-04T1${2 + n}:00:00.000Z`;
    [1000, 1100, 900, 5000].forEach((ms, n) => {
      const id = `20261204T1${2 + n}0000-cccccc`;
      const res = ledgerResult(ledgerLabel(v), v.file, id, 'passed', undefined);
      writeRunFile(root, { id, projectId, projectLabel: 'e2e.config.ts', at: at(n), profileId: 'run', profileLabel: 'Run', cancelled: false, folders: [id], results: { [v.id]: { ...res, durationMs: ms } }, source: 'agent' });
    });
    // window 4 = only these runs (RUN1/RUN2 also time this test, from the report).
    const r = await service.getRegressions({ projectId, window: 4 });
    assert.equal(r.runs, 6);
    assert.deepEqual(r.regressions.map((x) => [x.variantId, x.latestMs, x.medianMs, x.ratio, x.samples]), [[v.id, 5000, 1000, 5, 4]]);
    assert.deepEqual((await service.getRegressions({ projectId, window: 4, ratio: 6 })).regressions, []);
    assert.equal((await service.listRuns({ source: 'agent' })).total, 4);
  });

  test('diagnose_project: Node in use, no problems, and the doctor checks', async () => {
    const before = fake.doctors;
    const d = await service.diagnoseProject({ projectId });
    assert.equal(fake.doctors, before + 1);
    assert.deepEqual([d.status, d.e2eVersion, d.node?.source, d.problems], ['ok', '0.26.1', 'test', []]);
    assert.equal(d.doctor?.ok, true);
    assert.deepEqual(d.doctor?.checks.map((c) => [c.id, c.status]), [
      ['node', 'pass'],
      ['config', 'pass'],
      ['browser', 'pass'],
      ['browser', 'pass'],
      ['model', 'skip'],
    ]);
  });

  test('get_stats: counts match the listing; file breakdown only on request', async () => {
    const s = await service.getStats({ projectId });
    const p = s.projects[0]!;
    assert.equal(p.variants.total, variants.length);
    assert.equal(p.variants.run, variants.filter((v) => v.disposition === 'run').length);
    assert.deepEqual(Object.keys(p.targets), ['narrow', 'wide']);
    assert.ok(p.byTag && p.byFolder && p.byTopLevelDescribe);
    assert.equal(p.byFile, undefined);
    assert.deepEqual(s.totals.variants, variants.length);
    const files = (await service.getStats({ breakdowns: ['file'] })).projects[0]!;
    assert.ok(files.byFile?.['tests/outcomes.e2e.ts']);
    assert.equal(files.byTag, undefined);
  });
});
