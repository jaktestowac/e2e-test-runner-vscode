import type { ListTestsInput, Page, TestEntry } from '../../agent/types.ts';
import { array, bool, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { agent, arr, cursor, i, limit, s, target, variantRef } from './parts.ts';

export default defineTool<ListTestsInput, Page<TestEntry>>({
  name: 'list_tests',
  title: 'List tests',
  description:
    'Runnable variants (test × target × agent) from `e2e list` (imports test files, runs no test), with the last verdict and whether the test used a model in stored runs. The listing is reused until a .ts/.js/.json file under the server root changes. Paged.',
  input: object({ projectId: str(), file: str(), grep: str('Case-insensitive substring of the title path'), tags: array(str(), undefined, 'Tests that carry every one of these tags'), target, agent, includeSkipped: bool(), limit, cursor }),
  output: outputOf<Page<TestEntry>>()(
    { items: arr(variantRef({ projectId: s, titlePath: arr(s), target: s, agent: s, tags: arr(s), kind: s, disposition: s, agentBacked: {}, lastVerdict: s }, ['projectId', 'titlePath', 'target', 'agent', 'tags', 'kind', 'disposition'])), total: i, nextCursor: s },
    ['items', 'total'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.listTests(a),
});
