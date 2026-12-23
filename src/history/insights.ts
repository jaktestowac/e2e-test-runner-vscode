// Insights from the run ledger (FR-16..FR-18): flaky tests, duration outliers, run comparison, cost per
// test over time and the budget estimate. Pure; runs are oldest first (LedgerStore order).
// Cost rules (FR-14): a missing cost with model calls is unknown, never 0.
import type { VariantId } from '../model/types.ts';
import type { Verdict } from '../model/results.ts';
import { folderOf } from '../model/paths.ts';
import { BROKEN, DECIDED, FAILING, PASSING, passRate, summarize, type LedgerResult, type LedgerRun, type RunSummary } from './ledger.ts';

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
  /** Median and nearest-rank 95th percentile of every result with a duration in the window, the latest included. */
  p50Ms: number;
  p95Ms: number;
  samples: number;
}

export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Nearest-rank percentile of a non-empty list. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

function durationStats(runs: readonly LedgerRun[], window: number, minHistory: number): DurationStat[] {
  const out: DurationStat[] = [];
  for (const [variantId, list] of timeline(runs, window)) {
    const timed = list.filter(({ result }) => result.durationMs !== undefined && result.verdict !== 'skipped');
    if (timed.length === 0) continue;
    const latest = timed.at(-1)!.result.durationMs!;
    const earlier = timed.slice(0, -1).map(({ result }) => result.durationMs!);
    const all = timed.map(({ result }) => result.durationMs!);
    const s: DurationStat = { variantId, label: latestLabel(list), latestMs: latest, p50Ms: median(all), p95Ms: percentile(all, 95), samples: timed.length };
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
  /** Every model the stored runs name for this test, sorted (none in runs from before VSF-061). */
  models: string[];
}

/** Tests that used a model, with their cost per run (oldest first), most expensive first. */
export function costSeries(runs: readonly LedgerRun[], limit = 15): CostSeries[] {
  const byId = new Map<VariantId, CostSeries>();
  for (const run of runs) {
    for (const [id, r] of Object.entries(run.results)) {
      if ((r.modelCalls ?? 0) === 0 && (r.tokens ?? 0) === 0 && r.costUsd === undefined) continue;
      const s = byId.get(id) ?? { variantId: id, label: r.label, points: [], knownUsd: 0, unknownPoints: 0, models: [] };
      const p: CostPoint = { at: run.at, runId: run.id, tokens: r.tokens ?? 0, modelCalls: r.modelCalls ?? 0 };
      if (r.costUsd !== undefined) {
        p.costUsd = r.costUsd;
        s.knownUsd += r.costUsd;
      } else s.unknownPoints++;
      s.label = r.label;
      s.points.push(p);
      s.models = [...new Set([...s.models, ...(r.models ?? [])])].sort();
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

// ---- duration histogram, most-failing tests, files and folders (VSF-053) ----

/** Upper bounds (ms, exclusive) of the duration buckets; the last bucket has none. */
const BUCKETS: readonly { below: number; label: string }[] = [
  { below: 1000, label: '< 1 s' },
  { below: 2000, label: '1–2 s' },
  { below: 5000, label: '2–5 s' },
  { below: 10_000, label: '5–10 s' },
  { below: 30_000, label: '10–30 s' },
  { below: 60_000, label: '30–60 s' },
  { below: Infinity, label: '≥ 1 min' },
];

/** How many tests fall into each duration bucket, by their latest duration (the slowest-tests rule). */
export function durationHistogram(runs: readonly LedgerRun[], window = FLAKY_WINDOW): { label: string; tests: number }[] {
  const out = BUCKETS.map((b) => ({ label: b.label, tests: 0 }));
  for (const s of durationStats(runs, window, 1)) {
    // A duration that is not a number matches no bucket and is left out instead of failing the view.
    const bucket = out[BUCKETS.findIndex((b) => s.latestMs < b.below)];
    if (bucket) bucket.tests++;
  }
  return out;
}

export interface FailingTest {
  variantId: VariantId;
  label: string;
  file?: string;
  /** Results that passed, were flaky, failed, timed out or errored (the pass-rate rule). */
  decided: number;
  /** Of those: failed, timed out or errored. */
  failed: number;
  /** Decided verdicts oldest first, at most the last 10. */
  history: Verdict[];
  /** Time of the newest failing result. */
  lastFailedAt: string;
}

/** Tests with at least one failing result in the stored runs, most failures first. */
export function mostFailing(runs: readonly LedgerRun[], limit = 10): FailingTest[] {
  const out: FailingTest[] = [];
  for (const [variantId, list] of timeline(runs, Infinity)) {
    const decided = list.filter(({ result }) => DECIDED(result.verdict));
    const failing = decided.filter(({ result }) => BROKEN(result.verdict));
    if (failing.length === 0) continue;
    const t: FailingTest = {
      variantId,
      label: latestLabel(list),
      decided: decided.length,
      failed: failing.length,
      history: decided.slice(-FLAKY_WINDOW).map(({ result }) => result.verdict),
      lastFailedAt: failing.at(-1)!.run.at,
    };
    const file = latestFile(list);
    if (file !== undefined) t.file = file;
    out.push(t);
  }
  return out.sort((a, b) => b.failed - a.failed || b.failed / b.decided - a.failed / a.decided || a.label.localeCompare(b.label)).slice(0, limit);
}

export interface GroupStat {
  /** File path or folder. */
  key: string;
  /** Tests (variants) with a stored result in the group. */
  tests: number;
  /** Decided, failing and flaky results over the stored runs. */
  decided: number;
  failed: number;
  flaky: number;
  /** Sum of the tests' latest durations: what one full pass of the group costs now. */
  latestMs: number;
}

/**
 * Failures, flaky results and test time per file (or per folder), most failures first, then slowest.
 * A result is counted under the file its test had in that run; tests without a file are left out.
 */
export function groupStats(runs: readonly LedgerRun[], by: 'file' | 'folder'): GroupStat[] {
  const keyOf = (file: string): string => (by === 'file' ? file : folderOf(file));
  const groups = new Map<string, GroupStat & { ids: Set<VariantId> }>();
  const group = (file: string) => {
    const key = keyOf(file);
    const g = groups.get(key) ?? { key, tests: 0, decided: 0, failed: 0, flaky: 0, latestMs: 0, ids: new Set<VariantId>() };
    groups.set(key, g);
    return g;
  };
  for (const run of runs) {
    for (const [id, r] of Object.entries(run.results)) {
      if (r.file === undefined) continue;
      const g = group(r.file);
      g.ids.add(id);
      if (!DECIDED(r.verdict)) continue;
      g.decided++;
      if (BROKEN(r.verdict)) g.failed++;
      else if (r.verdict === 'flaky') g.flaky++;
    }
  }
  for (const s of durationStats(runs, FLAKY_WINDOW, 1)) if (s.file !== undefined) group(s.file).latestMs += s.latestMs;
  return [...groups.values()]
    .map(({ ids, ...g }) => ({ ...g, tests: ids.size }))
    .sort((a, b) => b.failed - a.failed || b.flaky - a.flaky || b.latestMs - a.latestMs || a.key.localeCompare(b.key));
}

// ---- per-run trend (VSF-051) ----

export interface RunTrendPoint {
  run: LedgerRun;
  summary: RunSummary;
  /** 0..1 by the ledger's pass-rate rule; undefined when no result of the run is decided. */
  passRate?: number;
  /** USD; 'unknown' = model calls without a cost (never 0); 'none' = the run stored no usage. */
  cost: number | 'unknown' | 'none';
}

/** One point per stored run, in the order given (oldest first). */
export function runTrend(runs: readonly LedgerRun[]): RunTrendPoint[] {
  return runs.map((run) => {
    const rate = passRate(Object.values(run.results).map((r) => r.verdict));
    const u = run.usage;
    const cost = !u ? 'none' : u.costUsd !== undefined ? u.costUsd : u.modelCalls > 0 ? 'unknown' : 0;
    return { run, summary: summarize(run), ...(rate !== undefined ? { passRate: rate } : {}), cost };
  });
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
