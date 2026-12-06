import type { CompareInput, Comparison } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, i, n, variantRef } from './parts.ts';

export default defineTool<CompareInput, Comparison>({
  name: 'compare_runs',
  title: 'Compare two runs',
  description: 'New failures, fixed, still failing, added/removed, slower/faster tests and cost change between two runs of one project.',
  input: object({ baseRunId: str(), headRunId: str() }, ['baseRunId', 'headRunId']),
  output: outputOf<Comparison>()(
    { newlyFailing: arr(variantRef()), fixed: arr(variantRef()), stillFailing: arr(variantRef()), added: arr(variantRef()), removed: arr(variantRef()), slower: arr(variantRef()), faster: arr(variantRef()), costDeltaUsd: n, unchanged: i },
    ['newlyFailing', 'fixed', 'stillFailing', 'added', 'removed', 'slower', 'faster', 'unchanged'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.compareRuns(a),
});
