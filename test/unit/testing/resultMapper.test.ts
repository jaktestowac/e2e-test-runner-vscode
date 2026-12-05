import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';
import { mapRun } from '../../../src/testing/resultMapper.ts';

const raw = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url), 'utf8');
const report = parseReport(raw, resolve('/p/.e2e/vscode-runs/r'));
const titles = new Map<string, string>(JSON.parse(raw).run.results.map((r: any) => [r.id, `${r.targetId}:${r.titlePath.join(' > ')}`]));
const toVariant = (fid: string): string => `v:${titles.get(fid)}`;
const planned = report.results.map((r) => toVariant(r.frameworkId));

describe('mapRun', () => {
  const mapped = mapRun({ planned, toVariant, report, cancelled: false });
  const get = (t: string) => mapped.byVariant.get(`v:${t}`)!;

  test('native states follow the framework verdicts', () => {
    assert.equal(get('wide:passes').state, 'passed');
    assert.equal(get('wide:fails on assertion').state, 'failed');
    assert.equal(get('wide:times out').state, 'failed');
    assert.equal(get('wide:is skipped').state, 'skipped');
    assert.equal(get('wide:is flaky').state, 'passed');
  });

  test('failure carries message, expected, actual; timeout explains itself', () => {
    const f = get('wide:fails on assertion');
    assert.match(f.message!, /^ASSERTION_FAILED: expect\.toHaveText failed/);
    assert.equal(f.expected, 'text "Something else"');
    assert.equal(f.actual, 'text "Fixture home"');
    assert.match(get('wide:times out').message!, /^TEST_TIMEOUT/);
    assert.ok(f.artifacts.some((p) => p.endsWith('001-failure.png')));
  });

  test('flaky and skip reasons are noted', () => {
    assert.match(get('wide:is flaky').note!, /flaky.*failed → passed/);
    assert.equal(get('wide:is skipped').note, 'skipped: fixture: intentional skip');
  });

  test('a planned variant with no result is an error, or skipped when cancelled', () => {
    const extra = 'v:extra';
    assert.equal(mapRun({ planned: [extra], toVariant, report, cancelled: false }).byVariant.get(extra)?.state, 'errored');
    assert.equal(mapRun({ planned: [extra], toVariant, report, cancelled: true }).byVariant.get(extra)?.state, 'skipped');
  });

  test('results outside the plan are anomalies, never attached', () => {
    const m = mapRun({ planned: [planned[0]!], toVariant, report, cancelled: false });
    assert.equal(m.byVariant.size, 1);
    assert.equal(m.anomalies.length, 39);
  });

  test('missing report: everything planned is an error with the reason; no false pass', () => {
    const m = mapRun({ planned, toVariant, reportError: 'no report was written (exit code 3)', cancelled: false });
    assert.ok([...m.byVariant.values()].every((r) => r.state === 'errored'));
    assert.match(m.runMessages[0]!, /exit code 3/);
  });

  test('interrupted + run error (MODEL_UNAVAILABLE) is an error, not a cancellation', () => {
    const r = structuredClone(report);
    r.results[0]!.verdict = 'interrupted';
    r.runErrors = [{ code: 'MODEL_UNAVAILABLE', message: 'no model' }];
    const m = mapRun({ planned, toVariant, report: r, cancelled: false });
    const first = m.byVariant.get(toVariant(r.results[0]!.frameworkId))!;
    assert.equal(first.state, 'errored');
    assert.equal(first.message, 'MODEL_UNAVAILABLE: no model');
  });

  test('interrupted without a run error is skipped with an explanation', () => {
    const r = structuredClone(report);
    r.results[0]!.verdict = 'interrupted';
    const m = mapRun({ planned, toVariant, report: r, cancelled: true });
    assert.equal(m.byVariant.get(toVariant(r.results[0]!.frameworkId))!.state, 'skipped');
  });

  test('unknown verdict is an error, never a pass', () => {
    const r = structuredClone(report);
    r.results[0]!.verdict = 'unknown';
    assert.equal(mapRun({ planned, toVariant, report: r, cancelled: false }).byVariant.get(toVariant(r.results[0]!.frameworkId))!.state, 'errored');
  });
});
