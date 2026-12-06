import { triageRun } from '../../agent/triage.ts';
import type { TriageInput, TriageResult } from '../../agent/types.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, b, cursor, i, out, s, status, variantRef } from './parts.ts';

export default defineTool<TriageInput, TriageResult>({
  name: 'triage_run',
  title: 'Triage a run',
  description:
    "A run's failures (failed, errored, timed out) grouped by cause, largest first: error code and message with run-specific values replaced, a representative's full error and failing trace step, the group's variant ids and a selection to rerun them. Flaky results are listed apart. Default: the latest run; a run still going shows its results so far. Paged (default 20 clusters); each cluster lists at most 100 variant ids (count is the full number).",
  input: object({ runId: str(), projectId: str(), limit: int(1, 500, 'Clusters per page, largest first (default 20)'), cursor }),
  output: outputOf<TriageResult>()(
    {
      runId: s,
      projectId: s,
      status,
      clusters: arr(
        out(
          { count: i, code: s, message: s, representative: variantRef({ verdict: s, error: out({ code: s, message: s, expected: s, actual: s }, ['message']), failingStep: out({ n: i, status: s, text: s, details: arr(s) }, ['n', 'status', 'text', 'details']) }, ['verdict']), variantIds: arr(s), variantIdsCapped: b, rerun: anyObject },
          ['count', 'message', 'representative', 'variantIds', 'rerun'],
        ),
      ),
      totalClusters: i,
      nextCursor: s,
      flaky: arr(variantRef()),
      notes: arr(s),
    },
    ['runId', 'projectId', 'status', 'clusters', 'totalClusters', 'flaky', 'notes'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => triageRun(env.tools, a),
});
