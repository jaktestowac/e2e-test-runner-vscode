// Failure paths: thrown non-Errors, throwing callbacks, pre-cancelled work and resource leaks.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { insideDir } from '../../../src/runner/adapters/v0_26/reportContract.ts';
import { errorMessage } from '../../../src/model/errorMessage.ts';
import { isStrictlyInside } from '../../../src/model/paths.ts';
import { isSafeSelection } from '../../../src/model/selection.ts';
import type { TestVariant } from '../../../src/model/types.ts';
import { HistoryStore, type MementoLike } from '../../../src/testing/historyStore.ts';
import { planRun } from '../../../src/testing/selectionPlanner.ts';
import { WorkspaceStore } from '../../../src/testing/workspaceStore.ts';
import { defaultExec, LoginShellNodeResolver, PathNodeResolver, SettingNodeResolver } from '../../../src/projects/nodeResolvers.ts';
import { DiscoveryCoordinator } from '../../../src/testing/discoveryCoordinator.ts';
import { ResultDirWatcher, prefixIndex } from '../../../src/testing/progress.ts';
import { RunQueue, type QueuedTask } from '../../../src/testing/runQueue.ts';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
const variant = (frameworkId: string): TestVariant =>
  ({ id: `p|v:${frameworkId}`, frameworkId, projectId: 'p', file: 'a.e2e.ts', titlePath: [frameworkId], target: 'wide', agent: 'default', kind: 'test', tags: [], disposition: 'run', sessions: [] }) as TestVariant;

describe('errorMessage', () => {
  test('reads Errors, strings and message-bearing objects', () => {
    assert.equal(errorMessage(new Error('boom')), 'boom');
    assert.equal(errorMessage(new TypeError('')), 'TypeError');
    assert.equal(errorMessage('plain'), 'plain');
    assert.equal(errorMessage({ message: 'from object' }), 'from object');
  });

  test('never returns undefined or an empty string', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    for (const e of [undefined, null, '', {}, 42, circular, Symbol('s'), 10n]) {
      const text = errorMessage(e);
      assert.equal(typeof text, 'string');
      assert.ok(text.length > 0, `empty text for ${String(e)}`);
    }
  });
});

describe('RunQueue failure paths', () => {
  const task = (over: Partial<QueuedTask> = {}): QueuedTask & { starts: number } => {
    const t = { projectId: 'A', kind: 'run' as const, starts: 0, start: async () => void t.starts++, ...over };
    return t;
  };

  test('a task enqueued with an already aborted signal never starts', async () => {
    const q = new RunQueue(() => 'serial');
    const t = task();
    const ac = new AbortController();
    ac.abort();
    await q.enqueue(t, ac.signal);
    await tick();
    assert.equal(t.starts, 0);
    assert.equal(q.size, 0);
  });

  test('a start() that throws synchronously rejects that task and frees the lane', async () => {
    const q = new RunQueue(() => 'serial');
    const bad = task({
      start: () => {
        throw new Error('sync');
      },
    });
    const next = task();
    const pBad = q.enqueue(bad);
    const pNext = q.enqueue(next);
    await assert.rejects(pBad, /sync/);
    await pNext;
    await tick(); // the lane is released right after the task's promise settles
    assert.equal(next.starts, 1);
    assert.equal(q.size, 0);
  });

  test('a throwing onPosition listener does not break scheduling', async () => {
    const q = new RunQueue(() => 'serial');
    const t = task({
      onPosition: () => {
        throw new Error('listener');
      },
    });
    await q.enqueue(t);
    assert.equal(t.starts, 1);
  });

  test('the abort listener is removed once the task finished', async () => {
    const q = new RunQueue(() => 'serial');
    const ac = new AbortController();
    let added = 0;
    let removed = 0;
    const signal = ac.signal;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...args: Parameters<typeof add>) => (added++, add(...args))) as typeof signal.addEventListener;
    signal.removeEventListener = ((...args: Parameters<typeof remove>) => (removed++, remove(...args))) as typeof signal.removeEventListener;
    await q.enqueue(task(), signal);
    assert.equal(added, 1);
    assert.equal(removed, 1);
  });
});

