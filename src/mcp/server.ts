// The agent server's MCP surface (ADR 0002 step 5): the usage instructions and the wiring of the tool
// modules (src/mcp/tools, VSF-043), resources and prompts into McpCore. Results go out as structured
// content plus compact JSON text; AgentError becomes a tool error with its code (src/mcp/tool.ts).
// No vscode imports.
import type { AgentTools } from '../agent/runTools.ts';
import { RULES, promptProvider } from './prompts.ts';
import { McpCore, type ServerInfo, type ToolDef } from './protocol.ts';
import { resourceProvider } from './resources.ts';
import type { ServerSelf } from './tool.ts';
import { TOOLS } from './tools/index.ts';

export type { ServerSelf } from './tool.ts';

export const SERVER_NAME = 'e2e-runner';

/** Sent to every client on connect (MCP `instructions`): when and how to use this server (ADR 0002 step 6). */
export const INSTRUCTIONS = `Runs the project's e2e tests and reads their results, history and model cost, with the same selection, cost rules and run history as the e2e Test Runner VS Code extension.
Use it to run tests and investigate results: list_tests → plan_run (optional dry run) → run_tests → triage_run (failures grouped by cause) → get_failure for a representative of each group → fix → rerun_failed.
- get_server_status (cheap: starts no process, loads no project code) shows the limits in force, each project's run lock and the runs in progress; call it first when a run is refused or seems stuck.
${RULES}
- A variant is one test on one target (and agent). Selecting a file:line selects every variant declared there. To run "the smoke tests" or "everything about checkout", select { projectId, tags } (tests carrying every listed tag) or { projectId, grep } instead of copying variant ids: it runs what list_tests shows for the same filters.
- get_failure returns paths to screenshots, logs and traces; when the trace's end is not enough, get_trace returns its steps (onlyProblems, fromStep) before you read files with your own tools. get_screenshot returns a screenshot as an image (up to 1 MB) when you cannot read the file yourself.
- list_runs gives run ids for get_run, compare_runs and rerun_failed. diagnose_project explains a blocked project or a run that fails before any test starts. get_regressions finds tests that got slower; get_stats counts tests.
- Resources: e2e-run://{projectId}/{runId}/report and …/trace/{variantId} (ids URI-encoded) give the same JSON as get_run and get_trace. Prompts: triage-last-run, fix-failing-test, check-flaky, cost-review.
Not covered here: writing tests and driving a live app session; use e2e's own skill and the \`e2e mcp\` server (open_session, observe, locate) for that.`;

/** The tool definitions McpCore serves, in TOOLS order. */
export function agentToolDefs(tools: AgentTools, self: () => ServerSelf = () => ({ name: SERVER_NAME, version: '0.0.0-dev' })): ToolDef[] {
  return TOOLS.map((t) => t.toDef({ tools, self }));
}

export function createMcpCore(tools: AgentTools, version: string, send: (msg: object) => void): McpCore {
  const info: ServerInfo = { name: SERVER_NAME, version, instructions: INSTRUCTIONS };
  let core: McpCore | undefined;
  core = new McpCore(info, agentToolDefs(tools, () => ({ name: SERVER_NAME, version, protocolVersion: core?.protocolVersion })), send, { resources: resourceProvider(tools), prompts: promptProvider });
  return core;
}
