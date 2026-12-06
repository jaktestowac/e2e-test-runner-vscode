import { preflightRun, type PreflightInput, type PreflightResult } from '../../agent/preflight.ts';
import { bool, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, b, out, s } from './parts.ts';

export default defineTool<PreflightInput, PreflightResult>({
  name: 'preflight_run',
  title: 'Check before a run',
  description:
    "What would stop a run before any test starts, without running one: project resolution and Node, the run lock (held by VS Code or an agent, or stale), free disk space, and e2e doctor checks when doctor is true (that loads the config; never calls models). One ok flag: false when any check fails. Takes no lock.",
  input: object({ projectId: str(), doctor: bool('Also run e2e doctor (loads the project config)') }, ['projectId']),
  output: outputOf<PreflightResult>()(
    { projectId: s, ok: b, checks: arr(out({ id: s, status: { type: 'string', enum: ['pass', 'warn', 'fail'] }, message: s, remedy: s }, ['id', 'status', 'message'])), notes: arr(s) },
    ['projectId', 'ok', 'checks', 'notes'],
  ),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => preflightRun(env.tools, a),
});
