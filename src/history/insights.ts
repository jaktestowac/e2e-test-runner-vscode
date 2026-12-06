// Insights from the run ledger (FR-16..FR-18): flaky tests, duration outliers, run comparison, cost per
// test over time and the budget estimate. Pure; runs are oldest first (LedgerStore order).
// Cost rules (FR-14): a missing cost with model calls is unknown, never 0.
import type { VariantId } from '../model/types.ts';
import type { Verdict } from '../model/results.ts';
import { FAILING, PASSING, type LedgerResult, type LedgerRun } from './ledger.ts';

/** Last results of a variant, oldest first, at most `window`. Cancelled runs' "interrupted" results are left out. */
function timeline(runs: readonly LedgerRun[], window: number): Map<VariantId, { run: LedgerRun; result: LedgerResult }[]> {
  const out = new Map<VariantId, { run: LedgerRun; result: LedgerResult }[]>();
  for (const run of runs) {
    for (const [id, result] of Object.entries(run.results)) {
      if (result.verdict === 'interrupted' || result.verdict === 'unknown') continue;
      const list = out.get(id) ?? [];
      list.push({ run, result });
      out.set(id, list);
    }
  }
  for (const [id, list] of out) if (list.length > window) out.set(id, list.slice(list.length - window));
  return out;
}

const latestLabel = (list: readonly { result: LedgerResult }[]): string => list.at(-1)!.result.label;
const latestFile = (list: readonly { result: LedgerResult }[]): string | undefined => list.at(-1)!.result.file;

// ---- flaky tests ----

export interface FlakyTest {
  variantId: VariantId;
  label: string;
  file?: string;
  /** Results considered (passing or failing ones). */
  runs: number;
  /** Results e2e reported as flaky (passed on retry). */
  flaky: number;
  /** Changes between passing and failing from one run to the next. */
  flips: number;
  failed: number;
  /** Verdicts oldest first, for a compact history. */
  history: Verdict[];
}

export const FLAKY_WINDOW = 10;

/** A test is flaky when e2e reported it flaky at least once, or it flipped pass↔fail at least twice, in the window. */
export function flakyTests(runs: readonly LedgerRun[], window = FLAKY_WINDOW): FlakyTest[] {
  const out: FlakyTest[] = [];
  for (const [variantId, list] of timeline(runs, window)) {
    const considered = list.filter(({ result }) => PASSING.has(result.verdict) || FAILING.has(result.verdict));
    let flips = 0;
    for (let i = 1; i < considered.length; i++) if (PASSING.has(considered[i - 1]!.result.verdict) !== PASSING.has(considered[i]!.result.verdict)) flips++;
    const flaky = considered.filter(({ result }) => result.verdict === 'flaky').length;
    if (flaky === 0 && flips < 2) continue;
    const t: FlakyTest = {
      variantId,
      label: latestLabel(list),
      runs: considered.length,
      flaky,
      flips,
      failed: considered.filter(({ result }) => FAILING.has(result.verdict)).length,
      history: considered.map(({ result }) => result.verdict),
    };
    const file = latestFile(list);
    if (file !== undefined) t.file = file;
    out.push(t);
  }
  return out.sort((a, b) => b.flaky + b.flips - (a.flaky + a.flips) || a.label.localeCompare(b.label));
}

// ---- durations ----

export interface DurationStat {
  variantId: VariantId;
  label: string;
  file?: string;
  latestMs: number;
  /** Median of the earlier results with a duration (absent with fewer than `minHistory`). */
  medianMs?: number;
  samples: number;
}

export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function durationStats(runs: readonly LedgerRun[], window: number, minHistory: number): DurationStat[] {
  const out: DurationStat[] = [];
  for (const [variantId, list] of timeline(runs, window)) {
    const timed = list.filter(({ result }) => result.durationMs !== undefined && result.verdict !== 'skipped');
    if (timed.length === 0) continue;
    const latest = timed.at(-1)!.result.durationMs!;
    const earlier = timed.slice(0, -1).map(({ result }) => result.durationMs!);
    const s: DurationStat = { variantId, label: latestLabel(list), latestMs: latest, samples: timed.length };
    const file = latestFile(list);
    if (file !== undefined) s.file = file;
    if (earlier.length >= minHistory) s.medianMs = median(earlier);
    out.push(s);
  }
  return out;
}