describe('DiscoveryCoordinator failure paths', () => {
  const make = (discover: () => Promise<readonly TestVariant[]>, onChange: () => void, log: string[]) =>
    new DiscoveryCoordinator({ discover, isTrusted: () => true, debounceMs: () => 0, onChange, log: (m) => log.push(m) });

  test('a rejection that is not an Error still records an error (never a silent success)', async () => {
    const states: { error?: string }[] = [];
    const c = new DiscoveryCoordinator({
      discover: () => Promise.reject('CLI said no'),
      isTrusted: () => true,
      debounceMs: () => 0,
      onChange: (_id, s) => states.push(s),
    });
    await c.refreshNow('p');
    assert.equal(states.at(-1)?.error, 'CLI said no');
    const c2 = new DiscoveryCoordinator({ discover: () => Promise.reject(undefined), isTrusted: () => true, debounceMs: () => 0, onChange: (_id, s) => states.push(s) });
    await c2.refreshNow('p');
    assert.ok(states.at(-1)?.error, 'undefined rejection must still set an error');
  });

  test('a throwing onChange is logged, not an unhandled rejection', async () => {
    const log: string[] = [];
    const c = make(
      async () => [variant('a')],
      () => {
        throw new Error('render failed');
      },
      log,
    );
    await c.refreshNow('p');
    assert.equal(c.state('p')?.variants.length, 1);
    assert.ok(log.some((m) => m.includes('render failed')));
  });
});

describe('ResultDirWatcher failure paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-watch-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const id = 'a'.repeat(64);

  test('start() twice keeps one timer; stop() releases it', () => {
    const w = new ResultDirWatcher(join(root, 'none'), new Map(), () => {});
    const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    w.start(10_000);
    w.start(10_000);
    assert.equal(process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length, before + 1);
    w.stop();
    assert.equal(process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length, before);
  });

  test('a throwing onStarted does not stop the other variants from being reported', () => {
    const dir = join(root, 'results');
    const ids = [id, 'b'.repeat(64)];
    const vs = ids.map(variant);
    for (const v of vs) mkdirSync(join(dir, `a-test-wide-${v.frameworkId.slice(0, 16)}`), { recursive: true });
    const seen: string[] = [];
    const w = new ResultDirWatcher(dir, prefixIndex(vs), (v) => {
      seen.push(v.frameworkId);
      throw new Error('ended run');
    });
    assert.doesNotThrow(() => w.poll());
    assert.equal(seen.length, 2);
  });
});

describe('Node resolvers failure paths', () => {
  test('defaultExec resolves with status null for a program that does not exist', async () => {
    const r = await defaultExec(join(tmpdir(), 'definitely-missing-program-e2e'), [], 5_000);
    assert.deepEqual(r, { status: null, stdout: '' });
  });

  test('defaultExec returns the exit code and output of a real program', async () => {
    const r = await defaultExec(process.execPath, ['-e', 'process.stdout.write("hi"); process.exit(3)'], 10_000);
    assert.equal(r.status, 3);
    assert.equal(r.stdout, 'hi');
  });

  test('defaultExec times out with status null instead of hanging', async () => {
    const started = Date.now();
    const r = await defaultExec(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], 300);
    assert.equal(r.status, null);
    assert.ok(Date.now() - started < 10_000);
  });

  test('resolvers decline on garbage output instead of throwing', async () => {
    const garbage = () => ({ status: 0, stdout: '\u0000not a version\n' });
    assert.equal(await new SettingNodeResolver('/x/node', garbage).resolve(), undefined);
    assert.equal(await new PathNodeResolver('linux', garbage).resolve(), undefined);
    assert.equal(await new LoginShellNodeResolver('/bin/sh', 'linux', garbage).resolve(), undefined);
  });
});

