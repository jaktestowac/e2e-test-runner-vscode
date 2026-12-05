import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runDir, runsRoot } from '../../../src/artifacts/runPaths.ts';
import type { LedgerRun } from '../../../src/history/ledger.ts';
import { LedgerStore } from '../../../src/history/ledgerStore.ts';
import { importableRuns, readRunFiles, runFilePath, writeRunFile } from '../../../src/history/runFiles.ts';
import { variantId } from '../../../src/model/ids.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-runfiles-'));
after(() => rmSync(root, { recursive: true, force: true }));

const mk = (id: string, at: string, source?: LedgerRun['source'], projectId = 'P'): LedgerRun => ({
  id,
  projectId,
  projectLabel: projectId,
  at,
  profileId: 'run',
  profileLabel: 'Run',
  cancelled: false,
  folders: [id],
  results: { [variantId(projectId, 'a')]: { label: 'a [wide]', verdict: 'failed', attempts: 1, folder: id } },
  ...(source ? { source } : {}),
});

class Memento {
  data = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    return this.data.get(key) as T | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

const A = '20261204T100000-aaaaaa';
const B = '20261204T110000-bbbbbb';
const C = '20261204T120000-cccccc';

test('run files round-trip, oldest first; foreign, malformed and non-run folders are skipped', () => {
  for (const id of [A, B, C]) mkdirSync(runDir(root, id), { recursive: true });
  writeRunFile(root, mk(B, '2026-12-04T11:00:00.000Z', 'agent'));
  writeRunFile(root, mk(A, '2026-12-04T10:00:00.000Z'));
  writeRunFile(root, mk(C, '2026-12-04T12:00:00.000Z', 'agent', 'OTHER'));
  mkdirSync(join(runsRoot(root), 'not-a-run'), { recursive: true });
  writeFileSync(join(runsRoot(root), 'not-a-run', 'run.json'), JSON.stringify(mk('not-a-run', '2026-12-04T09:00:00.000Z')));
  writeFileSync(join(runsRoot(root), '.lock'), '{}');
  const runs = readRunFiles(root, 'P');
  assert.deepEqual(runs.map((r) => [r.id, r.source]), [[A, undefined], [B, 'agent']]);
  writeFileSync(runFilePath(root, A), '{ broken');
  assert.deepEqual(readRunFiles(root, 'P').map((r) => r.id), [B]);
});

test('only unknown agent runs newer than the last clear are importable', () => {
  const files = [mk(A, '2026-12-04T10:00:00.000Z', 'agent'), mk(B, '2026-12-04T11:00:00.000Z', 'agent'), mk(C, '2026-12-04T12:00:00.000Z', 'vscode')];
  assert.deepEqual(importableRuns([], files, undefined).map((r) => r.id), [A, B]);
  assert.deepEqual(importableRuns([files[0]!], files, undefined).map((r) => r.id), [B]);
  assert.deepEqual(importableRuns([], files, '2026-12-04T10:30:00.000Z').map((r) => r.id), [B]);
});

test('LedgerStore remembers when history was cleared, per project and for all', async () => {
  const store = new LedgerStore(new Memento());
  await store.importRuns([mk(A, '2026-12-04T10:00:00.000Z', 'agent'), mk(B, '2026-12-04T11:00:00.000Z', 'agent', 'Q')]);
  assert.equal(store.runs().length, 2);
  assert.equal(store.clearedAt('P'), undefined);
  await store.clear('P');
  const p = store.clearedAt('P');
  assert.ok(p);
  assert.equal(store.clearedAt('Q'), undefined);
  assert.deepEqual(store.runs().map((r) => r.id), [B]);
  await store.clear();
  assert.ok(store.clearedAt('Q')! >= p!);
  assert.equal(store.runs().length, 0);
});

test('an invalid source is dropped when reading', () => {
  const raw = { ...mk(A, '2026-12-04T10:00:00.000Z'), source: 'robot' };
  mkdirSync(runDir(root, A), { recursive: true });
  writeFileSync(runFilePath(root, A), JSON.stringify(raw));
  assert.equal(readRunFiles(root, 'P').find((r) => r.id === A)?.source, undefined);
});