/** The slowest tests by their latest duration. */
export function slowestTests(runs: readonly LedgerRun[], limit = 10, window = FLAKY_WINDOW): DurationStat[] {
  return durationStats(runs, window, 1)
    .sort((a, b) => b.latestMs - a.latestMs || a.label.localeCompare(b.label))
    .slice(0, limit);
}

/**
 * Latest duration at least `ratio` × the median of at least 3 earlier results, and at least `minDeltaMs`
 * slower. A median of 0 ms (instant errors) gives no ratio, so such tests are not regressions.
 */
export function durationRegressions(runs: readonly LedgerRun[], ratio = 1.5, minDeltaMs = 1000, window = FLAKY_WINDOW): DurationStat[] {
  return durationStats(runs, window, 3)
    .filter((s) => s.medianMs !== undefined && s.medianMs > 0 && s.latestMs >= s.medianMs * ratio && s.latestMs - s.medianMs >= minDeltaMs)
    .sort((a, b) => b.latestMs - b.medianMs! - (a.latestMs - a.medianMs!));
}

// ---- comparison ----

export interface ComparedTest {
  variantId: VariantId;
  label: string;
  file?: string;
  base?: LedgerResult;
  head?: LedgerResult;
}

export interface RunComparison {
  newFailures: ComparedTest[];
  fixed: ComparedTest[];
  stillFailing: ComparedTest[];
  /** In head only / in base only. */
  added: ComparedTest[];
  removed: ComparedTest[];
  /** Slower or faster by at least the ratio and absolute threshold. */
  slower: ComparedTest[];
  faster: ComparedTest[];
  /** Tests whose known cost changed. */
  costChanged: ComparedTest[];
  unchanged: number;
}

export function compareRuns(base: LedgerRun, head: LedgerRun, ratio = 1.5, minDeltaMs = 1000): RunComparison {
  const c: RunComparison = { newFailures: [], fixed: [], stillFailing: [], added: [], removed: [], slower: [], faster: [], costChanged: [], unchanged: 0 };
  const ids = [...new Set([...Object.keys(base.results), ...Object.keys(head.results)])];
  for (const id of ids) {
    const b = base.results[id];
    const h = head.results[id];
    const t: ComparedTest = { variantId: id, label: (h ?? b)!.label };
    const file = (h ?? b)!.file;
    if (file !== undefined) t.file = file;
    if (b) t.base = b;
    if (h) t.head = h;
    if (!b) {
      c.added.push(t);
      continue;
    }
    if (!h) {
      c.removed.push(t);
      continue;
    }
    const lists: ComparedTest[][] = [];
    const bFail = FAILING.has(b.verdict) || b.verdict === 'errored';
    const hFail = FAILING.has(h.verdict) || h.verdict === 'errored';
    if (!bFail && hFail) lists.push(c.newFailures);
    else if (bFail && PASSING.has(h.verdict)) lists.push(c.fixed);
    else if (bFail && hFail) lists.push(c.stillFailing);
    if (b.durationMs !== undefined && h.durationMs !== undefined) {
      const lo = Math.min(b.durationMs, h.durationMs);
      const hi = Math.max(b.durationMs, h.durationMs);
      if (hi - lo >= minDeltaMs && hi >= lo * ratio) lists.push(h.durationMs > b.durationMs ? c.slower : c.faster);
    }
    if (b.costUsd !== undefined && h.costUsd !== undefined && Math.abs(h.costUsd - b.costUsd) >= 0.0001) lists.push(c.costChanged);
    for (const list of lists) list.push(t);
    if (lists.length === 0) c.unchanged++;
  }
  const byLabel = (a: ComparedTest, b: ComparedTest): number => a.label.localeCompare(b.label);
  for (const list of [c.newFailures, c.fixed, c.stillFailing, c.added, c.removed, c.costChanged]) list.sort(byLabel);
  const delta = (t: ComparedTest): number => Math.abs((t.head?.durationMs ?? 0) - (t.base?.durationMs ?? 0));
  c.slower.sort((a, b) => delta(b) - delta(a));
  c.faster.sort((a, b) => delta(b) - delta(a));
  return c;
}

