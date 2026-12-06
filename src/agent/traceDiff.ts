// get_trace_diff (VSF-035): what is different this time — a failing variant's trace against an earlier
// one. Base: `baseRunId`, else the newest earlier run where the variant passed and still has a trace,
// else (owner decision 2026-12-06) the newest earlier failure with another error and a trace, labelled
// as such. Steps are aligned by their text with run-specific values replaced (failureClusters'
// normalizer), and the first difference comes back with 3 steps of context. Both traces are read
// through getTrace (inside their run folders only). No vscode imports.
import { normalizeError } from '../history/failureClusters.ts';
import { PASSING, TRIAGED, type LedgerRun } from '../history/ledger.ts';
import { variantBelongsTo } from '../model/ids.ts';
import type { NormalizedResult, Verdict } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import type { AgentCore, FoundRun } from './core.ts';
import { AgentError, type TraceResult } from './types.ts';

export interface TraceDiffInput {
  runId: string;
  variantId: VariantId;
  baseRunId?: string | undefined;
}

type Step = TraceResult['steps'][number];
export interface DiffStep {
  n: number;
  status: Step['status'];
  text: string;
  durationMs?: number;
}
export interface DiffPair {
  head?: DiffStep;
  base?: DiffStep;
}

export interface TraceDiffResult {
  runId: string;
  variantId: VariantId;
  /** given; passed; flaky (its trace shows the last failed attempt); other-failure (another error). */
  base: { runId: string; at: string; verdict: string; kind: 'given' | 'passed' | 'flaky' | 'other-failure' };
  headSteps: number;
  baseSteps: number;
  /** No step added, missing, changed, changed in status or ≥ 3× slower. */
  identical: boolean;
  firstDifference?: { kind: 'added' | 'missing' | 'changed' | 'status' | 'slower' } & DiffPair;
  /** Up to 3 aligned steps before and after the first difference. */
  context: { before: DiffPair[]; after: DiffPair[] };
  notes: string[];
}

const CONTEXT = 3;
const SLOWER = 3;
const MAX_STEPS = 500;
/** Earlier runs looked at for a base (each may cost a report and a trace read). */
const MAX_EARLIER = 20;
const step = (s: Step): DiffStep => ({ n: s.n, status: s.status, text: s.text, ...(s.durationMs !== undefined ? { durationMs: s.durationMs } : {}) });

/**
 * What makes two steps "the same step": the text without its duration "(595ms)" and failure marker
 * "— **ASSERTION_FAILED**", with ids, hashes, times and long numbers replaced. Quoted values (URLs,
 * locators, typed text) stay, so navigating to /orders/1 and to /users/22 are different steps.
 */
