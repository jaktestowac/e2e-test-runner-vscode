// History of one test variant (VSF-030): its stored results newest first, and aggregates per profile
// so a live failure never counts against replay runs. Pure; no vscode imports.
import type { Verdict } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import { median } from './insights.ts';
import { FAILING, PASSING, type LedgerRun } from './ledger.ts';

export interface HistoryEntry {
  runId: string;
  at: string;
  verdict: Verdict;
  durationMs?: number;
  attempts: number;
  costUsd?: number;
  profile: string;
  source: 'vscode' | 'agent';
}

export interface HistoryAggregate {
  results: number;
  /** passed + flaky over passed + flaky + failed + timed-out + errored; undefined with none of those. */
  passRate?: number;
  flaky: number;
  medianMs?: number;
  p95Ms?: number;
  /** The newest result that passed (or was flaky). */
  lastPassed?: { runId: string; at: string };
  /** The first failing result after lastPassed (when the test broke). */
  firstFailureAfter?: { runId: string; at: string };
}

const BROKEN = (v: Verdict): boolean => FAILING.has(v) || v === 'errored';
const NO_DURATION: ReadonlySet<Verdict> = new Set(['skipped', 'interrupted', 'unknown']);

/** Nearest-rank percentile of a non-empty list. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

/** Aggregates over entries given newest first. */
export function aggregate(entries: readonly HistoryEntry[]): HistoryAggregate {
  const decided = entries.filter((e) => PASSING.has(e.verdict) || BROKEN(e.verdict));
  const passed = decided.filter((e) => PASSING.has(e.verdict)).length;
  // Same rule as the duration insights: skipped, interrupted and unknown results have no real duration.
  const durations = entries.filter((e) => e.durationMs !== undefined && !NO_DURATION.has(e.verdict)).map((e) => e.durationMs!);
  const lastPassedIdx = entries.findIndex((e) => PASSING.has(e.verdict));
  const out: HistoryAggregate = { results: entries.length, flaky: entries.filter((e) => e.verdict === 'flaky').length };
  if (decided.length > 0) out.passRate = passed / decided.length;
  if (durations.length > 0) {
    out.medianMs = median(durations);
    out.p95Ms = percentile(durations, 95);
  }
  if (lastPassedIdx >= 0) {
    const p = entries[lastPassedIdx]!;
    out.lastPassed = { runId: p.runId, at: p.at };
    // Newer entries sit before it; the first failure after it is the oldest broken one among them.
    const after = entries.slice(0, lastPassedIdx).filter((e) => BROKEN(e.verdict)).at(-1);
    if (after) out.firstFailureAfter = { runId: after.runId, at: after.at };
  }
  return out;
}

/**
 * The variant's results, newest first (at most `limit`), optionally of one profile, with aggregates
 * per profile. Each profile's aggregate covers its own `limit` newest results, so many recent live
 * runs never push the replay runs out of their aggregate. `total` counts every stored result (all profiles).
 */
export function testHistory(runs: readonly LedgerRun[], variantId: VariantId, limit: number, profile?: string): { entries: HistoryEntry[]; byProfile: Record<string, HistoryAggregate>; total: number } {
  const all: HistoryEntry[] = [];
  const newestFirst = [...runs].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  for (const run of newestFirst) {
    const r = run.results[variantId];
    if (!r) continue;
    all.push({ runId: run.id, at: run.at, verdict: r.verdict, ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), attempts: r.attempts, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}), profile: run.profileId, source: run.source ?? 'vscode' });
  }
  const wanted = profile === undefined ? all : all.filter((e) => e.profile === profile);
  const byProfile: Record<string, HistoryAggregate> = {};
  for (const p of new Set(wanted.map((e) => e.profile))) byProfile[p] = aggregate(wanted.filter((e) => e.profile === p).slice(0, limit));
  return { entries: wanted.slice(0, limit), byProfile, total: all.length };
}
