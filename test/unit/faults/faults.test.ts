// Fault-injection suite (PRD M3 exit; QA-07, QA-15, QA-16 at unit level). Each case runs the real
// adapter + result mapper with an injected process/file fault and checks the invariant:
// no false pass, every planned test gets an explained state, nothing is attached to a guessed test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import type { ProjectContext } from '../../../src/model/types.ts';
import { AdapterV026, type ReadText, type RunProcess } from '../../../src/runner/adapters/v0_26/adapter.ts';
import type { ProcessResult } from '../../../src/runner/processSupervisor.ts';
import { mapRun } from '../../../src/testing/resultMapper.ts';
import { variantId } from '../../../src/model/ids.ts';

const project: ProjectContext = { id: 'p', rootPath: '/proj', configPath: '/proj/e2e.config.ts', e2eVersion: '0.26.1', cliEntry: '/proj/node_modules/e2e/dist/cli/bin.js', nodeExecutable: '/node' };
const report = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url), 'utf8');
const ids: string[] = JSON.parse(report).run.results.map((r: { id: string }) => r.id);
const planned = ids.slice(0, 4).map((fid) => variantId('p', fid));
const request = { selection: { files: [], greps: [] }, outputDir: '.e2e/vscode-runs/r', flags: [], bridgePath: '/b.mjs' };
const proc = (over: Partial<ProcessResult>): ProcessResult => ({ exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false, durationMs: 1, ...over });

async function scenario(exec: RunProcess, read: ReadText, cancelled = false) {
  const outcome = await new AdapterV026(exec, {}, read).run(project, request, { signal: new AbortController().signal });
  return mapRun({
    planned,
    toVariant: (fid) => variantId('p', fid),
    ...(outcome.report ? { report: outcome.report } : {}),
    ...(outcome.reportError ? { reportError: outcome.reportError } : {}),
    cancelled: cancelled || outcome.aborted,
  });
}

const states = (m: Awaited<ReturnType<typeof scenario>>): string[] => planned.map((id) => m.byVariant.get(id)!.state);
const noPass = (m: Awaited<ReturnType<typeof scenario>>): void => assert.ok(states(m).every((s) => s !== 'passed'), states(m).join());

describe('fault injection', () => {
  test('runner crash, no report → all errored with the exit code explained', async () => {
    const m = await scenario(async () => proc({ exitCode: 3, stderr: 'INTERNAL: boom' }), async () => undefined);
    assert.deepEqual(states(m), ['errored', 'errored', 'errored', 'errored']);
    assert.match(m.runMessages.join(), /exit code 3/);
  });

  test('truncated report → errored, never a pass', async () => {
    const m = await scenario(async () => proc({ exitCode: 1 }), async () => report.slice(0, report.length / 2));
    noPass(m);
    assert.match(m.runMessages.join(), /not JSON/);
  });

  test('unsupported report schema → errored', async () => {
    const m = await scenario(async () => proc({}), async () => report.replace('"report-1"', '"report-2"'));
    noPass(m);
    assert.match(m.runMessages.join(), /report-1/);
  });

  test('report from another run (no matching ids) → anomalies, planned tests errored', async () => {
    const other = JSON.parse(report);
    for (const r of other.run.results) r.id = r.id.split('').reverse().join('');
    const m = await scenario(async () => proc({}), async () => JSON.stringify(other));
    noPass(m);
    assert.equal(m.anomalies.length, other.run.results.length);
  });

  test('cancelled before a report was written → skipped, no error noise', async () => {
    const m = await scenario(async () => proc({ aborted: true, exitCode: 130 }), async () => undefined, true);
    assert.deepEqual(states(m), ['skipped', 'skipped', 'skipped', 'skipped']);
    assert.deepEqual(m.runMessages, []);
  });

  test('run-level MODEL_UNAVAILABLE with interrupted tests → errored with that message', async () => {
    const doc = JSON.parse(report);
    doc.run.status = 'error';
    doc.run.errors = [{ code: 'MODEL_UNAVAILABLE', message: 'agents.default has no model' }];
    for (const r of doc.run.results) if (r.status === 'passed') r.status = 'interrupted';
    const m = await scenario(async () => proc({ exitCode: 2 }), async () => JSON.stringify(doc));
    const interrupted = planned.filter((id) => m.byVariant.get(id)!.state === 'errored');
    assert.ok(interrupted.length > 0);
    assert.ok(interrupted.every((id) => m.byVariant.get(id)!.message === 'MODEL_UNAVAILABLE: agents.default has no model'));
  });

  test('e2e cannot start (spawn error) → adapter rejects, so the handler must explain it', async () => {
    const failing: RunProcess = async () => {
      throw Object.assign(new Error('spawn /node ENOENT'), { code: 'ENOENT' });
    };
    await assert.rejects(new AdapterV026(failing, {}, async () => undefined).run(project, request, { signal: new AbortController().signal }), /ENOENT/);
    // runHandler.runOrExplain turns this into reportError "e2e could not start: …"; the mapper then errors every planned test:
    const m = mapRun({ planned, toVariant: (fid) => variantId('p', fid), reportError: 'e2e could not start: spawn /node ENOENT', cancelled: false });
    assert.deepEqual(states(m), ['errored', 'errored', 'errored', 'errored']);
    assert.match(m.byVariant.get(planned[0]!)!.message!, /could not start/);
  });

  test('every planned test always gets exactly one state', async () => {
    const m = await scenario(async () => proc({ exitCode: 1 }), async () => report);
    assert.equal(m.byVariant.size, planned.length);
  });
});
