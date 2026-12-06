// triage_run (VSF-029) over the agent core: a run's failures grouped by cause (error code + normalized
// message, src/history/failureClusters.ts), largest first, each with a representative's full error and
// failing trace step, and a selection to rerun the group. A run still going is triaged from its results
// so far. No vscode imports.
import { clusterFailures } from '../history/failureClusters.ts';
import { TRIAGED } from '../history/ledger.ts';
import type { NormalizedResult } from '../model/results.ts';
import type { ProjectId, VariantId } from '../model/types.ts';
import { clip, page, resultRef, type AgentCore, type FoundRun } from './core.ts';
import { liveFailures, liveSnapshot } from './liveRuns.ts';
import { AgentError, type FailureCluster, type RunResult, type TriageInput, type TriageItem, type TriageResult, type VariantRef } from './types.ts';

/** Clusters whose representative gets its failing trace step (one trace parse each). */
const TRIAGE_TRACE_CLUSTERS = 20;
/** Longest message returned per cluster (normalized and the representative's own). */
const TRIAGE_TEXT_CAP = 2000;
/** Clusters per page by default (VSF-044). */
const TRIAGE_PAGE = 20;
/** Variant ids listed per cluster; `count` stays the full number. */
export const TRIAGE_IDS_CAP = 100;

/** The stored run's failures as triage items, and its flaky results. */
async function storedItems(core: AgentCore, found: FoundRun): Promise<{ items: TriageItem[]; flaky: VariantRef[] }> {
  const { info, run } = found;
  const reports = new Map<string, Map<VariantId, NormalizedResult>>();
  const items: TriageItem[] = [];
  const flaky: VariantRef[] = [];
  for (const [id, r] of Object.entries(run.results)) {
    if (r.verdict === 'flaky') flaky.push(resultRef(id, r));
    if (!TRIAGED.has(r.verdict)) continue;
    if (!reports.has(r.folder)) reports.set(r.folder, await core.reportResults(info, r.folder));
    const rep = reports.get(r.folder)!.get(id);
    items.push({ ...resultRef(id, r), verdict: r.verdict, ...(rep?.errorCode ? { errorCode: rep.errorCode } : {}), ...(rep?.message ? { message: rep.message } : {}), ...(rep?.expected !== undefined ? { expected: rep.expected } : {}), ...(rep?.actual !== undefined ? { actual: rep.actual } : {}) });
  }
  return { items, flaky };
}

export async function triageRun(core: AgentCore, input: TriageInput = {}): Promise<TriageResult> {
  // The named running run, or without runId the newest running run (of projectId): "the latest run".
  const live = input.runId !== undefined ? core.live.get(input.runId) : core.live.newest(input.projectId);
  let base: { runId: string; projectId: ProjectId; status: RunResult['status'] };
  let items: TriageItem[];
  let flaky: VariantRef[];
  let found: FoundRun | undefined;
  const notes: string[] = [];
  if (live) {
    const snap = liveSnapshot(live);
    base = { runId: snap.runId, projectId: snap.projectId, status: 'running' };
    items = liveFailures(live);
    flaky = [];
    notes.push(`the run is still going: clusters cover the ${snap.summary.total} result(s) so far; call again when it has finished`);
  } else {
    found = await core.findRun(input.runId, input.projectId);
    base = { runId: found.run.id, projectId: found.run.projectId, status: found.run.cancelled ? 'cancelled' : 'finished' };
    ({ items, flaky } = await storedItems(core, found));
  }
  // Grouping is cheap; trace steps are read only for the clusters of this page.
  const all = clusterFailures(items);
  const shown = page(all, input.limit ?? TRIAGE_PAGE, input.cursor);
  const clusters: FailureCluster[] = [];
  for (const [i, c] of shown.items.entries()) {
    const first = c.members[0]!;
    const { errorCode, message, expected, actual, ...ref } = first;
    let failingStep: FailureCluster['representative']['failingStep'];
    // The trace step for the largest clusters of the page only (one trace parse each, the run looked up once).
    if (found && i < TRIAGE_TRACE_CLUSTERS) {
      try {
        const step = (await core.getTrace({ runId: base.runId, variantId: first.variantId, onlyProblems: true, maxSteps: 1 }, found)).steps[0];
        if (step) failingStep = { n: step.n, status: step.status, text: clip(step.text, 1000), details: step.details.slice(0, 10).map((d) => clip(d, 500)) };
      } catch (e) {
        if (!(e instanceof AgentError)) throw e; // NO_TRACE: the representative has no trace
      }
    }
    const ids = c.members.slice(0, TRIAGE_IDS_CAP).map((m) => m.variantId);
    const error = message ? { ...(errorCode ? { code: errorCode } : {}), message: clip(message, TRIAGE_TEXT_CAP), ...(expected !== undefined ? { expected: clip(expected, 1000) } : {}), ...(actual !== undefined ? { actual: clip(actual, 1000) } : {}) } : undefined;
    clusters.push({
      count: c.members.length,
      ...(c.code ? { code: c.code } : {}),
      message: clip(c.normalized, TRIAGE_TEXT_CAP),
      representative: { ...ref, ...(error ? { error } : {}), ...(failingStep ? { failingStep } : {}) },
      variantIds: ids,
      ...(c.members.length > TRIAGE_IDS_CAP ? { variantIdsCapped: true } : {}),
      rerun: { selection: { variantIds: ids } },
    });
  }
  if (all.length === 0) notes.push('no failed, errored, timed-out or unknown results');
  else if (shown.items.length === 0) notes.push(`cursor ${input.cursor} is past the last of ${all.length} clusters`);
  if (shown.nextCursor) notes.push(`${all.length} clusters; call again with cursor ${shown.nextCursor} for the next page`);
  if (live && (shown.nextCursor || input.cursor !== undefined)) notes.push('pages of a run still going can shift as results arrive; page again once it has finished');
  return { ...base, clusters, totalClusters: all.length, ...(shown.nextCursor ? { nextCursor: shown.nextCursor } : {}), flaky, notes };
}
