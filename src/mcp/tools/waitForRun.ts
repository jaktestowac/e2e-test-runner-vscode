import type { RunResult, WaitForRunInput } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool } from '../tool.ts';
import { runResult } from './parts.ts';

export default defineTool<WaitForRunInput, RunResult>({
  name: 'wait_for_run',
  title: 'Wait for a run',
  description: "Waits for a run this server started (status running) and returns its result as soon as it ends, or after waitSec its results so far with status running. Never starts or stops a run; a stored run's result comes back at once.",
  input: object({ runId: str(), waitSec: { type: 'number', exclusiveMinimum: 0, maximum: 55, description: 'Wait at most this long (default 45)' } }, ['runId']),
  output: runResult,
  annotations: READ_ONLY,
  run: (a, ctx, env) => env.tools.waitForRun(a, ctx.signal),
});
