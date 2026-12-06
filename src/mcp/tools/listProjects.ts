import type { ProjectEntry } from '../../agent/types.ts';
import { object } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, out, s } from './parts.ts';

export default defineTool<Record<string, never>, { projects: ProjectEntry[] }>({
  name: 'list_projects',
  title: 'List e2e projects',
  description: 'e2e projects (configs) under the server root, with e2e version and whether they can run.',
  input: object({}),
  output: outputOf<{ projects: ProjectEntry[] }>()({ projects: arr(out({ projectId: s, label: s, root: s, config: s, e2eVersion: s, status: s, problem: s }, ['projectId', 'label', 'root', 'config', 'status'])) }, ['projects']),
  annotations: READ_ONLY,
  run: (_a, _ctx, env) => env.tools.listProjects(),
});
