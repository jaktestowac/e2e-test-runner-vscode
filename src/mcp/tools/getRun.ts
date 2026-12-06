import type { GetRunInput, GetRunResult } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { cursor, i, limit, n, page, runFields, runRequired, s, variantRef, verdicts } from './parts.ts';

export default defineTool<GetRunInput, GetRunResult>({
  name: 'get_run',
  title: 'Get a run',
  description: 'Summary, failures and paged results of a stored run (default: the latest), including runs started in VS Code; a run still going shows its results so far.',
  input: object({ runId: str(), projectId: str(), verdicts, limit, cursor }),
  output: outputOf<GetRunResult>()({ ...runFields, results: page(variantRef({ verdict: s, durationMs: n, attempts: i, costUsd: n }, ['verdict', 'attempts'])) }, [...runRequired, 'results']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.getRun(a),
});
