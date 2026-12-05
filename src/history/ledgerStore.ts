// Persists the run ledger in workspace state (never in the user's project). No vscode imports:
// takes any Memento-like store, so it is unit-testable.
import type { ProjectId } from '../model/types.ts';
import { addRun, readLedgerRun, type LedgerRun } from './ledger.ts';

export interface LedgerMemento {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

const KEY = 'ledger.runs';
const CLEARED_KEY = 'ledger.clearedAt';
const ALL = '*';
/** Runs kept per project. */
export const MAX_RUNS_PER_PROJECT = 50;

export class LedgerStore {
  private readonly state: LedgerMemento;
  private readonly changed: () => void;
  /** Writes are chained so two runs finishing together never drop each other's entry. */
  private writing: Promise<void> = Promise.resolve();

  constructor(state: LedgerMemento, changed: () => void = () => {}) {
    this.state = state;
    this.changed = changed;
  }

  /** All valid runs, oldest first. */
  runs(): LedgerRun[] {
    const raw = this.state.get<unknown>(KEY);
    if (!Array.isArray(raw)) return [];
    return raw.map(readLedgerRun).filter((r): r is LedgerRun => r !== undefined);
  }

  get(id: string): LedgerRun | undefined {
    return this.runs().find((r) => r.id === id);
  }

  add(run: LedgerRun): Promise<void> {
    return this.write(() => addRun(this.runs(), run, MAX_RUNS_PER_PROJECT));
  }

  clear(projectId?: ProjectId): Promise<void> {
    const cleared = { ...this.clearedAll(), [projectId ?? ALL]: new Date().toISOString() };
    return this.write(async () => {
      await this.state.update(CLEARED_KEY, cleared);
      return projectId === undefined ? [] : this.runs().filter((r) => r.projectId !== projectId);
    });
  }

  /** When the project's history was last cleared (directly or by clearing everything). */
  clearedAt(projectId: ProjectId): string | undefined {
    const all = this.clearedAll();
    const times = [all[projectId], all[ALL]].filter((t): t is string => typeof t === 'string');
    return times.sort().at(-1);
  }

  /** Adds runs found in run files (agent runs, ADR 0002). */
  importRuns(runs: readonly LedgerRun[]): Promise<void> {
    if (runs.length === 0) return Promise.resolve();
    return this.write(() => runs.reduce<LedgerRun[]>((all, r) => addRun(all, r, MAX_RUNS_PER_PROJECT), this.runs()));
  }

  private clearedAll(): Record<string, unknown> {
    const v = this.state.get<unknown>(CLEARED_KEY);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  }

  private write(next: () => LedgerRun[] | Promise<LedgerRun[]>): Promise<void> {
    const work = this.writing.then(async () => {
      await this.state.update(KEY, await next());
      this.changed();
    });
    this.writing = work.catch(() => {});
    return work;
  }
}
