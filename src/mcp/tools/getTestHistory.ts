import { getTestHistory } from '../../agent/testHistoryQuery.ts';
import { AGENT_PROFILES, type TestHistoryInput, type TestHistoryResult } from '../../agent/types.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, i, n, out, s, source } from './parts.ts';

export default defineTool<TestHistoryInput, TestHistoryResult>({
  name: 'get_test_history',
  title: 'History of one test',
  description:
    "One variant's stored results, newest first (run, time, verdict, duration, attempts, cost, profile, source), with aggregates per profile: pass rate, flaky count, median and p95 duration, the last run where it passed and the first failure after it. A live failure never counts against replay runs.",
  input: object({ variantId: str(), limit: int(1, 50, 'Results, newest first (default 20)'), profile: { type: 'string', enum: AGENT_PROFILES, description: 'Only results of this profile (default: all)' } }, ['variantId']),
  output: outputOf<TestHistoryResult>()(
    {
      variantId: s,
      projectId: s,
      label: s,
      entries: arr(out({ runId: s, at: s, verdict: s, durationMs: n, attempts: i, costUsd: n, profile: s, source }, ['runId', 'at', 'verdict', 'attempts', 'profile', 'source'])),
      // Keys are profile ids; the validator subset has no additionalProperties schema, so values stay open.
      byProfile: { type: 'object', description: 'Aggregates by profile id: results, passRate, flaky, medianMs, p95Ms, lastPassed, firstFailureAfter' },
      notes: arr(s),
    },
    ['variantId', 'projectId', 'entries', 'byProfile', 'notes'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => getTestHistory(env.tools, a),
});
