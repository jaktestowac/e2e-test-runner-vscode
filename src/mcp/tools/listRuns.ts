import type { ListRunsInput, Page, RunListEntry } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, cursor, i, limit, listRunEntry, s } from './parts.ts';

export default defineTool<ListRunsInput, Page<RunListEntry>>({
  name: 'list_runs',
  title: 'List runs',
  description: 'Stored runs, newest first (runs still going first), from VS Code and agents: run id, time, status, profile, summary and model usage. Use the ids with get_run, compare_runs and rerun_failed. Paged (default 20).',
  input: object({ projectId: str(), source: { type: 'string', enum: ['vscode', 'agent'], description: 'Only runs started from VS Code or by an agent' }, limit, cursor }),
  output: outputOf<Page<RunListEntry>>()({ items: arr(listRunEntry), total: i, nextCursor: s }, ['items', 'total']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.listRuns(a),
});
