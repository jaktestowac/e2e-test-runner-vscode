import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { RunLocks, lockPath, readHolder } from '../../../src/artifacts/runLock.ts';
import { runsRoot } from '../../../src/artifacts/runPaths.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-lock-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const project = (): string => {
  const p = join(base, `p${n++}`);
  mkdirSync(p);
  return p;
};
const alive = (pids: number[]) => (pid: number) => pids.includes(pid);

test('a second process is refused while the first holds the lock, then gets it after release', () => {
  const root = project();
  const ext = new RunLocks('vscode', { pid: 100, alive: alive([100, 200]) });
  const agent = new RunLocks('agent', { pid: 200, alive: alive([100, 200]) });
  const a = ext.tryAcquire(root, 'r1');
  assert.ok(a.ok);
  const b = agent.tryAcquire(root, 'r2');
  assert.equal(b.ok, false);
  assert.deepEqual(!b.ok && b.holder && { owner: b.holder.owner, pid: b.holder.pid, runId: b.holder.runId }, { owner: 'vscode', pid: 100, runId: 'r1' });
  if (a.ok) a.release();
  assert.equal(existsSync(lockPath(root)), false);
  assert.ok(agent.tryAcquire(root, 'r2').ok);
});

test('the same process shares the lock and frees it after the last release (D12 lanes)', () => {
  const root = project();
  const ext = new RunLocks('vscode', { pid: 100, alive: alive([100]) });
  const run = ext.tryAcquire(root, 'run');
  const debug = ext.tryAcquire(root, 'debug');
  assert.ok(run.ok && debug.ok);
  if (run.ok) run.release();
  assert.equal(existsSync(lockPath(root)), true);
  if (debug.ok) debug.release();
  assert.equal(existsSync(lockPath(root)), false);
});

test('a lock left by a dead process, or unreadable, is replaced', () => {
  const root = project();
  mkdirSync(runsRoot(root), { recursive: true });
  writeFileSync(lockPath(root), JSON.stringify({ owner: 'agent', pid: 999, runId: 'old', at: '2026-01-01T00:00:00Z' }));
  const ext = new RunLocks('vscode', { pid: 100, alive: alive([100]) });
  const r = ext.tryAcquire(root, 'new');
  assert.ok(r.ok);
  assert.equal(readHolder(lockPath(root))?.runId, 'new');
  if (r.ok) r.release();
  writeFileSync(lockPath(root), 'not json');
  assert.ok(ext.tryAcquire(root, 'again').ok);
});

test('release does not remove a lock another process took over', () => {
  const root = project();
  const ext = new RunLocks('vscode', { pid: 100, alive: alive([100]) });
  const r = ext.tryAcquire(root, 'mine');
  assert.ok(r.ok);
  writeFileSync(lockPath(root), JSON.stringify({ owner: 'agent', pid: 200, runId: 'theirs', at: '2026-01-01T00:00:00Z' }));
  if (r.ok) r.release();
  assert.equal(readHolder(lockPath(root))?.runId, 'theirs');
});

test('acquire waits for the holder, reports it once, and stops on abort', async () => {
  const root = project();
  const agent = new RunLocks('agent', { pid: 200, alive: alive([100, 200]) });
  const ext = new RunLocks('vscode', { pid: 100, alive: alive([100, 200]) });
  const held = agent.tryAcquire(root, 'a');
  assert.ok(held.ok);
  const waits: string[] = [];
  const pending = ext.acquire(root, 'e', new AbortController().signal, (h) => waits.push(h?.owner ?? '?'), 10);
  setTimeout(() => held.ok && held.release(), 40);
  const release = await pending;
  assert.ok(release);
  assert.deepEqual(waits, ['agent']);
  release!();

  const blocker = agent.tryAcquire(root, 'b');
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  assert.equal(await ext.acquire(root, 'x', ac.signal, undefined, 10), undefined);
  if (blocker.ok) blocker.release();
});
