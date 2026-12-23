// Run ledger (FR-16): one compact entry per project per run, kept in workspace state so run history,
// reports, comparison and insights (FR-16..FR-18) survive Clean Old Runs. No vscode imports.
// Built from the report's results (never console text); verdicts keep e2e's nuance (flaky, timed-out).
import { isRecord } from '../model/guards.ts';
import type { ModelUsage, NormalizedResult, RunUsage, Verdict } from '../model/results.ts';
import type { ProjectId, VariantId } from '../model/types.ts';

export interface LedgerResult {
  /** "describe › test [target]" as shown when the run happened. */
  label: string;
  /** Project-relative POSIX path of the test file. */
  file?: string;
  verdict: Verdict;
  durationMs?: number;
  /** Number of attempts e2e made (1 = no retry). */
  attempts: number;
  /** Model usage of this test, when it used agents. */
  modelCalls?: number;
  tokens?: number;
  /** Absent with model calls = unknown cost (never 0). */
  costUsd?: number;
  /** Names of the models called, or whose recorded steps were replayed (absent in entries from before VSF-061). */
  models?: string[];
  /** Run folder id (one invocation) holding this result's evidence. */
  folder: string;
}

export interface LedgerUsage {
  modelCalls: number;
  tokens: number;
  costUsd?: number;
  upperBound: boolean;
  /** Absent in entries from before VSF-061: not known, which is not the same as none. */
  models?: ModelUsage[];
}

export interface LedgerRun {
  /** Unique entry id: the first invocation's run folder id. */
  id: string;
  projectId: ProjectId;
  projectLabel: string;
  /** ISO time the run was requested. */
  at: string;
  profileId: string;
  profileLabel: string;
  cancelled: boolean;
  /** Run folder ids (one per invocation). */
  folders: string[];
  results: Record<VariantId, LedgerResult>;
  usage?: LedgerUsage;
  /** Who started the run; absent = the extension (entries from before ADR 0002). */
  source?: 'vscode' | 'agent';
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  errored: number;
  /** Sum of test durations (not wall time). */
  durationMs: number;
}

export const FAILING: ReadonlySet<Verdict> = new Set(['failed', 'timed-out']);
export const PASSING: ReadonlySet<Verdict> = new Set(['passed', 'flaky']);
/** Verdicts that need triage: the ones `summarize` counts as failed or errored (unknown counts as errored). */
export const TRIAGED: ReadonlySet<Verdict> = new Set(['failed', 'timed-out', 'errored', 'unknown']);

/** Verdicts that count against the pass rate: failed, timed-out and errored (unknown is not decided). */
export const BROKEN = (v: Verdict): boolean => FAILING.has(v) || v === 'errored';

/** A result that passed or failed for real: the ones a pass rate, a fail count or a "results" total counts. */
export const DECIDED = (v: Verdict): boolean => PASSING.has(v) || BROKEN(v);

/**
 * passed + flaky over passed + flaky + failed + timed-out + errored; undefined with none of those.
 * The one rule for "pass rate": get_test_history (per test) and the insights trend (per run) use it.
 */
export function passRate(verdicts: readonly Verdict[]): number | undefined {
  let passed = 0;
  let decided = 0;
  for (const v of verdicts) {
    if (!DECIDED(v)) continue;
    decided++;
    if (PASSING.has(v)) passed++;
  }
  return decided > 0 ? passed / decided : undefined;
}

export interface LatestResult {
  run: LedgerRun;
  result: LedgerResult;
}

/**
 * Latest stored result per variant, runs given oldest first. A cancelled run's `interrupted` result does not
 * replace a real one. The one rule for "last result": CodeLens, list_tests and get_test_details use it.
 */
export function latestResults(runs: readonly LedgerRun[]): Map<VariantId, LatestResult> {
  const out = new Map<VariantId, LatestResult>();
  for (const run of runs) for (const [id, result] of Object.entries(run.results)) if (result.verdict !== 'interrupted' || !out.has(id)) out.set(id, { run, result });
  return out;
}

/** The five counts of a run summary (not the run session's `Outcome`). */
export type OutcomeKey = 'passed' | 'flaky' | 'failed' | 'skipped' | 'errored';

/**
 * The count a verdict goes into: timed-out counts as failed, interrupted as skipped, unknown as errored.
 * The one rule for outcome counts: `summarize` and every breakdown of a run use it.
 */
export function outcomeOf(v: Verdict): OutcomeKey {
  if (v === 'passed' || v === 'flaky') return v;
  if (FAILING.has(v)) return 'failed';
  return v === 'skipped' || v === 'interrupted' ? 'skipped' : 'errored';
}

export function summarize(run: LedgerRun): RunSummary {
  const s: RunSummary = { total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0, errored: 0, durationMs: 0 };
  for (const r of Object.values(run.results)) {
    s.total++;
    s.durationMs += r.durationMs ?? 0;
    s[outcomeOf(r.verdict)]++;
  }
  return s;
}

/** "describe › test [target]" (agent added when not the default). */
export const ledgerLabel = (v: { titlePath: readonly string[]; target: string; agent: string }): string => `${v.titlePath.join(' › ')} [${v.agent === 'default' ? v.target : `${v.target} · ${v.agent}`}]`;