describe('path containment', () => {
  const dir = join(tmpdir(), 'run', 'results');

  test('children, including names that start with "..", are inside', () => {
    assert.equal(isStrictlyInside(dir, join(dir, 'a', 'trace.zip')), true);
    assert.equal(isStrictlyInside(dir, join(dir, '..cache', 'x')), true);
    assert.equal(insideDir(dir, '..cache/trace.zip'), join(dir, '..cache', 'trace.zip'));
  });

  test('the dir itself, parents, siblings and absolute paths are not', () => {
    assert.equal(isStrictlyInside(dir, dir), false);
    assert.equal(isStrictlyInside(dir, join(dir, '..')), false);
    assert.equal(isStrictlyInside(dir, join(dir, '..', 'results-other', 'x')), false);
    assert.equal(insideDir(dir, '../../etc/passwd'), undefined);
    assert.equal(insideDir(dir, 'a/../../x'), undefined);
    assert.equal(insideDir(dir, join(tmpdir(), 'elsewhere')), undefined);
  });
});

describe('stored state from older versions or hand edits', () => {
  const memento = (data: Record<string, unknown>): MementoLike => {
    const m = new Map(Object.entries(data));
    return { get: <T>(k: string) => m.get(k) as T | undefined, update: async (k, v) => void m.set(k, v) };
  };

  test('WorkspaceStore treats wrong types as "nothing stored"', () => {
    const s = new WorkspaceStore(memento({ 'configs.disabled': 'p1', 'targets:p1': [1, 2], 'targets:p2': [], 'run.updateSnapshotsNextRun': 'yes' }), () => [], () => {});
    assert.deepEqual(s.disabledProjects(), []);
    assert.equal(s.isEnabled('p1'), true);
    assert.equal(s.enabledTargets('p1'), undefined);
    assert.equal(s.enabledTargets('p2'), undefined, 'an empty selection means all targets, never none');
    assert.equal(s.updateSnapshotsNextRun(), false);
  });

  test('HistoryStore drops malformed records instead of throwing', async () => {
    const good = { runId: 'r', outputDir: '/o', frameworkId: 'f', artifacts: [{ kind: 'trace', path: '/o/t.zip' }] };
    const h = new HistoryStore(
      memento({
        'history.lastRun': { at: 1 },
        'history.evidence': { a: good, b: { runId: 'r' }, c: null },
        'history.ownedRuns': [{ projectRoot: '/p', runId: 'r1', dir: '/p/.e2e/vscode-runs/r1', at: 'x' }, 'junk', { runId: 3 }],
        'history.gitignoreNoticeShown': 'not-an-array',
      }),
    );
    assert.equal(h.lastRun(), undefined);
    assert.deepEqual(h.evidence('a'), good);
    assert.equal(h.evidence('b'), undefined);
    assert.equal(h.evidence('constructor'), undefined, 'prototype keys are not records');
    assert.equal(h.ownedRuns().length, 1);
    assert.equal(h.ignoreNoticeShown('/p'), false);
    await h.addEvidence('d', good);
    assert.deepEqual(h.evidence('d'), good);
    assert.equal(h.evidence('b'), undefined);
    await h.addOwnedRun({ projectRoot: '/p', runId: 'r2', dir: '/p/.e2e/vscode-runs/r2', at: 'y' });
    assert.equal(h.ownedRuns().length, 2);
    await h.markIgnoreNoticeShown('/p');
    await h.markIgnoreNoticeShown('/p');
    assert.equal(h.ignoreNoticeShown('/p'), true);
  });
});

describe('CLI argument safety', () => {
  test('files and targets that start with "-" are unsafe; greps are not checked', () => {
    assert.equal(isSafeSelection({ files: ['tests/a.e2e.ts:3'], greps: ['^-x$'], targets: ['wide'] }), true);
    assert.equal(isSafeSelection({ files: ['--config=evil.ts'], greps: [] }), false);
    assert.equal(isSafeSelection({ files: [], greps: [], targets: ['-x'] }), false);
  });

  test('the planner never builds a command from a file name that starts with "-"', async () => {
    const dash = { ...variant('a'.repeat(64)), file: '-weird.e2e.ts' } as TestVariant;
    const other = { ...variant('b'.repeat(64)), file: 'ok.e2e.ts' } as TestVariant;
    const selections: string[][] = [];
    const plan = await planRun({
      variants: [dash, other],
      intent: { include: [dash.id], exclude: [] },
      preflight: async (s) => {
        selections.push(s.files);
        return [dash, other];
      },
    });
    assert.equal(plan.kind, 'blocked');
    assert.ok(selections.every((files) => !files.some((f) => f.startsWith('-'))));
  });
});
