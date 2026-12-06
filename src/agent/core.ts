// The narrow core that feature modules work over (VSF-043): find runs, read their results and evidence,
// list a project's variants, see running runs. AgentService implements it; a feature (triage, history,
// screenshot, …) is a function `(core, input) => result` in its own module, called by its MCP tool
// module, so the service no longer grows with every tool. No vscode imports.
import type { Evidence } from '../artifacts/evidence.ts';
import { ledgerLabel, type LedgerResult, type LedgerRun } from '../history/ledger.ts';
import type { NormalizedResult } from '../model/results.ts';
import type { ProjectId, ProjectInfo, TestVariant, VariantId } from '../model/types.ts';
import type { LiveRuns } from './liveRuns.ts';
import { AgentError, type GetTraceInput, type Page, type TraceResult, type VariantRef } from './types.ts';

/** A stored run, its project, and that project's whole history (oldest first). */
export interface FoundRun {
  info: ProjectInfo;
  run: LedgerRun;
  runs: LedgerRun[];
}

/** One variant's result in a stored run, with its report entry, evidence and trace text. */
export interface VariantEvidence extends FoundRun {
  r: LedgerResult;
  reported: NormalizedResult | undefined;
  evidence: Evidence;
  /** trace.md text when it exists inside the run folder. */
  trace: string | undefined;
}

export interface AgentCore {
  /** Runs this server is running. */
  readonly live: LiveRuns;
  /** Known projects (scans once; no project code). */
  projects(): Promise<ProjectInfo[]>;
  /** The run (default: the newest) in the project (default: any); UNKNOWN_RUN when there is none. */
  findRun(runId: string | undefined, projectId: ProjectId | undefined): Promise<FoundRun>;
  /** Every stored run of the project, oldest first. */
  runs(info: ProjectInfo): LedgerRun[];
  /** The report results of one run folder (empty when the report is gone). */
  reportResults(info: ProjectInfo, folder: string): Promise<Map<VariantId, NormalizedResult>>;
  /** One variant's result and evidence; `found` skips looking the run up again. */
  variantResult(runId: string, variantId: VariantId, found?: FoundRun): Promise<VariantEvidence>;
  getTrace(input: GetTraceInput, found?: FoundRun): Promise<TraceResult>;
  /** The project's variants from the (cached) listing. */
  listedVariants(projectId: ProjectId): Promise<TestVariant[]>;
}

/** A listed variant as a reference: label "describe › test [target]" (or "[target · agent]"), 1-based line. */
export function variantRef(v: TestVariant): VariantRef {
  // Same text as the ledger's label, so a stored result and a listed variant compare (compare_targets).
  return { variantId: v.id, label: ledgerLabel(v), file: v.file, ...(v.source ? { line: v.source.line + 1 } : {}) };
}

/** A stored result as a reference to its variant. */
export function resultRef(id: VariantId, r: LedgerResult): VariantRef {
  return { variantId: id, label: r.label, ...(r.file ? { file: r.file } : {}) };
}

/** Whether each variant used a model in stored runs: true once any result did, false when results without calls exist. */
export function agentBackedMap(runs: readonly LedgerRun[]): Map<VariantId, boolean> {
  const m = new Map<VariantId, boolean>();
  for (const run of runs)
    for (const [id, r] of Object.entries(run.results)) {
      if ((r.modelCalls ?? 0) > 0) m.set(id, true);
      else if (!m.has(id) && r.verdict !== 'skipped' && r.verdict !== 'interrupted') m.set(id, false);
    }
  return m;
}

/** Largest page any tool returns. */
export const MAX_LIMIT = 500;

/** One page of a list, with the cursor of the next one (the paging every list tool uses). */
export function page<T>(items: readonly T[], limit = 100, cursor?: string): Page<T> {
  const size = Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
  const start = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(start) || start < 0) throw new AgentError('BAD_INPUT', `invalid cursor: ${cursor}`);
  const slice = items.slice(start, start + size);
  return { items: slice, total: items.length, ...(start + size < items.length ? { nextCursor: String(start + size) } : {}) };
}

/** Text cut to `max` characters with a note of how much was left out. */
export const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}… [${s.length - max} more characters]` : s);
