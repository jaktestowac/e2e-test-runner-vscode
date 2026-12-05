import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { failedSelection, lastSelection, planCleanup, trimEvidence, type OwnedRun, type RunRecord } from '../../../src/testing/runHistory.ts';

const record: RunRecord = {
  at: '2026-12-04T10:00:00Z',
  profileId: 'run',
  projects: { P: { include: ['P|v:a', 'P|v:b', 'P|v:c', 'P|v:d'], exclude: ['P|v:x'] } },
  results: { 'P|v:a': 'failed', 'P|v:b': 'passed', 'P|v:c': 'errored', 'P|v:d': 'failed', 'P|v:setup': 'passed' },
  cancelled: false,
};
const all = (): boolean => true;

describe('reruns', () => {
  test('rerun failed: only failed variants; errored ones are reported, not rerun', () => {
    const s = failedSelection(record, all);
    assert.deepEqual(s.byProject.get('P'), ['P|v:a', 'P|v:d']);
    assert.deepEqual(s.errored, ['P|v:c']);
    assert.deepEqual(s.unresolved, []);
  });

  test('rerun failed with nothing failed → empty selection (no process will start)', () => {
    const s = failedSelection({ ...record, results: { 'P|v:a': 'passed' } }, all);
    assert.equal(s.byProject.size, 0);
  });

  test('renamed or deleted tests are unresolved, never widened', () => {
    const s = failedSelection(record, (id) => id !== 'P|v:d');
    assert.deepEqual(s.byProject.get('P'), ['P|v:a']);
    assert.deepEqual(s.unresolved, ['P|v:d']);
  });

  test('rerun last: the same include set', () => {
    assert.deepEqual(lastSelection(record, all).byProject.get('P'), ['P|v:a', 'P|v:b', 'P|v:c', 'P|v:d']);
  });
});

describe('planCleanup', () => {
  const run = (root: string, id: string, at: string): OwnedRun => ({ projectRoot: root, runId: id, dir: `${root}/.e2e/vscode-runs/${id}`, at });
  const owned = [run('/a', 'a1', '2026-01-01'), run('/a', 'a2', '2026-01-02'), run('/a', 'a3', '2026-01-03'), run('/b', 'b1', '2026-01-01')];

  test('keeps the newest N per project', () => {
    assert.deepEqual(planCleanup(owned, 2, new Set()).map((r) => r.runId), ['a1']);
    assert.deepEqual(planCleanup(owned, 0, new Set()).map((r) => r.runId).sort(), ['a1', 'a2', 'a3', 'b1']);
  });

  test('never plans a protected run', () => {
    assert.deepEqual(planCleanup(owned, 1, new Set(['a1'])).map((r) => r.runId), ['a2']);
  });
});

test('trimEvidence keeps the newest entries', () => {
  const map = Object.fromEntries(['a', 'b', 'c'].map((k) => [k, { runId: k, outputDir: '', frameworkId: k, artifacts: [] }]));
  assert.deepEqual(Object.keys(trimEvidence(map, 2)), ['b', 'c']);
});
