// get_trace parser against e2e 0.26.1 trace.md fixtures (read before writing these expectations).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseTrace } from '../../../src/agent/traceOutline.ts';

const FIX = new URL('../../fixtures/traces/0.26.1/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, FIX), 'utf8');

describe('trace outline', () => {
  test('failed assertion: title, header with error, two steps with status and duration, other sections', () => {
    const t = parseTrace(read('failed-assertion.trace.md'));
    assert.equal(t.title, '✗ fails on assertion');
    assert.match(t.header, /^`tests\/outcomes\.e2e\.ts` · target `narrow` · failed · 6\.0s/);
    assert.match(t.header, /\*\*ASSERTION_FAILED\*\*/);
    assert.match(t.header, /observed: text "Fixture home"/);
    assert.match(t.header, /Look at: `tests\/outcomes\.e2e\.ts:10`$/);
    assert.deepEqual(
      t.steps.map((s) => [s.n, s.status, s.durationMs, s.details]),
      [
        [1, 'pass', 595, ['screen: 3 nodes at `/`']],
        [2, 'fail', 5000, ['expect gave up after 50 reads in 5.0s: text "Fixture home" (1 match) x50']],
      ],
    );
    assert.equal(t.steps[1]!.text, '`expect.toHaveText` `locator("h1")` (5.0s) — **ASSERTION_FAILED**');
    assert.deepEqual(t.sections.map((s) => s.heading), ['Screen at failure', 'Evidence']);
    assert.match(t.sections[0]!.text, /#n3 link "Log in" href="\/login"/);
    assert.match(t.sections[1]!.text, /e2e 0\.26\.1 · run `01a242c2/);
    assert.doesNotMatch(t.sections[1]!.text, /<sub>/);
  });

  test('flaky: one passing step; the header keeps the attempt note', () => {
    const t = parseTrace(read('flaky.trace.md'));
    assert.equal(t.title, '✗ is flaky');
    assert.deepEqual(t.steps.map((s) => [s.n, s.status, s.durationMs]), [[1, 'pass', 252]]);
    assert.match(t.header, /Passed after 1 failed attempt/);
  });

  test('a `##` line inside a fenced block is text, not a section; no Steps section means no steps', () => {
    const t = parseTrace('# x\n\n```text\n## not a heading\n```\n\n## Notes\n\n1. not a step\n');
    assert.equal(t.title, 'x');
    assert.match(t.header, /## not a heading/);
    assert.deepEqual(t.steps, []);
    assert.deepEqual(t.sections, [{ heading: 'Notes', text: '1. not a step' }]);
  });
});
