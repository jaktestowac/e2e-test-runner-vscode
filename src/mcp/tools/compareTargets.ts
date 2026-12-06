import { compareTargets, type CompareTargetsInput, type CompareTargetsResult } from '../../agent/compareTargets.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, b, i, n, s, variantRef, verdict } from './parts.ts';

export default defineTool<CompareTargetsInput, CompareTargetsResult>({
  name: 'compare_targets',
  title: 'One test across targets',
  description:
    "One test's results in one run, side by side for each target and agent (verdict, duration, cost, the first 200 characters of the error), with the split in one line (\"fails on firefox; passes on chromium\" or \"same verdict everywhere it ran\"). Name the test by one of its variantIds (also one the run has but the listing no longer shows), or by file and 1-based declaration line (one test per line; a loop that declares several needs a variantId). Results whose target or title is gone from the listing are marked unlisted. Variants the run left out are listed under notRun, and runMissing is a selection that runs those the listing would run.",
  input: object({ runId: str(), variantId: str('Any variant of the test'), file: str('Project-relative test file (with line)'), line: int(1, undefined, '1-based declaration line') }, ['runId']),
  output: outputOf<CompareTargetsResult>()(
    {
      runId: s,
      projectId: s,
      file: s,
      titlePath: arr(s),
      results: arr(variantRef({ target: s, agent: s, verdict, durationMs: n, costUsd: n, modelCalls: i, error: s, unlisted: b }, ['target', 'agent', 'verdict'])),
      split: s,
      notRun: arr(variantRef({ target: s, agent: s, disposition: { type: 'string', enum: ['run', 'skip', 'filtered'] }, reason: s }, ['target', 'agent', 'disposition'])),
      runMissing: anyObject,
    },
    ['runId', 'projectId', 'file', 'titlePath', 'results', 'split', 'notRun'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => compareTargets(env.tools, a),
});
