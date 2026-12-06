import { runChanged, type RunChangedInput, type RunChangedResult } from '../../agent/runChanged.ts';
import { bool, object, str } from '../jsonSchema.ts';
import { RUNS, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, progressOf, runFlags, runTests, s } from './parts.ts';

export default defineTool<RunChangedInput, RunChangedResult>({
  name: 'run_changed',
  title: 'Run changed tests',
  description:
    "Runs the test files changed in git: against `base` (a branch or commit, compared as base...HEAD; default HEAD) plus uncommitted and untracked files (includeUncommitted, default true). Changed files that are not test files are listed apart, not followed. dryRun returns the plan only. Same confirmations, budget and run lock as run_tests; runs only read-only git commands.",
  input: object({
    projectId: str(),
    base: str('Branch or commit to compare with (base...HEAD); default HEAD'),
    includeUncommitted: bool('Also staged, unstaged and untracked files (default true)'),
    dryRun: bool('Only plan, like plan_run; start nothing'),
    ...runFlags,
  }),
  output: outputOf<RunChangedResult>()({ projectId: s, base: s, testFiles: arr(s), otherFiles: arr(s), plan: anyObject, run: runTests }, ['projectId', 'base', 'testFiles', 'otherFiles']),
  annotations: RUNS,
  run: (a, ctx, env) => runChanged(env.tools, a, progressOf(ctx), ctx.signal),
});
