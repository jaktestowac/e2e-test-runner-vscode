// Which models a test or a run used (VSF-061). The one place that adds up usage per model.
import type { ModelUsage } from './results.ts';

/**
 * Sums usage per model, sorted by name. Cost follows FR-14: once a part that called the model has no
 * cost, that model's cost is unknown (absent), never a partial sum.
 */
export function mergeModels(lists: readonly (readonly ModelUsage[])[]): ModelUsage[] {
  const byName = new Map<string, ModelUsage>();
  const unknownCost = new Set<string>();
  for (const m of lists.flat()) {
    const sum = byName.get(m.name) ?? { name: m.name, calls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 0 };
    sum.calls += m.calls;
    sum.inputTokens += m.inputTokens;
    sum.outputTokens += m.outputTokens;
    sum.replayedSteps += m.replayedSteps;
    if (m.upperBound) sum.upperBound = true;
    if (m.acp) sum.acp = true;
    if (m.costUsd !== undefined) sum.costUsd = (sum.costUsd ?? 0) + m.costUsd;
    else if (m.calls > 0) unknownCost.add(m.name);
    byName.set(m.name, sum);
  }
  for (const name of unknownCost) delete byName.get(name)!.costUsd;
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Stands in for the name when the report shows model calls but not which model made them. */
export const UNNAMED_MODEL = '(model not reported)';

/** The name, marked when the model ran in a coding agent over ACP. */
export const modelLabel = (m: Pick<ModelUsage, 'name' | 'acp'>): string => (m.acp ? `${m.name} (ACP)` : m.name);

/** "3 calls", or "3 turns" for ACP: the protocol reports prompt turns, not the model requests inside them. */
export function callsText(m: Pick<ModelUsage, 'calls' | 'acp'>): string {
  const unit = m.acp ? 'turn' : 'call';
  return `${m.calls.toLocaleString('en-US')} ${unit}${m.calls === 1 ? '' : 's'}`;
}

/** Labels for bare names (stored per test) from the usage that says which of them ran over ACP. */
export function modelLabels(lists: readonly (readonly Pick<ModelUsage, 'name' | 'acp'>[])[]): (name: string) => string {
  const acp = new Set(lists.flat().flatMap((m) => (m.acp ? [m.name] : [])));
  return (name) => modelLabel({ name, ...(acp.has(name) ? { acp: true as const } : {}) });
}

/** "openai/x, anthropic/y (replayed)": a model that was not called, only its recorded steps ran, is marked. */
export const modelNames = (models: readonly ModelUsage[]): string => models.map((m) => (m.calls === 0 ? `${modelLabel(m)} (replayed)` : modelLabel(m))).join(', ');
