import type { RerunFailedInput, RunTestsResult } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { RUNS, defineTool } from '../tool.ts';
import { progressOf, runFlags, runTests } from './parts.ts';

export default defineTool<RerunFailedInput, RunTestsResult>({
  name: 'rerun_failed',
  title: 'Rerun failed tests',
  description: 'Reruns the failed and errored variants of a run (default: the latest) plus the dependencies they need. With no failures nothing starts.',
  input: object({ runId: str(), projectId: str(), ...runFlags }),
  output: runTests,
  annotations: RUNS,
  run: (a, ctx, env) => env.tools.rerunFailed(a, progressOf(ctx), ctx.signal),
});