// ---- cost per test over time ----

export interface CostPoint {
  at: string;
  runId: string;
  /** undefined = unknown (the test called a model but e2e reported no cost). */
  costUsd?: number;
  tokens: number;
  modelCalls: number;
}

export interface CostSeries {
  variantId: VariantId;
  label: string;
  points: CostPoint[];
  /** Sum of known costs. */
  knownUsd: number;
  unknownPoints: number;
}

/** Tests that used a model, with their cost per run (oldest first), most expensive first. */
export function costSeries(runs: readonly LedgerRun[], limit = 15): CostSeries[] {
  const byId = new Map<VariantId, CostSeries>();
  for (const run of runs) {
    for (const [id, r] of Object.entries(run.results)) {
      if ((r.modelCalls ?? 0) === 0 && (r.tokens ?? 0) === 0 && r.costUsd === undefined) continue;
      const s = byId.get(id) ?? { variantId: id, label: r.label, points: [], knownUsd: 0, unknownPoints: 0 };
      const p: CostPoint = { at: run.at, runId: run.id, tokens: r.tokens ?? 0, modelCalls: r.modelCalls ?? 0 };
      if (r.costUsd !== undefined) {
        p.costUsd = r.costUsd;
        s.knownUsd += r.costUsd;
      } else s.unknownPoints++;
      s.label = r.label;
      s.points.push(p);
      byId.set(id, s);
    }
  }
  return [...byId.values()].sort((a, b) => b.knownUsd - a.knownUsd || b.points.length - a.points.length || a.label.localeCompare(b.label)).slice(0, limit);
}

/** Eight-level text sparkline (accessible text; unknown points are "?"). */
export function sparkline(values: readonly (number | undefined)[]): string {
  const known = values.filter((v): v is number => v !== undefined);
  const max = Math.max(0, ...known);
  const bars = '▁▂▃▄▅▆▇█';
  return values.map((v) => (v === undefined ? '?' : max === 0 ? bars[0] : bars[Math.min(7, Math.round((v / max) * 7))])).join('');
}

// ---- budget estimate (FR-18) ----

export interface CostEstimate {
  /** Sum of the highest known cost per planned test. */
  knownUsd: number;
  /** Planned tests with a known cost. */
  priced: number;
  /** Planned tests that called a model with unknown cost in every stored run. */
  unknown: number;
  /** Planned tests with no stored model usage (never run, or never used a model). */
  unseen: number;
}

/** Estimate for a run of `planned`: per test the highest cost seen in stored runs (conservative). */
export function estimateCost(runs: readonly LedgerRun[], planned: readonly VariantId[]): CostEstimate {
  const est: CostEstimate = { knownUsd: 0, priced: 0, unknown: 0, unseen: 0 };
  for (const id of planned) {
    let max: number | undefined;
    let usedModel = false;
    for (const run of runs) {
      const r = run.results[id];
      if (!r) continue;
      if ((r.modelCalls ?? 0) > 0 || r.costUsd !== undefined) usedModel = true;
      if (r.costUsd !== undefined) max = Math.max(max ?? 0, r.costUsd);
    }
    if (max !== undefined) {
      est.knownUsd += max;
      est.priced++;
    } else if (usedModel) est.unknown++;
    else est.unseen++;
  }
  return est;
}

/** True when the estimate is above a positive budget (0 = off). */
export const overBudget = (est: CostEstimate, budgetUsd: number): boolean => budgetUsd > 0 && est.knownUsd > budgetUsd;
