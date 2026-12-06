import type { RunTestsInput, RunTestsResult } from '../../agent/types.ts';
import { object } from '../jsonSchema.ts';
import { RUNS, defineTool } from '../tool.ts';
import { progressOf, runFlags, runTests, selection } from './parts.ts';

export default defineTool<RunTestsInput, RunTestsResult>({
  name: 'run_tests',
  title: 'Run tests',
  description: "Runs the selection with the project's installed e2e and waits. Returns a summary per project, failures with error text, and run ids. Never widens a selection or starts a billed live run without the matching flag.",
  input: object({ selection, ...runFlags }, ['selection']),
  output: runTests,
  annotations: RUNS,
  run: (a, ctx, env) => env.tools.runTests(a, progressOf(ctx), ctx.signal),
});
