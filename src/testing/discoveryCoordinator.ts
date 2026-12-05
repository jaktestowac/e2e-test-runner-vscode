// Debounced, generation-safe discovery per project (PRD FR-02). No vscode imports.
// - Requests within the debounce window coalesce into one listing per project.
// - Starting a newer listing aborts the older one; an older result never replaces a newer one.
// - A failed listing keeps the last good variants, marked stale, with the error attached.
// - While the workspace is untrusted nothing is executed.
import { errorMessage } from '../model/errorMessage.ts';
import type { ProjectId, TestVariant } from '../model/types.ts';

export interface ProjectState {
  variants: readonly TestVariant[];
  /** True when variants are from an earlier successful listing and the latest one failed. */
  stale: boolean;
  /** Message from the latest failed listing, if any. */
  error?: string;
  /** Monotonic per project; increases with each started listing. */
  generation: number;
  /** True once at least one listing succeeded. */
  listed: boolean;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CoordinatorDeps {
  discover(projectId: ProjectId, signal: AbortSignal): Promise<readonly TestVariant[]>;
  isTrusted(): boolean;
  debounceMs(): number;
  onChange(projectId: ProjectId, state: ProjectState): void;
  log?(message: string): void;
  timers?: Timers;
}

const realTimers: Timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export class DiscoveryCoordinator {
  private readonly deps: CoordinatorDeps;
  private readonly timers: Timers;
  private readonly states = new Map<ProjectId, ProjectState>();
  private readonly inFlight = new Map<ProjectId, AbortController>();
  private readonly pending = new Set<ProjectId>();
  private timer: unknown;
  private disposed = false;

  constructor(deps: CoordinatorDeps) {
    this.deps = deps;
    this.timers = deps.timers ?? realTimers;
  }

  state(projectId: ProjectId): ProjectState | undefined {
    return this.states.get(projectId);
  }

  /** Schedule a debounced refresh of the given projects. */
  schedule(projectIds: Iterable<ProjectId>): void {
    if (this.disposed) return;
    for (const id of projectIds) this.pending.add(id);
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      const ids = [...this.pending];
      this.pending.clear();
      void Promise.all(ids.map((id) => this.refreshNow(id)));
    }, this.deps.debounceMs());
  }

  /** Refresh one project immediately (manual refresh, activation). */
  async refreshNow(projectId: ProjectId): Promise<void> {
    if (this.disposed) return;
    if (!this.deps.isTrusted()) {
      this.deps.log?.(`skipped listing ${projectId}: workspace is not trusted`);
      return;
    }
    this.inFlight.get(projectId)?.abort();
    const controller = new AbortController();
    this.inFlight.set(projectId, controller);
    const previous = this.states.get(projectId);
    const generation = (previous?.generation ?? 0) + 1;
    this.states.set(projectId, { ...(previous ?? { variants: [], stale: false, listed: false }), generation });

    let next: ProjectState;
    try {
      const variants = await this.deps.discover(projectId, controller.signal);
      next = { variants, stale: false, generation, listed: true };
    } catch (e) {
      if (controller.signal.aborted) return; // superseded or disposed; the newer listing reports
      const base = this.states.get(projectId) ?? { variants: [], stale: false, listed: false, generation };
      next = { variants: base.variants, stale: base.listed, error: errorMessage(e), generation, listed: base.listed };
    } finally {
      if (this.inFlight.get(projectId) === controller) this.inFlight.delete(projectId);
    }
    // Never let an older listing overwrite a newer one.
    if (this.disposed || this.states.get(projectId)?.generation !== generation) return;
    this.states.set(projectId, next);
    try {
      this.deps.onChange(projectId, next);
    } catch (e) {
      // A rendering failure must not become an unhandled rejection of a debounced refresh.
      this.deps.log?.(`updating the view for ${projectId} failed: ${errorMessage(e)}`);
    }
  }

  /** Forget a project that disappeared (config deleted). */
  forget(projectId: ProjectId): void {
    this.inFlight.get(projectId)?.abort();
    this.inFlight.delete(projectId);
    this.pending.delete(projectId);
    this.states.delete(projectId);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    for (const c of this.inFlight.values()) c.abort();
    this.inFlight.clear();
  }
}