export function stepKey(text: string): string {
  return text
    .replace(/\s*\(\d+(?:\.\d+)?\s*(?:ms|s|m)\)/g, '')
    .replace(/\s*[—-]+\s*\*\*[A-Z0-9_]+\*\*\s*$/, '')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g, '<time>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '<hash>')
    .replace(/\d{4,}/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Aligned pairs by longest common subsequence of step keys. */
export function alignSteps(head: readonly Step[], base: readonly Step[]): DiffPair[] {
  const hk = head.map((s) => stepKey(s.text));
  const bk = base.map((s) => stepKey(s.text));
  const h = head.length;
  const b = base.length;
  // lcs[i][j]: length of the LCS of head[i..] and base[j..]
  const lcs = Array.from({ length: h + 1 }, () => new Array<number>(b + 1).fill(0));
  for (let i = h - 1; i >= 0; i--) for (let j = b - 1; j >= 0; j--) lcs[i]![j] = hk[i] === bk[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffPair[] = [];
  let i = 0;
  let j = 0;
  while (i < h || j < b) {
    if (i < h && j < b && hk[i] === bk[j]) out.push({ head: step(head[i++]!), base: step(base[j++]!) });
    else if (j < b && (i >= h || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) out.push({ base: step(base[j++]!) });
    else out.push({ head: step(head[i++]!) });
  }
  return out;
}

/**
 * The first difference: a missing base step next to an added head step is one changed step (both
 * sides returned); otherwise the pair's own kind.
 */
export function firstDifference(pairs: readonly DiffPair[]): { index: number; kind: NonNullable<TraceDiffResult['firstDifference']>['kind']; pair: DiffPair } | undefined {
  const at = pairs.findIndex((p) => differs(p) !== undefined);
  if (at < 0) return undefined;
  const p = pairs[at]!;
  const next = pairs[at + 1];
  const kind = differs(p)!;
  if (next && ((kind === 'missing' && differs(next) === 'added') || (kind === 'added' && differs(next) === 'missing'))) {
    return { index: at, kind: 'changed', pair: { head: (p.head ?? next.head)!, base: (p.base ?? next.base)! } };
  }
  return { index: at, kind, pair: p };
}

/** The kind of difference of one aligned pair, or undefined when it is the same step. */
export function differs(p: DiffPair): 'added' | 'missing' | 'status' | 'slower' | undefined {
  if (!p.base) return 'added';
  if (!p.head) return 'missing';
  if (p.head.status !== p.base.status) return 'status';
  if (p.head.durationMs !== undefined && p.base.durationMs !== undefined && p.base.durationMs > 0 && p.head.durationMs >= SLOWER * p.base.durationMs) return 'slower';
  return undefined;
}

async function traceOf(core: AgentCore, runId: string, variantId: VariantId, found?: FoundRun): Promise<TraceResult | undefined> {
  try {
    return await core.getTrace({ runId, variantId, maxSteps: MAX_STEPS }, found);
  } catch (e) {
    if (e instanceof AgentError && e.code === 'NO_TRACE') return undefined;
    throw e;
  }
}

export async function getTraceDiff(core: AgentCore, input: TraceDiffInput): Promise<TraceDiffResult> {
  if (input.baseRunId !== undefined && input.baseRunId === input.runId) throw new AgentError('BAD_INPUT', 'baseRunId is the run itself');
  // The run in the variant's own project (two projects may share a run folder name).
  const project = (await core.projects()).find((p) => variantBelongsTo(input.variantId, p.id));
  const found = await core.findRun(input.runId, project?.id);
  const head = await traceOf(core, input.runId, input.variantId, found);
  if (!head) throw new AgentError('NO_TRACE', `run ${input.runId} has no trace for ${input.variantId}`, { runId: input.runId, variantId: input.variantId });
  const notes: string[] = [];
  let base: { trace: TraceResult; runId: string; at: string; verdict: string; kind: TraceDiffResult['base']['kind'] } | undefined;
  const isEarlier = (x: LedgerRun): boolean => x.at < found.run.at || (x.at === found.run.at && x.id < found.run.id);

  if (input.baseRunId !== undefined) {
    const other = await core.findRun(input.baseRunId, found.info.id);
    if (!isEarlier(other.run)) notes.push(`base run ${other.run.id} is not earlier than run ${found.run.id}: the difference is read backwards`);
    const r = other.run.results[input.variantId];
    if (!r) throw new AgentError('UNKNOWN_VARIANT', `run ${input.baseRunId} has no result for ${input.variantId}`, { variantId: input.variantId });
    const t = await traceOf(core, input.baseRunId, input.variantId, other);
    if (!t) throw new AgentError('NO_TRACE', `base run ${input.baseRunId} has no trace for ${input.variantId}`, { runId: input.baseRunId, variantId: input.variantId });
    base = { trace: t, runId: other.run.id, at: other.run.at, verdict: r.verdict, kind: 'given' };
  } else {
    const all = found.runs.filter((x) => x.results[input.variantId] && isEarlier(x)).reverse();
    if (all.length === 0) throw new AgentError('NO_TRACE', `no earlier run of ${input.variantId} to compare with`, { variantId: input.variantId });
    const earlier = all.slice(0, MAX_EARLIER);
    if (all.length > MAX_EARLIER) notes.push(`only the ${MAX_EARLIER} newest earlier runs were looked at for a base`);
    type Base = NonNullable<typeof base>;
    const tryKind = async (pick: (verdict: Verdict) => boolean, kind: TraceDiffResult['base']['kind'], accept: (x: LedgerRun) => Promise<boolean> = async () => true): Promise<Base | undefined> => {
      for (const x of earlier) {
        const r = x.results[input.variantId]!;
        if (!pick(r.verdict) || !(await accept(x))) continue;
        const t = await traceOf(core, x.id, input.variantId, { ...found, run: x });
        if (t) return { trace: t, runId: x.id, at: x.at, verdict: r.verdict, kind };
      }
      return undefined;
    };
    // 1. The newest earlier pass with a trace.
    base = await tryKind((v) => v === 'passed', 'passed');
    // 2. A flaky result: its trace shows the last failed attempt before the passing retry.
    if (!base) {
      base = await tryKind((v) => v === 'flaky', 'flaky');
      if (base) notes.push('no earlier passing run has a trace; the base is a flaky run, whose trace shows its last failed attempt');
    }
    // 3. An earlier failure with another error (e2e keeps traces for failures by default).
    if (!base) {
      const reports = new Map<string, Promise<Map<VariantId, NormalizedResult>>>();
      const errorIn = async (folder: string): Promise<string | undefined> => {
        if (!reports.has(folder)) reports.set(folder, core.reportResults(found.info, folder));
        return (await reports.get(folder)!).get(input.variantId)?.message;
      };
      const headMessage = await errorIn(found.run.results[input.variantId]?.folder ?? '');
      if (headMessage === undefined) notes.push("this run's error could not be read, so no earlier failure is used as a base");
      else {
        const headError = normalizeError(headMessage);
        base = await tryKind(
          (v) => TRIAGED.has(v),
          'other-failure',
          async (x) => {
            const m = await errorIn(x.results[input.variantId]!.folder);
            return m !== undefined && normalizeError(m) !== headError;
          },
        );
        if (base) notes.push(`no earlier passing run has a trace (e2e keeps traces for failures by default); compared with an earlier failure with another error (run ${base.runId})`);
      }
    }
    if (!base) {
      const passed = earlier.some((x) => PASSING.has(x.results[input.variantId]!.verdict));
      throw new AgentError('NO_TRACE', passed ? 'earlier passing runs have no trace (e2e keeps traces for failures by default, or the folders were cleaned) and no earlier failure with another error has one' : `${input.variantId} did not pass in any earlier stored run, and no earlier failure with another error has a trace`, { variantId: input.variantId });
    }
  }

  const chosen = base;
  const pairs = alignSteps(head.steps, chosen.trace.steps);
  const first = firstDifference(pairs);
  if (head.stepsTotal > head.steps.length || chosen.trace.stepsTotal > chosen.trace.steps.length) notes.push(`only the first ${MAX_STEPS} steps of each trace are compared`);
  const result: TraceDiffResult = {
    runId: input.runId,
    variantId: input.variantId,
    base: { runId: chosen.runId, at: chosen.at, verdict: chosen.verdict, kind: chosen.kind },
    headSteps: head.stepsTotal,
    baseSteps: chosen.trace.stepsTotal,
    identical: first === undefined,
    context: { before: [], after: [] },
    notes,
  };
  if (first) {
    const end = first.kind === 'changed' ? first.index + 2 : first.index + 1;
    result.firstDifference = { kind: first.kind, ...first.pair };
    result.context = { before: pairs.slice(Math.max(0, first.index - CONTEXT), first.index), after: pairs.slice(end, end + CONTEXT) };
  }
  return result;
}
