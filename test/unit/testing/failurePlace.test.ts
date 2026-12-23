// Where a failure is shown in the editor and how its text is laid out: the step's line from the report, the
// sure-match fallback for Windows reports (step source "unknown"), and message line breaks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';
import { findStepLine, layoutMessage, placeFromSource } from '../../../src/testing/failurePlace.ts';
import { mapRun } from '../../../src/testing/resultMapper.ts';

const outcomes = readFileSync(new URL('../../../fixture/project/tests/outcomes.e2e.ts', import.meta.url), 'utf8');
const failing = (name: string) => {
  const raw = readFileSync(new URL(`../../fixtures/contracts/0.26.1/${name}`, import.meta.url), 'utf8');
  const report = parseReport(raw, resolve('/p/.e2e/vscode-runs/r'));
  const id: string = JSON.parse(raw).run.results.find((r: any) => r.titlePath.at(-1) === 'fails on assertion').id;
  return { report, id, result: report.results.find((r) => r.frameworkId === id)! };
};

test('Linux report: the mapped result carries the failing step; a passed or flaky one carries none', () => {
  const { report, id } = failing('run-report-linux.json');
  const mapped = mapRun({ planned: report.results.map((r) => r.frameworkId), toVariant: (f) => f, report, cancelled: false }).byVariant;
  assert.deepEqual([mapped.get(id)!.failedAt?.file, mapped.get(id)!.failedAt?.line], ['tests/outcomes.e2e.ts', 12]);
  for (const r of mapped.values()) if (r.state === 'passed') assert.equal(r.failedAt, undefined);
});

test('Windows report: the step is named, and its line is found in the source: the same line Linux reports', () => {
  const { result } = failing('run-report.json');
  assert.equal(result.failedAt, undefined);
  assert.deepEqual(result.failedStep, { api: 'expect.toHaveText', label: 'locator("h1")' });
  // "passes" above it has the same matcher and locator: only the test's own body is searched.
  const place = placeFromSource('tests/outcomes.e2e.ts', 9, result.failedStep, () => outcomes);
  assert.deepEqual([place?.file, place?.line], ['tests/outcomes.e2e.ts', 12]);
  assert.equal(place?.column, failing('run-report-linux.json').result.failedAt?.column);
});

const body = (...lines: string[]): string => ["test('t', async ({ app, agent }) => {", ...lines.map((l) => `  ${l}`), '});', "test('u', async ({ agent }) => {", "  await agent.act('other');", '});'].join('\n');
const act = (label: string) => ({ api: 'agent.act', label });

test('a step is found only by a sure match', () => {
  const src = body("await app.open('/');", '// await agent.act("create new account");', 'await agent.act("create new account");', 'await agent.act("log out");');
  assert.deepEqual(findStepLine(src, 0, act('create new account')), { line: 4, column: 15 });
  assert.equal(findStepLine(src, 0, act('create new'))?.line, undefined, 'part of a goal is not the goal');
  assert.equal(findStepLine(src, 0, act('other')), undefined, 'a line of the next test');
  assert.equal(findStepLine(src, 0, { api: 'agent.assert', label: 'log out' }), undefined, 'another method');
  assert.equal(findStepLine(body("await agent.act('x');", "await agent.act('x');"), 0, act('x')), undefined, 'two candidates');
  assert.equal(findStepLine("test('t', async () => {\n  await agent.act('x');", 0, act('x')), undefined, 'the end of the test is not known');
  assert.equal(findStepLine(src, 99, act('log out')), undefined, 'the file changed');
  assert.equal(placeFromSource('a.ts', 0, act('x'), () => undefined), undefined, 'unreadable file');
});

test('a long message is broken after ";", then at spaces; nothing is lost', () => {
  const message = 'POLICY_DENIED: the agent does not offer model claude-opus-5-6; it offers default, opus, claude-opus-5-5, fable, sonnet, claude-sonnet-5-5, haiku, claude-haiku-5-5, and-another-model';
  const out = layoutMessage(message);
  assert.deepEqual(out.split('\n'), [
    'POLICY_DENIED: the agent does not offer model claude-opus-5-6;',
    'it offers default, opus, claude-opus-5-5, fable, sonnet, claude-sonnet-5-5, haiku, claude-haiku-5-5,',
    '  and-another-model',
  ]);
  assert.equal(out.replace(/\s+/g, ' '), message);
});

test('sentences go on their own lines; short lines, existing breaks and unbreakable text stay', () => {
  assert.equal(layoutMessage(`${'a'.repeat(60)} first. Then ${'b'.repeat(60)}`), `${'a'.repeat(60)} first.\nThen ${'b'.repeat(60)}`);
  const assertion = 'expect.toHaveText failed\nlocator: locator("h1")\n  expected: a; b. C';
  assert.equal(layoutMessage(assertion), assertion);
  const url = `https://example.com/${'x'.repeat(200)}`;
  assert.equal(layoutMessage(url), url);
});
