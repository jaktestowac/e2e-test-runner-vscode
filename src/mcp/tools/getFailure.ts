import type { FailureDetail, GetFailureInput } from '../../agent/types.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, b, i, n, out, s, usage } from './parts.ts';

export default defineTool<GetFailureInput, FailureDetail>({
  name: 'get_failure',
  title: 'Get a failure',
  description:
    'One variant result of a run (failed, flaky or any other verdict): error (message, expected/actual) of the last failed attempt, each attempt with its status, duration, error and evidence (none per attempt for serial-group members), the attempt that set the verdict (the last; for a flaky result the passing one), the location (file and line of the failing step or of the attempt error, else of the declaration — from says which; inTest false for a helper file; sourceLines adds that many lines of .js/.ts source around it), the declaration, notes on anything missing, the end of its trace, evidence paths (screenshots, logs, trace), its last 10 verdicts, and a selection to rerun it.',
  input: object({ runId: str(), variantId: str(), traceTailLines: int(1, 400), sourceLines: int(1, 30, 'Source lines around the failure location') }, ['runId', 'variantId']),
  output: outputOf<FailureDetail>()(
    {
      variantId: s,
      label: s,
      file: s,
      line: i,
      runId: s,
      verdict: s,
      attempts: i,
      attemptList: arr(out({ attempt: i, status: s, durationMs: n, errorCode: s, message: s, evidence: arr(s) }, ['attempt', 'status', 'evidence'])),
      decidingAttempt: i,
      error: out({ code: s, message: s, expected: s, actual: s }, ['message']),
      location: out({ file: s, line: i, column: i, inTest: b, from: { type: 'string', enum: ['step', 'declaration'] } }, ['file', 'line', 'inTest', 'from']),
      declaration: out({ file: s, line: i }, ['file', 'line']),
      sourceLines: arr(out({ n: i, text: s, at: b }, ['n', 'text'])),
      notes: arr(s),
      traceTail: s,
      evidence: out({ testDir: s, trace: s, screenshots: arr(s), logs: arr(s), other: arr(s) }, ['screenshots', 'logs', 'other']),
      history: arr(out({ runId: s, at: s, verdict: s }, ['runId', 'at', 'verdict'])),
      usage,
      rerun: anyObject,
    },
    ['variantId', 'label', 'runId', 'verdict', 'attempts', 'evidence', 'history', 'rerun'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.getFailure(a),
});
