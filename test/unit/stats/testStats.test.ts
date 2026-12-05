// Expectations computed from the captured listing (see STATS-01 acceptance criteria).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';
import { computeStats, toMarkdown, toText, totals } from '../../../src/stats/testStats.ts';

const variants = parseListOutput(readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8'), 'p');
const s = computeStats('fixture', variants);

describe('computeStats on the fixture listing', () => {
  test('counts', () => {
    assert.equal(s.tests, 19);
    assert.deepEqual(s.variants, { total: 40, test: 38, setup: 2, run: 38, skipped: 2, filtered: 0 });
    assert.equal(s.serialGroups, 1);
    assert.deepEqual(s.sessions, ['user']);
    assert.deepEqual(s.targets, { narrow: 20, wide: 20 });
    assert.deepEqual(s.agents, { default: 40 });
  });

  test('feature breakdowns count tests, not variants', () => {
    assert.deepEqual(s.byTag['smoke'], { tests: 3, variants: 6 });
    assert.equal(s.byTag['(none)']!.tests, 16);
    assert.deepEqual(s.byTopLevelDescribe, { '(none)': { tests: 16, variants: 32 }, checkout: { tests: 2, variants: 4 }, outer: { tests: 1, variants: 2 } });
    assert.equal(Object.keys(s.byFile).length, 7); // 8 files listed, one holds only the setup
    assert.deepEqual(Object.keys(s.byFolder), ['tests', 'tests/nested', 'tests/ünïcode dir']);
  });

  test('output is stably ordered and renders', () => {
    assert.deepEqual(Object.keys(s.byFile), [...Object.keys(s.byFile)].sort((a, b) => a.localeCompare(b)));
    assert.equal(JSON.stringify(computeStats('fixture', [...variants].reverse())), JSON.stringify(s));
    const md = toMarkdown([s], '2026-12-04T00:00:00Z');
    assert.match(md, /\*\*19 tests, 40 variants in 1 project\(s\); 2 variant\(s\) skipped\.\*\*/);
    assert.match(md, /\| smoke \| 3 \| 6 \|/);
    assert.match(toText([s]), /19 tests, 40 variants/);
    assert.deepEqual(totals([s, s]), { projects: 2, tests: 38, variants: 80, skipped: 4 });
  });

  test('an empty project', () => {
    const e = computeStats('empty', []);
    assert.equal(e.tests, 0);
    assert.deepEqual(e.byTag, {});
  });
});
