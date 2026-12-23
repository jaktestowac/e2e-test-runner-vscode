// Maps a run outcome onto planned variants (PRD FR-06, §9.5). No vscode imports.
// Rules: the report is authoritative; unknown never passes; a missing result is an error unless the
// run was cancelled; "interrupted" with a run-level error (e.g. MODEL_UNAVAILABLE) is that error,
// not a user cancellation (ADR 0001, SPIKE-07); results for unplanned variants are anomalies.
import type { NormalizedResult, NormalizedRun, SourceRef } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';

export type NativeState = 'passed' | 'failed' | 'errored' | 'skipped';

export interface MappedResult {
  state: NativeState;
  message?: string;
  expected?: string;
  actual?: string;
  durationMs?: number;
  /** Extra line for the test output (retry history, flaky, skip reason). */
  note?: string;
  artifacts: string[];
  /** Where the failing step is (project-relative, 1-based); absent = shown at the test's declaration. */
  failedAt?: SourceRef;
}

export interface MappedRun {
  byVariant: Map<VariantId, MappedResult>;
  /** Results whose variant was not planned; shown in output, never attached to a guessed test. */
  anomalies: string[];
  /** Run-level messages (run errors, missing report). */
  runMessages: string[];
}

export interface MapInput {
  planned: readonly VariantId[];
  /** frameworkId → variantId for this project. */
  toVariant: (frameworkId: string) => VariantId | undefined;
  report?: NormalizedRun;
  reportError?: string;
  cancelled: boolean;
}

function attemptsNote(r: NormalizedResult): string | undefined {
  if (r.attempts.length < 2) return undefined;
  return `attempts: ${r.attempts.map((a) => a.status).join(' → ')}`;
}

function one(r: NormalizedResult, runError: string | undefined): MappedResult {
  const base: MappedResult = { state: 'errored', artifacts: r.artifacts.map((a) => a.path) };
  if (r.durationMs !== undefined) base.durationMs = r.durationMs;
  const note = attemptsNote(r);
  if (note) base.note = note;
  if (r.failedAt && (r.verdict === 'failed' || r.verdict === 'timed-out' || r.verdict === 'errored')) base.failedAt = r.failedAt;
  const msg = r.errorCode && r.message ? `${r.errorCode}: ${r.message}` : (r.message ?? r.errorCode);
  switch (r.verdict) {
    case 'passed':
      return { ...base, state: 'passed' };
    case 'flaky':
      return { ...base, state: 'passed', note: `flaky (passed on retry)${note ? `; ${note}` : ''}` };
    case 'failed':
    case 'timed-out': {
      const out: MappedResult = { ...base, state: 'failed', message: msg ?? (r.verdict === 'timed-out' ? 'Test timed out' : 'Test failed') };
      if (r.expected !== undefined) out.expected = r.expected;
      if (r.actual !== undefined) out.actual = r.actual;
      return out;
    }
    case 'skipped':
      return { ...base, state: 'skipped', ...(r.skipReason ? { note: `skipped: ${r.skipReason}` } : {}) };
    case 'interrupted':
      return runError ? { ...base, state: 'errored', message: runError } : { ...base, state: 'skipped', note: 'interrupted before it finished' };
    case 'errored':
      return { ...base, state: 'errored', message: msg ?? runError ?? 'The test could not run' };
    default:
      return { ...base, state: 'errored', message: `e2e reported an unknown status; not treated as a pass${msg ? ` (${msg})` : ''}` };
  }
}

export function mapRun(input: MapInput): MappedRun {
  const byVariant = new Map<VariantId, MappedResult>();
  const anomalies: string[] = [];
  const runMessages: string[] = [];
  const runError = input.report?.runErrors.map((e) => `${e.code}: ${e.message}`).join('\n') || undefined;
  if (runError) runMessages.push(runError);
  if (input.reportError && !input.cancelled) runMessages.push(`No usable report: ${input.reportError}`);
  if (input.report && input.report.rejectedArtifacts.length > 0) runMessages.push(`Ignored ${input.report.rejectedArtifacts.length} artifact path(s) outside the run's results folder.`);

  const planned = new Set(input.planned);
  for (const r of input.report?.results ?? []) {
    const id = input.toVariant(r.frameworkId);
    if (!id || !planned.has(id)) {
      anomalies.push(`result ${r.frameworkId.slice(0, 16)} (${r.verdict}) does not belong to this run's selection`);
      continue;
    }
    byVariant.set(id, one(r, runError));
  }
  for (const id of input.planned) {
    if (byVariant.has(id)) continue;
    byVariant.set(
      id,
      input.cancelled
        ? { state: 'skipped', note: 'not run: the run was cancelled', artifacts: [] }
        : { state: 'errored', message: runError ?? `No result was reported for this test${input.reportError ? ` (${input.reportError})` : ''}.`, artifacts: [] },
    );
  }
  return { byVariant, anomalies, runMessages };
}
