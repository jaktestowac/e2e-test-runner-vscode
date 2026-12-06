// Runs this server started that are still going (VSF-043): the `LiveRuns` port the read tools use
// (get_run, list_runs, triage_run, get_server_status), and the `ActiveRuns` registry the run tools fill.
// Before this, the read tools reached live runs through protected members and overrides of a subclass.
// No vscode imports.
import { FAILING, TRIAGED, summarize, type LedgerRun } from '../history/ledger.ts';
import type { Verdict } from '../model/results.ts';
import type { ProjectId, VariantId } from '../model/types.ts';
import type { MappedResult } from '../testing/resultMapper.ts';
import type { FailureRef, RunListEntry, RunResult, RunResultEntry, TriageItem, VariantRef } from './types.ts';

const STATE_VERDICT: Record<MappedResult['state'], Verdict> = { passed: 'passed', failed: 'failed', errored: 'errored', skipped: 'skipped' };

/** What the read tools see of a running run. */
export interface LiveRun {
  /** The run id: `pending-N` until e2e's first invocation names its folder. */
  readonly key: string;
  readonly projectId: ProjectId;
  readonly profile: string;
  readonly at: string;
  /** Variants enqueued; 0 until known. */
  readonly total: number;
  readonly results: ReadonlyMap<VariantId, MappedResult>;
  readonly refs: ReadonlyMap<VariantId, VariantRef>;
}

/** The read side: running runs by any of their ids. */
export interface LiveRuns {
  get(runId: string): LiveRun | undefined;
  /** The newest running run (of the project), i.e. "the latest run" while one is going. */
  newest(projectId?: ProjectId): LiveRun | undefined;
  /** Each running run once, newest first. */
  list(): LiveRun[];
}

/** For a service without run tools: nothing is ever running. */
export const NO_LIVE_RUNS: LiveRuns = { get: () => undefined, newest: () => undefined, list: () => [] };

/** Results mapped so far of a running run, as get_run rows. */
export function liveRows(run: LiveRun): RunResultEntry[] {
  return [...run.results].map(([id, r]) => ({ ...(run.refs.get(id) ?? { variantId: id, label: id }), verdict: STATE_VERDICT[r.state], attempts: 1, ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}) }));
}

/** A run still in progress as a RunResult with status 'running', from the results mapped so far. */
export function liveSnapshot(run: LiveRun, notes: string[] = []): RunResult {
  const results: LedgerRun['results'] = {};
  for (const row of liveRows(run)) {
    results[row.variantId] = { label: row.label, verdict: row.verdict, attempts: 1, folder: run.key, ...(row.durationMs !== undefined ? { durationMs: row.durationMs } : {}) };
  }
  const failures: FailureRef[] = Object.entries(results)
    .filter(([, r]) => FAILING.has(r.verdict) || r.verdict === 'errored')
    .map(([id, r]) => {
      const message = run.results.get(id)?.message;
      return { ...(run.refs.get(id) ?? { variantId: id, label: r.label }), verdict: r.verdict, ...(message ? { error: message } : {}) };
    });
  const summary = summarize({ id: run.key, projectId: run.projectId, projectLabel: '', at: run.at, profileId: run.profile, profileLabel: '', cancelled: false, folders: [], results });
  return { runId: run.key, projectId: run.projectId, status: 'running', profile: run.profile, at: run.at, source: 'agent', summary, failures, notes: [`${run.results.size} of ${run.total || '?'} result(s) so far`, ...notes] };
}

/** list_runs row of a running run. */
export function liveListEntry(run: LiveRun): RunListEntry {
  const { runId, projectId, at, status, source, profile, summary } = liveSnapshot(run);
  return { runId, projectId, at, status, source, profile, summary };
}

/** The running run's failures so far, for triage_run (same verdict set as stored runs). */
export function liveFailures(run: LiveRun): TriageItem[] {
  const out: TriageItem[] = [];
  for (const [id, r] of run.results) {
    const verdict = STATE_VERDICT[r.state];
    if (!TRIAGED.has(verdict)) continue;
    out.push({ ...(run.refs.get(id) ?? { variantId: id, label: id }), verdict, ...(r.message ? { message: r.message } : {}), ...(r.expected !== undefined ? { expected: r.expected } : {}), ...(r.actual !== undefined ? { actual: r.actual } : {}) });
  }
  return out;
}

/** A run the run tools started: the live view plus what they need to wait for or stop it. */
export interface ActiveRun extends LiveRun {
  key: string;
  total: number;
  readonly results: Map<VariantId, MappedResult>;
  readonly started: Set<VariantId>;
  readonly refs: Map<VariantId, VariantRef>;
  readonly abort: AbortController;
  /** The finished run's result (rejects with the AgentError a refusal or CLI error becomes). */
  final?: Promise<{ result: RunResult; commands: string[] }>;
  /** e2e has stopped; only the result is being read (cancel_run has nothing left to stop). */
  sessionDone: boolean;
}

export type FinalResult = Promise<{ result: RunResult; commands: string[] }>;

/** Finished runs remembered by every id they had (including `pending-N`), so wait_for_run still answers. */
const RECENT_LIMIT = 100;

/** The registry of running runs, by every id they have (the pending key stays an alias). */
export class ActiveRuns implements LiveRuns {
  private readonly byId = new Map<string, ActiveRun>();
  private readonly recentById = new Map<string, FinalResult>();
  private pending = 0;

  /** A new run under a `pending-N` key until e2e names its first folder (`alias`). */
  start(projectId: ProjectId, profile: string, refs: Map<VariantId, VariantRef>): ActiveRun {
    const run: ActiveRun = { key: `pending-${++this.pending}`, projectId, profile, at: new Date().toISOString(), abort: new AbortController(), total: 0, results: new Map(), started: new Set(), refs, sessionDone: false };
    this.byId.set(run.key, run);
    return run;
  }

  /** The first invocation's folder id becomes the run id; later ones, and the pending key, stay aliases. */
  alias(run: ActiveRun, runId: string): void {
    if (run.key.startsWith('pending-')) run.key = runId;
    this.byId.set(runId, run);
  }

  /** The run's result is ready: drop it from the running runs, remember its result under every id. */
  retire(run: ActiveRun): void {
    run.sessionDone = true;
    for (const [k, v] of this.byId) {
      if (v !== run) continue;
      this.byId.delete(k);
      if (run.final) this.recentById.set(k, run.final);
    }
    while (this.recentById.size > RECENT_LIMIT) this.recentById.delete(this.recentById.keys().next().value!);
  }

  get(runId: string): ActiveRun | undefined {
    return this.byId.get(runId);
  }

  /** The final result of a run that ended in this server (same result or error as its run_tests call). */
  recent(runId: string): FinalResult | undefined {
    return this.recentById.get(runId);
  }

  list(): ActiveRun[] {
    return [...new Set(this.byId.values())].sort((a, b) => b.at.localeCompare(a.at));
  }

  newest(projectId?: ProjectId): ActiveRun | undefined {
    return this.list().find((r) => projectId === undefined || r.projectId === projectId);
  }

  get size(): number {
    return this.byId.size;
  }
}
