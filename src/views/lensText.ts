// CodeLens "last result" text (FR-20). Pure; fed from the run ledger.
import { FAILING, type LedgerResult, type LedgerRun } from '../history/ledger.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { formatMs, verdictGlyph } from './doc.ts';

export interface LatestResult {
  run: LedgerRun;
  result: LedgerResult;
}

/** Latest stored result per variant (cancelled runs' interrupted results do not replace a real one). */
export function latestResults(runs: readonly LedgerRun[]): Map<string, LatestResult> {
  const out = new Map<string, LatestResult>();
  for (const run of runs) for (const [id, result] of Object.entries(run.results)) if (result.verdict !== 'interrupted' || !out.has(id)) out.set(id, { run, result });
  return out;
}

const RANK: Record<string, number> = { failed: 6, 'timed-out': 6, errored: 5, unknown: 4, flaky: 3, interrupted: 2, passed: 1, skipped: 0 };

const age = (mins: number): string => (mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 1440 ? `${Math.floor(mins / 60)} h ago` : `${Math.floor(mins / 1440)} d ago`);

/** Lens text for a test's variants: the worst latest verdict, total duration, known cost and age. */
export function lastResultText(results: readonly LatestResult[], now: number): { text: string; runId: string } | undefined {
  if (results.length === 0) return undefined;
  const worst = results.reduce((a, b) => ((RANK[b.result.verdict] ?? 4) > (RANK[a.result.verdict] ?? 4) ? b : a));
  const failing = results.filter((r) => FAILING.has(r.result.verdict)).length;
  const verdict = results.length > 1 && failing ? `${failing}/${results.length} ${worst.result.verdict}` : worst.result.verdict;
  const ms = results.reduce((n, r) => n + (r.result.durationMs ?? 0), 0);
  // FR-14: a test that called a model without a reported cost makes the total unknown, never 0.
  const modelUsers = results.filter((r) => (r.result.modelCalls ?? 0) > 0 || r.result.costUsd !== undefined);
  const known = modelUsers.every((r) => r.result.costUsd !== undefined);
  const cost = modelUsers.length === 0 ? '' : ` · ${known ? formatUsd(modelUsers.reduce((n, r) => n + r.result.costUsd!, 0)) : 'cost unknown'}`;
  const newest = results.reduce((a, b) => (b.run.at > a.run.at ? b : a));
  const mins = Math.max(0, Math.round((now - new Date(newest.run.at).getTime()) / 60_000));
  return { text: `${verdictGlyph(worst.result.verdict)} ${verdict} · ${formatMs(ms)}${cost} · ${age(mins)}`, runId: newest.run.id };
}
