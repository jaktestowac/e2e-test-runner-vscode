import { getTraceDiff, type TraceDiffInput, type TraceDiffResult } from '../../agent/traceDiff.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, b, i, out, s } from './parts.ts';

const diffStep = out({ n: i, status: s, text: s, durationMs: { type: 'number' } }, ['n', 'status', 'text']);
const pair = out({ head: diffStep, base: diffStep });

export default defineTool<TraceDiffInput, TraceDiffResult>({
  name: 'get_trace_diff',
  title: 'What is different in a trace',
  description:
    "A variant's trace against an earlier one: baseRunId, else the newest earlier run where it passed and still has a trace, else a flaky run (its trace shows its last failed attempt), else (e2e keeps traces for failures by default) an earlier failure with another error — base.kind says which; the 20 newest earlier runs are looked at. Steps are aligned by their text without durations and with long ids replaced; returns the first step added, missing, changed, changed in status or ≥ 3× slower, with 3 steps of context and step numbers in both traces. Repeated identical steps can pair up in either order.",
  input: object({ runId: str(), variantId: str(), baseRunId: str('Compare with this run instead of choosing one') }, ['runId', 'variantId']),
  output: outputOf<TraceDiffResult>()(
    {
      runId: s,
      variantId: s,
      base: out({ runId: s, at: s, verdict: s, kind: { type: 'string', enum: ['given', 'passed', 'flaky', 'other-failure'] } }, ['runId', 'at', 'verdict', 'kind']),
      headSteps: i,
      baseSteps: i,
      identical: b,
      firstDifference: out({ kind: { type: 'string', enum: ['added', 'missing', 'changed', 'status', 'slower'] }, head: diffStep, base: diffStep }, ['kind']),
      context: out({ before: arr(pair), after: arr(pair) }, ['before', 'after']),
      notes: arr(s),
    },
    ['runId', 'variantId', 'base', 'headSteps', 'baseSteps', 'identical', 'context', 'notes'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => getTraceDiff(env.tools, a),
});
