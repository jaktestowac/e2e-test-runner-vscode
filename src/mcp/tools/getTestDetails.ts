import { getTestDetails, type TestDetails, type TestDetailsInput } from '../../agent/testDetails.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, b, i, s, variantRef, verdict } from './parts.ts';

export default defineTool<TestDetailsInput, TestDetails>({
  name: 'get_test_details',
  title: 'Details of one test',
  description:
    "One variant from the listing: title path, file and 1-based line, tags, target, agent, kind, disposition with the reason it is skipped or filtered, serial group and the tests of that group that run with it, the session it consumes or the sessions a setup produces, the setups it needs (or, for a setup, the tests that use it), whether it used a model, and its last verdict and run id.",
  input: object({ variantId: str() }, ['variantId']),
  output: outputOf<TestDetails>()(
    {
      variantId: s,
      label: s,
      file: s,
      line: i,
      projectId: s,
      titlePath: arr(s),
      target: s,
      agent: s,
      kind: { type: 'string', enum: ['test', 'setup'] },
      tags: arr(s),
      disposition: { type: 'string', enum: ['run', 'skip', 'filtered'] },
      reason: s,
      serialGroup: s,
      serialMates: arr(variantRef()),
      consumesSession: s,
      producesSessions: arr(s),
      needsSetups: arr(variantRef()),
      usedBy: arr(variantRef()),
      agentBacked: { anyOf: [b, { type: 'string', enum: ['unknown'] }] },
      lastVerdict: verdict,
      lastRunId: s,
    },
    ['variantId', 'label', 'projectId', 'titlePath', 'target', 'agent', 'kind', 'tags', 'disposition', 'serialMates', 'producesSessions', 'needsSetups', 'usedBy', 'agentBacked'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => getTestDetails(env.tools, a),
});
