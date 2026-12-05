// Model usage from report-1 (PRD FR-14, D15). Shapes from e2e 0.26 report-v1.schema.json:
//   agent step: kind "agent", metrics { modelCalls, ... } (required), model? { provider, model, calls,
//     inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, estimatedCostUsd?, tokenAccounting },
//     cache? { mode: self-finalized | agent-concluded | missed, replayedActions, totalActions }
//   run.usage { modelTokens, modelCachedTokens?, estimatedCostUsd?, ... }
// Verified against the schema and synthetic fixtures only; no live-model capture yet (ADR 0001).
// Usage is optional data: anything malformed marks the usage `incomplete`, never throws.
import type { RunUsage, TestUsage } from '../../../model/results.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
const money = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

export function emptyTestUsage(): TestUsage {
  return { agentSteps: 0, replayedSteps: 0, liveSteps: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, upperBound: false, models: [], incomplete: false };
}

/** Adds one step to a running total; non-agent steps are ignored. */
export function addStep(total: TestUsage, step: unknown, missingCost: { value: boolean }): void {
  if (!isObject(step) || step['kind'] !== 'agent') return;
  total.agentSteps++;
  const metrics = isObject(step['metrics']) ? step['metrics'] : undefined;
  const calls = int(metrics?.['modelCalls']);
  if (calls === undefined) total.incomplete = true;
  else total.modelCalls += calls;

  const cache = isObject(step['cache']) ? step['cache'] : undefined;
  if (cache?.['mode'] === 'missed') total.liveSteps++;
  else if (cache?.['mode'] === 'self-finalized' || cache?.['mode'] === 'agent-concluded') total.replayedSteps++;
  else if ((calls ?? 0) > 0) total.liveSteps++; // no cache record but the model was called → live

  const model = isObject(step['model']) ? step['model'] : undefined;
  if (!model) {
    if ((calls ?? 0) > 0) {
      total.incomplete = true;
      missingCost.value = true;
    }
    return;
  }
  const add = (key: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens', required: boolean): void => {
    const n = int(model[key]);
    if (n === undefined) {
      if (required) total.incomplete = true;
      return;
    }
    total[key] += n;
  };
  add('inputTokens', true);
  add('outputTokens', true);
  add('cacheReadTokens', false);
  add('cacheWriteTokens', false);
  if (model['tokenAccounting'] === 'adapter-upper-bound') total.upperBound = true;
  const name = typeof model['provider'] === 'string' && typeof model['model'] === 'string' ? `${model['provider']}/${model['model']}` : undefined;
  if (name && !total.models.includes(name)) total.models.push(name);
  const cost = money(model['estimatedCostUsd']);
  if (cost === undefined) missingCost.value = true;
  else total.costUsd = (total.costUsd ?? 0) + cost;
}

/** Usage for one result from its attempts' steps (and serial members' steps). */
export function testUsage(stepLists: readonly unknown[][]): TestUsage | undefined {
  const total = emptyTestUsage();
  const missingCost = { value: false };
  for (const steps of stepLists) for (const s of steps) addStep(total, s, missingCost);
  if (total.agentSteps === 0) return undefined;
  if (missingCost.value) delete total.costUsd; // a partial sum would understate the cost
  total.models.sort();
  return total;
}

export function runUsage(run: Json, tests: readonly TestUsage[]): RunUsage {
  const u = isObject(run['usage']) ? run['usage'] : undefined;
  const out: RunUsage = {
    modelCalls: tests.reduce((n, t) => n + t.modelCalls, 0),
    inputTokens: tests.reduce((n, t) => n + t.inputTokens, 0),
    outputTokens: tests.reduce((n, t) => n + t.outputTokens, 0),
    upperBound: tests.some((t) => t.upperBound),
    incomplete: tests.some((t) => t.incomplete),
  };
  const modelTokens = int(u?.['modelTokens']);
  if (modelTokens !== undefined) out.modelTokens = modelTokens;
  const cached = int(u?.['modelCachedTokens']);
  if (cached !== undefined) out.modelCachedTokens = cached;
  // Prefer e2e's own run estimate; otherwise sum per-test costs only if every agent test has one.
  const runCost = money(u?.['estimatedCostUsd']);
  if (runCost !== undefined) out.costUsd = runCost;
  else if (tests.length > 0 && tests.every((t) => t.costUsd !== undefined)) out.costUsd = tests.reduce((n, t) => n + t.costUsd!, 0);
  return out;
}
