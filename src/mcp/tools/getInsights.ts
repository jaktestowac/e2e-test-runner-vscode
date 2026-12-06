import type { Insights, InsightsInput } from '../../agent/types.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, i, limit, n, out, variantRef } from './parts.ts';

export default defineTool<InsightsInput, Insights>({
  name: 'get_insights',
  title: 'Test insights',
  description: 'Flaky tests, slowest tests and model cost over the stored runs of a project.',
  input: object({ projectId: str(), window: int(1), limit }, ['projectId']),
  output: outputOf<Insights>()({ runs: i, flaky: arr(variantRef()), slowest: arr(variantRef()), cost: out({ totalKnownUsd: n, perRun: arr(anyObject), topTests: arr(variantRef()) }, ['totalKnownUsd', 'perRun', 'topTests']) }, ['runs', 'flaky', 'slowest', 'cost']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.getInsights(a),
});
