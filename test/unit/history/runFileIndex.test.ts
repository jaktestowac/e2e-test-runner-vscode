// Run-file index (VSF-045): same result as readRunFiles; a run.json is parsed again only when its mtime
// or size changed; new and deleted runs are picked up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runDir } from '../../../src/artifacts/runPaths.ts';
import type { LedgerRun } from '../../../src/history/ledger.ts';
import { RunFileIndex } from '../../../src/history/runFileIndex.ts';
import { readRunFile, readRunFiles, runFilePath, writeRunFile } from '../../../src/history/runFiles.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-rfi-'));
after(() => rmSync(root, { recursive: true, force: true }));

const runAt = (i: number): LedgerRun => {
  const id = `20261201T10${String(Math.floor(i / 60)).padStart(2, '0')}${String(i % 60).padStart(2, '0')}-${String(i).padStart(6, '0')}`;
  return { id, projectId: 'p', projectLabel: 'p', at: `2026-12-01T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`, profileId: 'run', profileLabel: 'Run', cancelled: false, folders: [id], results: {}, source: 'agent' };
};

test('equals readRunFiles and parses each unchanged file once; picks up new, changed and deleted runs', () => {
  for (let i = 0; i < 200; i++) writeRunFile(root, runAt(i));
  // An alias folder (later invocation of a run) has no run.json; it is skipped like readRunFiles skips it.
  mkdirSync(runDir(root, '20261201T120000-ffffff'), { recursive: true });
  let parsed = 0;
  const index = new RunFileIndex((r, id, p) => {
    parsed++;
    return readRunFile(r, id, p);
  });
  assert.deepEqual(index.runs(root, 'p'), readRunFiles(root, 'p'));
  assert.equal(parsed, 200);
  index.runs(root, 'p');
  assert.equal(parsed, 200, 'a second call over 200 unchanged runs parses no file');

  const added = runAt(500);
  writeRunFile(root, added);
  const changed = { ...runAt(3), cancelled: true };
  writeRunFile(root, changed);
  const later = new Date(Date.now() + 60_000);
  utimesSync(runFilePath(root, changed.id), later, later);
  rmSync(runDir(root, runAt(7).id), { recursive: true });
  const runs = index.runs(root, 'p');
  assert.equal(parsed, 202, 'only the new and the changed file');
  assert.deepEqual(runs, readRunFiles(root, 'p'));
  assert.ok(runs.some((r) => r.id === added.id));
  assert.equal(runs.find((r) => r.id === changed.id)!.cancelled, true);
  assert.ok(!runs.some((r) => r.id === runAt(7).id));
});

test('a same-size rewrite is seen through its mtime; a failed read is retried; cached runs are frozen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-rfi2-'));
  try {
    const run = runAt(1);
    writeRunFile(dir, run);
    let fail = true;
    let parsed = 0;
    const index = new RunFileIndex((r, id, p) => {
      parsed++;
      if (fail) return undefined; // e.g. locked by antivirus for a moment
      return readRunFile(r, id, p);
    });
    assert.deepEqual(index.runs(dir, 'p'), []);
    fail = false;
    assert.equal(index.runs(dir, 'p').length, 1, 'read again on the next call, not remembered as missing');
    const before = parsed;
    // Same size (profile "run" → "abc"), only the content and mtime change.
    writeRunFile(dir, { ...run, profileId: 'abc' });
    const later = new Date(Date.now() + 120_000);
    utimesSync(runFilePath(dir, run.id), later, later);
    const again = index.runs(dir, 'p');
    assert.equal(parsed, before + 1);
    assert.equal(again[0]!.profileId, 'abc');
    assert.ok(Object.isFrozen(again[0]) && Object.isFrozen(again[0]!.results), 'shared cached runs are frozen');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a project without runs folder or of another id gives no runs', () => {
  const index = new RunFileIndex();
  assert.deepEqual(index.runs(join(root, 'nope'), 'p'), []);
  assert.deepEqual(index.runs(root, 'other'), []);
});
