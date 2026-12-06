import type { ServerStatus } from '../../agent/types.ts';
import { object } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf, type ServerSelf } from '../tool.ts';
import { anyObject, arr, b, i, listRunEntry, n, out, s } from './parts.ts';

const limitOut = (value: typeof n) => out({ value, source: s }, ['value', 'source']);

export default defineTool<Record<string, never>, ServerStatus & { server: ServerSelf }>({
  name: 'get_server_status',
  title: 'Server status',
  description:
    "This server: version, protocol, root, Node, the effective limits (budget, live threshold, discovery timeout, default run wait) with their source (flag, settings file, default), each project's run lock (free, or held by VS Code or an agent; stale when that process is gone) and the runs this server is running. Cheap: starts no process (no e2e, no Node lookup) and loads no project code. Limits are the ones read at server start.",
  input: object({}),
  output: outputOf<ServerStatus & { server: ServerSelf }>()(
    {
      server: out({ name: s, version: s, protocolVersion: s }, ['name', 'version']),
      root: s,
      node: out({ executable: s, version: s, source: s }, ['executable', 'version', 'source']),
      settingsFile: s,
      overrides: anyObject,
      limits: out({ costBudgetPerRun: limitOut(n), liveConfirmThreshold: limitOut(n), discoveryTimeoutMs: limitOut(n), defaultRunWaitSec: limitOut(n) }, ['costBudgetPerRun', 'liveConfirmThreshold', 'discoveryTimeoutMs', 'defaultRunWaitSec']),
      projects: arr(out({ projectId: s, label: s, lock: out({ state: { type: 'string', enum: ['free', 'held'] }, owner: s, pid: i, runId: s, at: s, stale: b }, ['state']) }, ['projectId', 'label', 'lock'])),
      activeRuns: arr(listRunEntry),
      notes: arr(s),
    },
    ['server', 'root', 'overrides', 'limits', 'projects', 'activeRuns'],
  ),
  annotations: READ_ONLY,
  run: async (_a, _ctx, env) => ({ server: { ...env.self() }, ...(await env.tools.serverStatus()) }),
});
