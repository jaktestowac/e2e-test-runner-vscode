import type { Stats, StatsInput } from '../../agent/types.ts';
import { array, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, i, out, s } from './parts.ts';

export default defineTool<StatsInput, Stats>({
  name: 'get_stats',
  title: 'Test statistics',
  description: 'Counts from `e2e list` (imports test files, runs no test): tests, variants by kind and disposition, targets, agents, serial groups, sessions, and breakdowns by tag, top-level describe and folder (file on request).',
  input: object({ projectId: str(), breakdowns: array({ type: 'string', enum: ['tag', 'describe', 'file', 'folder'] }, undefined, 'Breakdowns to include (default tag, describe, folder)') }),
  output: outputOf<Stats>()({ projects: arr(out({ projectId: s, label: s, tests: i, variants: anyObject }, ['projectId', 'label', 'tests', 'variants'])), totals: out({ projects: i, tests: i, variants: i, skipped: i }, ['projects', 'tests', 'variants', 'skipped']) }, ['projects', 'totals']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.getStats(a),
});
