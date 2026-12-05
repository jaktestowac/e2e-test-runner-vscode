import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { folderSize, refuseReason, removeOwnedRun } from '../../../src/artifacts/cleanup.ts';
import { HistoryStore, type MementoLike } from '../../../src/testing/historyStore.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-cleanup-'));
after(() => rmSync(root, { recursive: true, force: true }));
const runs = join(root, '.e2e', 'vscode-runs');
const runDir = (id: string): string => {
  const d = join(runs, id);
  mkdirSync(join(d, 'results'), { recursive: true });
  writeFileSync(join(d, 'report.json'), '{}');
  return d;
};

describe('removeOwnedRun', () => {
  test('removes a run folder created by the extension', () => {
    const d = runDir('20261204T120000-abcdef');
    assert.ok(folderSize(d) > 0);
    assert.deepEqual(removeOwnedRun(root, d), { removed: true });
    assert.equal(existsSync(d), false);
  });

  test('refuses anything else', () => {
    mkdirSync(join(root, '.e2e', 'cache'), { recursive: true });
    const cases: [string, RegExp][] = [
      [join(root, '.e2e', 'cache'), /not directly inside/],
      [join(root, '.e2e'), /not directly inside/],
      [root, /not directly inside/],
      [join(runs, '..', '..', 'src'), /not directly inside/],
      [join(runs, 'my-own-folder'), /not a run id/],
      [join(runs, '20261204T120000-000000', 'results'), /not directly inside/],
      [join(runs, '20261204T120001-000000'), /already gone/],
    ];
    for (const [dir, why] of cases) {
      assert.match(refuseReason(root, dir) ?? '', why, dir);
      assert.equal(removeOwnedRun(root, dir).removed, false, dir);
    }
    assert.ok(existsSync(join(root, '.e2e', 'cache')));
  });

  test('refuses a symlinked run folder', (t) => {
    const target = mkdtempSync(join(tmpdir(), 'e2e-target-'));
    const link = join(runs, '20261204T120002-aaaaaa');
    try {
      symlinkSync(target, link, 'junction');
    } catch {
      t.skip('symlinks not permitted here');
      return;
    }
    assert.equal(removeOwnedRun(root, link).removed, false);
    assert.ok(existsSync(target));
    rmSync(target, { recursive: true, force: true });
  });
});

describe('HistoryStore', () => {
  const memento = (): MementoLike => {
    const m = new Map<string, unknown>();
    return { get: <T>(k: string) => m.get(k) as T | undefined, update: async (k, v) => void m.set(k, v) };
  };

  test('keeps last run, newest evidence and owned runs', async () => {
    const s = new HistoryStore(memento());
    await s.setLastRun({ at: 'x', profileId: 'run', projects: {}, results: { a: 'failed' }, cancelled: false });
    await s.addEvidence('a', { runId: 'r1', outputDir: '/o', frameworkId: 'f', artifacts: [] });
    await s.addEvidence('a', { runId: 'r2', outputDir: '/o', frameworkId: 'f', artifacts: [] });
    await s.addOwnedRun({ projectRoot: '/p', runId: 'r1', dir: '/p/.e2e/vscode-runs/r1', at: '1' });
    await s.addOwnedRun({ projectRoot: '/p', runId: 'r2', dir: '/p/.e2e/vscode-runs/r2', at: '2' });
    assert.equal(s.lastRun()?.results['a'], 'failed');
    assert.equal(s.evidence('a')?.runId, 'r2');
    await s.forgetOwnedRuns(new Set(['r1']));
    assert.deepEqual(s.ownedRuns().map((r) => r.runId), ['r2']);
  });

  test('gitignore notice is remembered per project', async () => {
    const s = new HistoryStore(memento());
    assert.equal(s.ignoreNoticeShown('/p'), false);
    await s.markIgnoreNoticeShown('/p');
    assert.equal(s.ignoreNoticeShown('/p'), true);
    assert.equal(s.ignoreNoticeShown('/q'), false);
  });
});
