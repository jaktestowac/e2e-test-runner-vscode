import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { RUN_ID, newRunId, runDir, runOutputDir, runsRoot } from '../../../src/artifacts/runPaths.ts';

describe('runPaths', () => {
  test('a new run id is one Clean Old Runs accepts', () => {
    const id = newRunId(new Date('2026-12-04T20:46:47.123Z'));
    assert.match(id, RUN_ID);
    assert.ok(id.startsWith('20261204T204647-'));
  });

  test('run ids differ within the same second', () => {
    const at = new Date('2026-12-04T20:46:47Z');
    assert.notEqual(newRunId(at), newRunId(at));
  });

  test('absolute and --output paths point at the same folder', () => {
    const root = join('/p', 'proj');
    assert.equal(runsRoot(root), join(root, '.e2e', 'vscode-runs'));
    assert.equal(runDir(root, 'r1'), join(root, '.e2e', 'vscode-runs', 'r1'));
    assert.equal(runOutputDir('r1'), '.e2e/vscode-runs/r1');
  });
});
