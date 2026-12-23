// Model usage from report-1 (PRD FR-14, D15). Shapes from e2e 0.26 report-v1.schema.json:
//   agent step: kind "agent", metrics { modelCalls, ... } (required), model? { provider, model, calls,
//     inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, estimatedCostUsd?, tokenAccounting },
//     cache? { mode: self-finalized | agent-concluded | missed, replayedActions, totalActions,
//       recordedBy? { provider, model } }
//   run.usage { modelTokens, modelCachedTokens?, estimatedCostUsd?, ... }
// Verified against the schema and, for model and cache blocks, live e2e 0.26.0 reports (VSF-061).
// Usage is optional data: anything malformed marks the usage `incomplete`, never throws.
import { UNNAMED_MODEL, mergeModels } from '../../../model/modelUsage.ts';
import type { ModelUsage, RunUsage, TestUsage } from '../../../model/results.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
const money = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

const MAX_NAME = 200;
/** "provider/model" on one line, capped (project data shown in views); undefined unless both are given. */
function modelName(v: unknown): string | undefined {
  if (!isObject(v) || typeof v['provider'] !== 'string' || typeof v['model'] !== 'string') return undefined;
  return [...`${v['provider']}/${v['model']}`.replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME).join('');
}

/**
 * A model of a coding agent over ACP. Facts from `@e2e-dev/acp` (dist/executor.js, session.js): steps
 * carry adapterVersion "executor/<name>@1" with the default names claude-code, codex and acp; e2e's own
 * agent is "executor/e2e-default-agent@…". Judgments carry "executor/1" and recordings no version at
 * all, so there the provider tells: the agent's own name, "@agentclientprotocol/…" for both adapters.
 * A custom acp({ name }) with another provider name cannot be told apart and is not marked.
 */
function isAcp(v: unknown): boolean {
  if (!isObject(v)) return false;
  return (typeof v['provider'] === 'string' && v['provider'].startsWith('@agentclientprotocol/')) || (typeof v['adapterVersion'] === 'string' && /^executor\/(claude-code|codex|acp)@/.test(v['adapterVersion']));
}

export function emptyTestUsage(): TestUsage {
  return { agentSteps: 0, replayedSteps: 0, liveSteps: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, upperBound: false, models: [], incomplete: false };
}

function addModel(total: TestUsage, m: ModelUsage): void {
  total.models = mergeModels([total.models, [m]]);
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
  else if (cache?.['mode'] === 'self-finalized' || cache?.['mode'] === 'agent-concluded') {
    total.replayedSteps++;
    const recordedBy = modelName(cache['recordedBy']);
    if (recordedBy) addModel(total, { name: recordedBy, calls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 1, ...(isAcp(cache['recordedBy']) ? { acp: true as const } : {}) });
  }
  else if ((calls ?? 0) > 0) total.liveSteps++; // no cache record but the model was called → live

  const model = isObject(step['model']) ? step['model'] : undefined;
  if (!model) {
    if ((calls ?? 0) > 0) {
      total.incomplete = true;
      missingCost.value = true;
      // Listed all the same, so the models add up to the run's calls and its unknown cost shows.
      addModel(total, { name: UNNAMED_MODEL, calls: calls!, inputTokens: 0, outputTokens: 0, replayedSteps: 0 });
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
  const cost = money(model['estimatedCostUsd']);
  addModel(total, {
    name: modelName(model) ?? UNNAMED_MODEL,
    // e2e writes a model block only after a call, so an unreadable count is at least one call, not a replay.
    calls: Math.max(1, int(model['calls']) ?? calls ?? 1),
    inputTokens: int(model['inputTokens']) ?? 0,
    outputTokens: int(model['outputTokens']) ?? 0,
    replayedSteps: 0,
    ...(model['tokenAccounting'] === 'adapter-upper-bound' ? { upperBound: true as const } : {}),
    ...(isAcp(model) ? { acp: true as const } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {}),
  });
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
    models: mergeModels(tests.map((t) => t.models)),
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
