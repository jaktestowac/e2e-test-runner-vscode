import { getRunOutput, type RunOutputInput, type RunOutputResult } from '../../agent/runOutput.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, b, i, out, s } from './parts.ts';

export default defineTool<RunOutputInput, RunOutputResult>({
  name: 'get_run_output',
  title: "e2e's output of a run",
  description:
    "e2e's console output of a stored run (output.log, last ~1 MB, secrets and home paths redacted; older runs and Debug runs have none). Default: the last 100 lines. fromLine + maxLines pages (nextLine continues); grep returns the lines containing the text (case-insensitive) with 2 lines of context, from fromLine on. A run with several invocations has one log per folder (foldersWithOutput; default: the last). A run without a log returns a note, not an error.",
  input: object(
    {
      runId: str(),
      folder: str('Invocation folder (default: the last with an output.log)'),
      tailLines: int(1, 1000, 'The last N lines (not with fromLine or grep)'),
      grep: str('Case-insensitive text to find'),
      fromLine: int(1, undefined, '1-based first line; with grep, where the search starts'),
      maxLines: int(1, 1000, 'Most lines returned (default 100)'),
    },
    ['runId'],
  ),
  output: outputOf<RunOutputResult>()(
    {
      runId: s,
      folder: s,
      path: s,
      foldersWithOutput: arr(s),
      totalLines: i,
      lines: arr(out({ n: i, text: s, match: b }, ['n', 'text'])),
      nextLine: i,
      notes: arr(s),
    },
    ['runId', 'folder', 'foldersWithOutput', 'totalLines', 'lines', 'notes'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => getRunOutput(env.tools, a),
});
