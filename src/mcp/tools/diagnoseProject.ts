import type { DiagnoseInput, Diagnosis } from '../../agent/types.ts';
import { object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { anyObject, arr, out, s } from './parts.ts';

export default defineTool<DiagnoseInput, Diagnosis>({
  name: 'diagnose_project',
  title: 'Diagnose a project',
  description:
    'Why a project cannot run or warns: resolution problems with remedies, the Node in use, and `e2e doctor --json` checks (loads the config; never calls models). Call it when list_projects shows blocked or untested-version, or a run fails before any test starts.',
  input: object({ projectId: str() }, ['projectId']),
  output: outputOf<Diagnosis>()({ projectId: s, label: s, status: s, e2eVersion: s, node: anyObject, problems: arr(out({ severity: s, code: s, message: s, remedy: s }, ['severity', 'code', 'message'])), doctor: anyObject, doctorError: s }, ['projectId', 'label', 'status', 'problems']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => env.tools.diagnoseProject(a),
});
