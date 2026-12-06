import type { GetTraceInput, TraceResult } from '../../agent/types.ts';
import { array, bool, int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, i, n, out, s } from './parts.ts';

export default defineTool<GetTraceInput, TraceResult>({
  name: 'get_trace',
  title: 'Get a trace',
  description:
    "One variant's e2e trace.md as data: header (status, error, where to look), numbered steps with status, duration and details, and the other sections (screen at failure, evidence). Page steps with fromStep/maxSteps; onlyProblems keeps steps that did not pass.",
  input: object(
    {
      runId: str(),
      variantId: str(),
      fromStep: int(1, undefined, 'First step number (default 1)'),
      maxSteps: int(1, 500, 'Steps to return (default 50)'),
      onlyProblems: bool('Only failed, warned or skipped steps'),
      sections: array(str(), undefined, 'Section headings to include, e.g. "Screen at failure" (default all)'),
    },
    ['runId', 'variantId'],
  ),
  output: outputOf<TraceResult>()(
    { runId: s, variantId: s, trace: s, title: s, header: s, steps: arr(out({ n: i, status: s, text: s, durationMs: n, details: arr(s) }, ['n', 'status', 'text', 'details'])), stepsTotal: i, nextStep: i, sections: arr(out({ heading: s, text: s }, ['heading', 'text'])), otherSections: arr(s) },
    ['runId', 'variantId', 'trace', 'title', 'header', 'steps', 'stepsTotal', 'sections', 'otherSections'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.getTrace(a),
});
