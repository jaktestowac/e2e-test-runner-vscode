// Run lanes (PRD FR-05, D12). No vscode imports.
// - 'serial' (default): one run at a time across the extension.
// - 'perProject': one run at a time per project; projects run in parallel.
// - Debug sessions use their own lane: they never block other projects. A same-project request
//   waits for the debug session ("waiting for debug session").
// A queued task can be cancelled before it starts; it then never runs.
import type { ProjectId } from '../model/types.ts';

export type Concurrency = 'serial' | 'perProject';
export type RunKind = 'run' | 'debug';

export interface QueuedTask {
  projectId: ProjectId;
  kind: RunKind;
  start(): Promise<void>;
  /** Called when the task's place in the queue changes (0 = running). */
  onPosition?(position: number, blockedBy: RunKind | undefined): void;
}

interface Entry {
  task: QueuedTask;
  resolve: () => void;
  reject: (e: unknown) => void;
  cancelled: boolean;
}

/** Position updates are informational; a failing listener must not break scheduling. */
function notify(entry: Entry, position: number, blocker: RunKind | undefined): void {
  try {
    entry.task.onPosition?.(position, blocker);
  } catch {
    // ignored
  }
}

export class RunQueue {
  private readonly waiting: Entry[] = [];
  private readonly running = new Set<Entry>();
  private readonly concurrency: () => Concurrency;

  constructor(concurrency: () => Concurrency) {
    this.concurrency = concurrency;
  }

  /** Resolves when the task finished (or was cancelled before starting). */
  enqueue(task: QueuedTask, signal?: AbortSignal): Promise<void> {
    // Already cancelled: the abort event has fired, so a listener would never run; do not start it.
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) {
          this.waiting.splice(i, 1);
          entry.cancelled = true;
          resolve();
          this.pump();
        }
      };
      // The listener only matters while waiting; it is removed once the task settles.
      const done = (): void => signal?.removeEventListener('abort', onAbort);
      const entry: Entry = {
        task,
        resolve: () => (done(), resolve()),
        reject: (e) => (done(), reject(e)),
        cancelled: false,
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
      this.pump();
    });
  }

  get size(): number {
    return this.waiting.length + this.running.size;
  }

  private blockerFor(task: QueuedTask, alsoStarting: readonly Entry[]): RunKind | undefined {
    const active = [...this.running, ...alsoStarting].map((e) => e.task);
    // Same project: always one at a time (shared app, ports, caches).
    const sameProject = active.find((t) => t.projectId === task.projectId);
    if (sameProject) return sameProject.kind;
    // Debug lane: independent of other projects.
    if (task.kind === 'debug') return undefined;
    if (this.concurrency() === 'serial') {
      const otherRun = active.find((t) => t.kind === 'run');
      if (otherRun) return 'run';
    }
    return undefined;
  }

  private pump(): void {
    const starting: Entry[] = [];
    let position = 0;
    for (const entry of [...this.waiting]) {
      const blocker = this.blockerFor(entry.task, starting);
      if (blocker === undefined) {
        starting.push(entry);
      } else {
        position++;
        notify(entry, position, blocker);
      }
    }
    for (const entry of starting) {
      this.waiting.splice(this.waiting.indexOf(entry), 1);
      this.running.add(entry);
      notify(entry, 0, undefined);
      // Started synchronously (callers rely on it), but a start() that throws rejects this task instead
      // of escaping pump() and leaving the entry in `running` forever (which would block its project).
      let started: Promise<void>;
      try {
        started = Promise.resolve(entry.task.start());
      } catch (e) {
        started = Promise.reject(e);
      }
      started
        .then(entry.resolve, entry.reject)
        .finally(() => {
          this.running.delete(entry);
          this.pump();
        });
    }
  }
}
