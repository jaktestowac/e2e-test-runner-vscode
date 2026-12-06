// Per-project run lock shared by the extension and the agent server (ADR 0002, decision 3b):
// `.e2e/vscode-runs/.lock`, created exclusively, holding who runs. A lock whose process is gone is
// stale and replaced. Within one process the lock is shared with a reference count, so the
// extension's own lanes (D12: a debug session next to a run) behave as before.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runsRoot } from './runPaths.ts';

export type LockOwnerKind = 'vscode' | 'agent';

export interface LockHolder {
  owner: LockOwnerKind;
  pid: number;
  runId: string;
  at: string;
}

export type LockAttempt = { ok: true; release: () => void } | { ok: false; holder?: LockHolder };

export const lockPath = (projectRoot: string): string => join(runsRoot(projectRoot), '.lock');

/** True when a process with this pid exists (EPERM means it exists but belongs to someone else). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readHolder(path: string): LockHolder | undefined {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockHolder>;
    if ((v.owner === 'vscode' || v.owner === 'agent') && Number.isInteger(v.pid) && typeof v.runId === 'string' && typeof v.at === 'string') return v as LockHolder;
  } catch {}
  return undefined;
}

export interface RunLocksDeps {
  pid?: number;
  alive?: (pid: number) => boolean;
  now?: () => Date;
}

export class RunLocks {
  private readonly owner: LockOwnerKind;
  private readonly pid: number;
  private readonly alive: (pid: number) => boolean;
  private readonly now: () => Date;
  /** Locks this process holds, by lock path. */
  private readonly held = new Map<string, number>();

  constructor(owner: LockOwnerKind, deps: RunLocksDeps = {}) {
    this.owner = owner;
    this.pid = deps.pid ?? process.pid;
    this.alive = deps.alive ?? processAlive;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * The project's lock as tryAcquire would judge it, without taking or removing it (VSF-028):
   * undefined when free; `stale` when its process is gone, or when it carries this pid but this
   * process does not hold it (an earlier life of the pid).
   */
  inspect(projectRoot: string): (LockHolder & { stale: boolean }) | undefined {
    const path = lockPath(projectRoot);
    const current = readHolder(path);
    if (!current) return undefined;
    const ours = current.pid === this.pid;
    return { ...current, stale: ours ? !this.held.has(path) : !this.alive(current.pid) };
  }

  tryAcquire(projectRoot: string, runId: string): LockAttempt {
    const path = lockPath(projectRoot);
    const count = this.held.get(path);
    if (count !== undefined) {
      this.held.set(path, count + 1);
      return { ok: true, release: this.releaser(path) };
    }
    mkdirSync(runsRoot(projectRoot), { recursive: true });
    const holder: LockHolder = { owner: this.owner, pid: this.pid, runId, at: this.now().toISOString() };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writeFileSync(path, JSON.stringify(holder) + '\n', { flag: 'wx' });
        this.held.set(path, 1);
        return { ok: true, release: this.releaser(path) };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const current = readHolder(path);
      // A lock left by this pid but not in `held` is from an earlier life of the pid: stale too.
      const stale = !current || current.pid === this.pid || !this.alive(current.pid);
      if (!stale) return { ok: false, holder: current };
      try {
        unlinkSync(path);
      } catch {}
    }
    return { ok: false, ...(readHolder(path) ? { holder: readHolder(path)! } : {}) };
  }

  /** Waits until the lock is free (polling), or returns undefined when the signal aborts. */
  async acquire(projectRoot: string, runId: string, signal: AbortSignal, onWait?: (holder: LockHolder | undefined) => void, pollMs = 1000): Promise<(() => void) | undefined> {
    let told = false;
    while (!signal.aborted) {
      const r = this.tryAcquire(projectRoot, runId);
      if (r.ok) return r.release;
      if (!told) {
        onWait?.(r.holder);
        told = true;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, pollMs);
        function done(): void {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        signal.addEventListener('abort', done, { once: true });
      });
    }
    return undefined;
  }

  private releaser(path: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.held.get(path) ?? 1) - 1;
      if (count > 0) {
        this.held.set(path, count);
        return;
      }
      this.held.delete(path);
      // Remove only our own lock: a stale-lock takeover by another process must survive.
      if (readHolder(path)?.pid === this.pid) {
        try {
          unlinkSync(path);
        } catch {}
      }
    };
  }
}
