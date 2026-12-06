import type { Regressions, RegressionsInput } from '../../agent/types.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, i, limit, n, variantRef } from './parts.ts';

export default defineTool<RegressionsInput, Regressions>({
  name: 'get_regressions',
  title: 'Duration regressions',
  description: 'Tests whose latest duration is well above the median of their earlier runs (default: 1.5× and at least 1 s slower, 3+ earlier runs), largest slowdown first.',
  input: object(
    {
      projectId: str(),
      window: int(2, undefined, 'Runs to consider per test (default 10)'),
      ratio: { type: 'number', minimum: 1, description: 'Latest ÷ median at least this (default 1.5)' },
      minDeltaMs: int(0, undefined, 'And at least this many ms slower (default 1000)'),
      limit,
    },
    ['projectId'],
  ),
  output: outputOf<Regressions>()({ runs: i, regressions: arr(variantRef({ latestMs: n, medianMs: n, ratio: n, samples: i }, ['latestMs', 'medianMs', 'ratio', 'samples'])) }, ['runs', 'regressions']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.getRegressions(a),
});
