// Models over the stored runs of a project (VSF-061), from the run ledger only. Pure.
// Calls, tokens and cost come from each run's per-model usage; tests and pass rates from the results,
// which name their models but do not split usage between them.
import type { Verdict } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import { passRate, type LedgerRun } from './ledger.ts';

export interface ModelTotals {
  name: string;
  /** Runs that called the model. */
  runs: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  replayedSteps: number;
  /** Sum of the known costs; `unknownCostRuns` runs called the model without one (never counted as 0). */
  knownUsd: number;
  unknownCostRuns: number;
  /** Some of its tokens are an upper bound. */
  upperBound: boolean;
  /** Ran in a coding agent over ACP: its calls are prompt turns. */
  acp?: true;
  /** Last run that called the model or replayed its steps. */
  lastAt: string;
  /** Tests whose results name the model. */
  tests: number;
  /** Of those results; undefined with no decided result. */
  passRate?: number;
}

export interface ModelTest {
  model: string;
  variantId: VariantId;
  label: string;
  results: number;
  passRate?: number;
  last: Verdict;
}

export interface ModelSummary {
  /** Most calls first. */
  models: ModelTotals[];
  /** One row per test and model, ordered by test, so the models of one test are next to each other. */
  tests: ModelTest[];
  /** Runs that made model calls but were stored before models were recorded. */
  unnamedRuns: number;
}

/** @param runs stored runs of one project, oldest first */
export function modelSummary(runs: readonly LedgerRun[]): ModelSummary {
  const totals = new Map<string, ModelTotals>();
  const tests = new Map<string, Map<VariantId, { label: string; verdicts: Verdict[] }>>();
  let unnamedRuns = 0;
  for (const run of runs) {
    if (run.usage && !run.usage.models && run.usage.modelCalls > 0) unnamedRuns++;
    for (const m of run.usage?.models ?? []) {
      const t = totals.get(m.name) ?? { name: m.name, runs: 0, calls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 0, knownUsd: 0, unknownCostRuns: 0, upperBound: false, lastAt: run.at, tests: 0 };
      t.calls += m.calls;
      t.inputTokens += m.inputTokens;
      t.outputTokens += m.outputTokens;
      t.replayedSteps += m.replayedSteps;
      t.lastAt = run.at;
      t.upperBound ||= m.upperBound === true;
      if (m.acp) t.acp = true;
      if (m.calls > 0) {
        t.runs++;
        if (m.costUsd === undefined) t.unknownCostRuns++;
      }
      t.knownUsd += m.costUsd ?? 0;
      totals.set(m.name, t);
    }
    for (const [id, r] of Object.entries(run.results)) {
      for (const name of r.models ?? []) {
        const byTest = tests.get(name) ?? new Map<VariantId, { label: string; verdicts: Verdict[] }>();
        const t = byTest.get(id) ?? { label: r.label, verdicts: [] };
        t.label = r.label;
        t.verdicts.push(r.verdict);
        byTest.set(id, t);
        tests.set(name, byTest);
      }
    }
  }
  const rate = (verdicts: readonly Verdict[]): { passRate?: number } => {
    const p = passRate(verdicts);
    return p === undefined ? {} : { passRate: p };
  };
  const models = [...totals.values()].map((t): ModelTotals => {
    const own = [...(tests.get(t.name)?.values() ?? [])];
    return { ...t, tests: own.length, ...rate(own.flatMap((x) => x.verdicts)) };
  });
  models.sort((a, b) => b.calls - a.calls || b.replayedSteps - a.replayedSteps || a.name.localeCompare(b.name));
  const rows = [...tests].flatMap(([model, byTest]) => [...byTest].map(([variantId, t]): ModelTest => ({ model, variantId, label: t.label, results: t.verdicts.length, ...rate(t.verdicts), last: t.verdicts.at(-1)! })));
  rows.sort((a, b) => a.label.localeCompare(b.label) || a.variantId.localeCompare(b.variantId) || a.model.localeCompare(b.model));
  return { models, tests: rows, unnamedRuns };
}