/** The ledger entry of one test result: verdict from the report, else `fallback` (no result was reported). */
export function ledgerResult(label: string, file: string | undefined, folder: string, fallback: Verdict, report: NormalizedResult | undefined): LedgerResult {
  const out: LedgerResult = { label, verdict: report?.verdict ?? fallback, attempts: Math.max(1, report?.attempts.length ?? 1), folder };
  if (file !== undefined) out.file = file;
  if (report?.durationMs !== undefined) out.durationMs = report.durationMs;
  const u = report?.usage;
  if (u) {
    out.modelCalls = u.modelCalls;
    out.tokens = u.inputTokens + u.outputTokens;
    if (u.costUsd !== undefined) out.costUsd = u.costUsd;
    if (u.models.length) out.models = u.models.map((m) => m.name);
  }
  return out;
}

export function ledgerUsage(u: RunUsage): LedgerUsage {
  const out: LedgerUsage = { modelCalls: u.modelCalls, tokens: u.inputTokens + u.outputTokens, upperBound: u.upperBound, models: u.models };
  if (u.costUsd !== undefined) out.costUsd = u.costUsd;
  return out;
}

/** Adds `run` (replacing an entry with the same id) and keeps the newest `maxPerProject` per project. Oldest first. */
export function addRun(runs: readonly LedgerRun[], run: LedgerRun, maxPerProject: number): LedgerRun[] {
  const all = [...runs.filter((r) => r.id !== run.id), run].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const kept: LedgerRun[] = [];
  const counts = new Map<ProjectId, number>();
  for (let i = all.length - 1; i >= 0; i--) {
    const r = all[i]!;
    const n = counts.get(r.projectId) ?? 0;
    if (n >= maxPerProject) continue;
    counts.set(r.projectId, n + 1);
    kept.unshift(r);
  }
  return kept;
}

/** Runs of one project, oldest first. */
export const runsOf = (runs: readonly LedgerRun[], projectId: ProjectId): LedgerRun[] => runs.filter((r) => r.projectId === projectId);

/** The run before `run` in the same project, if any. */
export function previousRun(runs: readonly LedgerRun[], run: LedgerRun): LedgerRun | undefined {
  const same = runsOf(runs, run.projectId);
  const i = same.findIndex((r) => r.id === run.id);
  return i > 0 ? same[i - 1] : undefined;
}

// ---- validation of stored data (older versions, hand edits) ----

const VERDICTS: ReadonlySet<string> = new Set(['passed', 'failed', 'flaky', 'skipped', 'timed-out', 'interrupted', 'errored', 'unknown']);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const optNum = (v: unknown): boolean => v === undefined || num(v);

function isLedgerResult(v: unknown): v is LedgerResult {
  return (
    isRecord(v) &&
    typeof v['label'] === 'string' &&
    (v['file'] === undefined || typeof v['file'] === 'string') &&
    typeof v['verdict'] === 'string' &&
    VERDICTS.has(v['verdict']) &&
    num(v['attempts']) &&
    typeof v['folder'] === 'string' &&
    optNum(v['durationMs']) &&
    optNum(v['modelCalls']) &&
    optNum(v['tokens']) &&
    optNum(v['costUsd'])
  );
}

const isModelUsage = (v: unknown): v is ModelUsage =>
  isRecord(v) && typeof v['name'] === 'string' && num(v['calls']) && num(v['inputTokens']) && num(v['outputTokens']) && num(v['replayedSteps']) && optNum(v['costUsd']);

/** `v` without its `models` when they are malformed: the names are extra, the rest stays usable. */
function checkedModels<T extends { models?: unknown[] }>(v: T, ok: (m: unknown) => boolean): T {
  if (v.models === undefined || (Array.isArray(v.models) && v.models.every(ok))) return v;
  const rest = { ...v };
  delete rest.models;
  return rest;
}

/** A stored run, with malformed results dropped; undefined when the entry itself is unusable. */
export function readLedgerRun(v: unknown): LedgerRun | undefined {
  if (!isRecord(v)) return undefined;
  for (const k of ['id', 'projectId', 'projectLabel', 'at', 'profileId', 'profileLabel']) if (typeof v[k] !== 'string') return undefined;
  if (typeof v['cancelled'] !== 'boolean' || !Array.isArray(v['folders']) || !v['folders'].every((f) => typeof f === 'string') || !isRecord(v['results'])) return undefined;
  const results: Record<VariantId, LedgerResult> = {};
  for (const [id, r] of Object.entries(v['results'])) if (isLedgerResult(r)) results[id] = checkedModels(r, (m) => typeof m === 'string');
  const run = { ...(v as unknown as LedgerRun), results };
  const u = v['usage'];
  if (u !== undefined && !(isRecord(u) && num(u['modelCalls']) && num(u['tokens']) && optNum(u['costUsd']) && typeof u['upperBound'] === 'boolean')) delete run.usage;
  else if (run.usage) run.usage = checkedModels(run.usage, isModelUsage);
  if (v['source'] !== undefined && v['source'] !== 'vscode' && v['source'] !== 'agent') delete run.source;
  return run;
}
