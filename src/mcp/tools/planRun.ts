import type { PlanRunInput, PlanRunResult } from '../../agent/types.ts';
import { object } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, i, out, profile, s, selection, variantRef } from './parts.ts';

const alternative = out(
  {
    kind: { type: 'string', enum: ['describe', 'files', 'target', 'file'] },
    label: s,
    tier: { type: 'string', enum: ['exact', 'batched'] },
    strategy: s,
    count: i,
    addCount: i,
    dropCount: i,
    adds: arr(variantRef()),
    drops: arr(variantRef()),
    selection: anyObject,
  },
  ['kind', 'label', 'tier', 'strategy', 'count', 'addCount', 'dropCount', 'adds', 'drops', 'selection'],
);

const projectPlan = out(
  {
    projectId: s,
    label: s,
    tier: s,
    strategy: s,
    reason: s,
    commands: arr(s),
    selected: arr(variantRef()),
    dependencies: arr(variantRef()),
    extra: arr(variantRef()),
    plannedCount: i,
    agentBackedCount: i,
    estimate: anyObject,
    requires: arr(s),
    why: arr(out({ strategy: s, reason: s }, ['strategy', 'reason'])),
    alternatives: arr(alternative),
  },
  ['projectId', 'tier', 'commands', 'selected', 'dependencies', 'extra', 'plannedCount', 'requires'],
);

export default defineTool<PlanRunInput, PlanRunResult>({
  name: 'plan_run',
  title: 'Plan a run (dry run)',
  description:
    'What run_tests would do: planner tier, equivalent CLI commands, selected variants, dependencies, extra variants, cost estimate and which confirmations it needs. Runs only listings. For a widened or blocked plan, why lists each strategy tried and why it could not run the selection exactly, and alternatives gives up to 3 nearby selections that run exactly (the variants each adds or drops, and a selection to pass on); try one before allowExtra.',
  input: object({ selection, profile }, ['selection']),
  output: outputOf<PlanRunResult>()({ profile: s, projects: arr(projectPlan) }, ['profile', 'projects']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.planRun(a),
});
