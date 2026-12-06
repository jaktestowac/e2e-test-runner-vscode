import type { CancelResult } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { defineTool, outputOf } from '../tool.ts';
import { b, s } from './parts.ts';

export default defineTool<{ runId: string }, CancelResult>({
  name: 'cancel_run',
  title: 'Cancel a run',
  description: 'Stops a run this server started that is still going (status running).',
  input: object({ runId: str() }, ['runId']),
  output: outputOf<CancelResult>()({ runId: s, cancelled: b, reason: s }, ['runId', 'cancelled']),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  run: (a, _ctx, env) => env.tools.cancelRun(a),
});
