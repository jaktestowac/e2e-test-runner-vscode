// The agent tools as MCP tools (ADR 0002 step 5): JSON Schemas, descriptions and wrappers around
// AgentTools. Results go out as structured content plus compact JSON text; AgentError becomes a tool
// error with its code; run progress becomes MCP progress notifications. No vscode imports.
import type { AgentTools } from '../agent/runTools.ts';
import { AGENT_PROFILES, AgentError, type RunProgress } from '../agent/types.ts';
import { array, bool, int, object, str, type JsonSchema } from './jsonSchema.ts';
import { McpCore, type ServerInfo, type ToolContext, type ToolDef, type ToolResult } from './protocol.ts';

export const SERVER_NAME = 'e2e-runner';

/** Sent to every client on connect (MCP `instructions`): when and how to use this server (ADR 0002 step 6). */
export const INSTRUCTIONS = `Runs the project's e2e tests and reads their results, history and model cost, with the same selection, cost rules and run history as the e2e Test Runner VS Code extension.
Use it to run tests and investigate results: list_tests → plan_run (optional dry run) → run_tests → get_failure for each failure → fix → rerun_failed.
- Ids: pass variantId, projectId and runId exactly as returned; never build them.
- A variant is one test on one target (and agent). Selecting a file:line selects every variant declared there.
- Refusals are errors with a code and the plan: WIDENING_REQUIRED (call again with allowExtra: true only if running the listed extra tests is acceptable), LIVE_CONFIRM_REQUIRED (live runs may bill model calls: ask the user before confirmLive: true), OVER_BUDGET (do not work around it), RUN_LOCKED (VS Code or another agent is running this project's tests: wait and retry).
- Prefer the default profile 'run' (uses the replay cache). 'live' disables the cache and may call billed models.
- get_failure returns paths to screenshots, logs and traces; when the trace's end is not enough, get_trace returns its steps (onlyProblems, fromStep) before you read files with your own tools.
- list_runs gives run ids for get_run, compare_runs and rerun_failed. diagnose_project explains a blocked project or a run that fails before any test starts. get_regressions finds tests that got slower; get_stats counts tests.
- Long runs: run_tests returns status 'running' after timeoutSec; poll get_run with the runId or stop it with cancel_run.
Not covered here: writing tests and driving a live app session; use e2e's own skill and the \`e2e mcp\` server (open_session, observe, locate) for that.`;

// ---- schemas ----

const target = str('Target name, as list_tests shows it');
const agent = str('Agent name, as list_tests shows it');
const selection: JsonSchema = {
  description: 'What to run: variant ids, files (optionally with a 1-based line), or a whole project',
  anyOf: [
    object({ variantIds: array(str(), 1, 'Variant ids from list_tests or get_run') }, ['variantIds']),
    object({ projectId: str(), files: array(object({ file: str('Project-relative path, as list_tests shows it'), line: int(1, undefined, '1-based declaration line') }, ['file']), 1), target, agent }, ['projectId', 'files']),
    object({ projectId: str(), all: { type: 'boolean', const: true }, target, agent }, ['projectId', 'all']),
  ],
};
const profile: JsonSchema = { type: 'string', enum: AGENT_PROFILES, description: 'run (default, replay cache) · headed · strict (strict replay) · live (no cache; may bill model calls)' };
const verdicts = array({ type: 'string', enum: ['passed', 'failed', 'flaky', 'skipped', 'timed-out', 'interrupted', 'errored', 'unknown'] });
const limit = int(1, 500, 'Page size (default 100)');
const cursor = str('nextCursor from the previous page');
const runFlags: Record<string, JsonSchema> = {
  profile,
  allowExtra: bool('Approve running the extra variants plan_run lists (the selection cannot run exactly)'),
  confirmLive: bool('Approve a live run above the threshold; ask the user first'),
  maxCostUsd: { type: 'number', exclusiveMinimum: 0, description: 'Lower budget for this call (cannot raise the configured one)' },
  timeoutSec: { type: 'number', exclusiveMinimum: 0, description: 'Wait at most this long (default 600), then return status running' },
};

// ---- results ----

const text = (value: object): string => JSON.stringify(value);

function ok(value: object): ToolResult {
  return { content: [{ type: 'text', text: text(value) }], structuredContent: { ...value } };
}

function fail(e: unknown): ToolResult {
  const error = e instanceof AgentError ? { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } : { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) };
  return { isError: true, content: [{ type: 'text', text: text(error) }], structuredContent: { error } };
}

const progressOf = (ctx: ToolContext): ((p: RunProgress) => void) | undefined => (ctx.progress ? (p) => ctx.progress!(`${p.message} (${p.done}/${p.total || '?'})`) : undefined);

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;
const RUNS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

/**
 * One tool. `args` was validated against `inputSchema` before `fn` runs, which is what makes the
 * single cast to the service's input type sound; tests keep schema and types in step.
 */
function tool<I>(def: Omit<ToolDef, 'run'>, fn: (args: I, ctx: ToolContext) => object | Promise<object>): ToolDef {
  return {
    ...def,
    run: async (args, ctx) => {
      try {
        return ok(await fn(args as I, ctx));
      } catch (e) {
        return fail(e);
      }
    },
  };
}

export function agentToolDefs(tools: AgentTools): ToolDef[] {
  return [
    tool({ name: 'list_projects', title: 'List e2e projects', description: 'e2e projects (configs) under the server root, with e2e version and whether they can run.', inputSchema: object({}), annotations: READ_ONLY }, () => tools.listProjects()),
    tool<Parameters<AgentTools['listTests']>[0]>(
      {
        name: 'list_tests',
        title: 'List tests',
        description: 'Runnable variants (test × target × agent) from `e2e list` (imports test files, runs no test), with the last verdict and whether the test used a model in stored runs. Paged.',
        inputSchema: object({ projectId: str(), file: str(), grep: str('Case-insensitive substring of the title path'), tags: array(str()), target, agent, includeSkipped: bool(), limit, cursor }),
        annotations: READ_ONLY,
      },
      (a) => tools.listTests(a),
    ),
    tool<Parameters<AgentTools['planRun']>[0]>(
      {
        name: 'plan_run',
        title: 'Plan a run (dry run)',
        description: 'What run_tests would do: planner tier, equivalent CLI commands, selected variants, dependencies, extra variants, cost estimate and which confirmations it needs. Runs only listings.',
        inputSchema: object({ selection, profile }, ['selection']),
        annotations: READ_ONLY,
      },
      (a) => tools.planRun(a),
    ),
    tool<Parameters<AgentTools['runTests']>[0]>(
      {
        name: 'run_tests',
        title: 'Run tests',
        description: "Runs the selection with the project's installed e2e and waits. Returns a summary per project, failures with error text, and run ids. Never widens a selection or starts a billed live run without the matching flag.",
        inputSchema: object({ selection, ...runFlags }, ['selection']),
        annotations: RUNS,
      },
      (a, ctx) => tools.runTests(a, progressOf(ctx), ctx.signal),
    ),
    tool<Parameters<AgentTools['rerunFailed']>[0]>(
      {
        name: 'rerun_failed',
        title: 'Rerun failed tests',
        description: 'Reruns the failed and errored variants of a run (default: the latest) plus the dependencies they need. With no failures nothing starts.',
        inputSchema: object({ runId: str(), projectId: str(), ...runFlags }),
        annotations: RUNS,
      },
      (a, ctx) => tools.rerunFailed(a, progressOf(ctx), ctx.signal),
    ),
    tool<{ runId: string }>(
      { name: 'cancel_run', title: 'Cancel a run', description: 'Stops a run this server started that is still going (status running).', inputSchema: object({ runId: str() }, ['runId']), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
      (a) => tools.cancelRun(a),
    ),
    tool<Parameters<AgentTools['getRun']>[0]>(
      {
        name: 'get_run',
        title: 'Get a run',
        description: 'Summary, failures and paged results of a stored run (default: the latest), including runs started in VS Code; a run still going shows its results so far.',
        inputSchema: object({ runId: str(), projectId: str(), verdicts, limit, cursor }),
        annotations: READ_ONLY,
      },
      (a) => tools.getRun(a),
    ),
    tool<Parameters<AgentTools['getFailure']>[0]>(
      {
        name: 'get_failure',
        title: 'Get a failure',
        description: 'One variant result of a run: error (message, expected/actual), the end of its trace, evidence paths (screenshots, logs, trace), its last 10 verdicts, and a selection to rerun it.',
        inputSchema: object({ runId: str(), variantId: str(), traceTailLines: int(1, 400) }, ['runId', 'variantId']),
        annotations: READ_ONLY,
      },
      (a) => tools.getFailure(a),
    ),
    tool<Parameters<AgentTools['getInsights']>[0]>(
      { name: 'get_insights', title: 'Test insights', description: 'Flaky tests, slowest tests and model cost over the stored runs of a project.', inputSchema: object({ projectId: str(), window: int(1), limit }, ['projectId']), annotations: READ_ONLY },
      (a) => tools.getInsights(a),
    ),
    tool<Parameters<AgentTools['compareRuns']>[0]>(
      { name: 'compare_runs', title: 'Compare two runs', description: 'New failures, fixed, still failing, added/removed, slower/faster tests and cost change between two runs of one project.', inputSchema: object({ baseRunId: str(), headRunId: str() }, ['baseRunId', 'headRunId']), annotations: READ_ONLY },
      (a) => tools.compareRuns(a),
    ),
    tool<Parameters<AgentTools['listRuns']>[0]>(
      {
        name: 'list_runs',
        title: 'List runs',
        description: 'Stored runs, newest first (runs still going first), from VS Code and agents: run id, time, status, profile, summary and model usage. Use the ids with get_run, compare_runs and rerun_failed. Paged (default 20).',
        inputSchema: object({ projectId: str(), source: { type: 'string', enum: ['vscode', 'agent'], description: 'Only runs started from VS Code or by an agent' }, limit, cursor }),
        annotations: READ_ONLY,
      },
      (a) => tools.listRuns(a),
    ),
    tool<Parameters<AgentTools['getRegressions']>[0]>(
      {
        name: 'get_regressions',
        title: 'Duration regressions',
        description: 'Tests whose latest duration is well above the median of their earlier runs (default: 1.5× and at least 1 s slower, 3+ earlier runs), largest slowdown first.',
        inputSchema: object(
          {
            projectId: str(),
            window: int(2, undefined, 'Runs to consider per test (default 10)'),
            ratio: { type: 'number', minimum: 1, description: 'Latest ÷ median at least this (default 1.5)' },
            minDeltaMs: int(0, undefined, 'And at least this many ms slower (default 1000)'),
            limit,
          },
          ['projectId'],
        ),
        annotations: READ_ONLY,
      },
      (a) => tools.getRegressions(a),
    ),
    tool<Parameters<AgentTools['getTrace']>[0]>(
      {
        name: 'get_trace',
        title: 'Get a trace',
        description: "One variant's e2e trace.md as data: header (status, error, where to look), numbered steps with status, duration and details, and the other sections (screen at failure, evidence). Page steps with fromStep/maxSteps; onlyProblems keeps steps that did not pass.",
        inputSchema: object(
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
        annotations: READ_ONLY,
      },
      (a) => tools.getTrace(a),
    ),
    tool<Parameters<AgentTools['diagnoseProject']>[0]>(
      {
        name: 'diagnose_project',
        title: 'Diagnose a project',
        description: 'Why a project cannot run or warns: resolution problems with remedies, the Node in use, and `e2e doctor --json` checks (loads the config; never calls models). Call it when list_projects shows blocked or untested-version, or a run fails before any test starts.',
        inputSchema: object({ projectId: str() }, ['projectId']),
        annotations: READ_ONLY,
      },
      (a) => tools.diagnoseProject(a),
    ),
    tool<Parameters<AgentTools['getStats']>[0]>(
      {
        name: 'get_stats',
        title: 'Test statistics',
        description: 'Counts from `e2e list` (imports test files, runs no test): tests, variants by kind and disposition, targets, agents, serial groups, sessions, and breakdowns by tag, top-level describe and folder (file on request).',
        inputSchema: object({ projectId: str(), breakdowns: array({ type: 'string', enum: ['tag', 'describe', 'file', 'folder'] }, undefined, 'Breakdowns to include (default tag, describe, folder)') }),
        annotations: READ_ONLY,
      },
      (a) => tools.getStats(a),
    ),
  ];
}

export function createMcpCore(tools: AgentTools, version: string, send: (msg: object) => void): McpCore {
  const info: ServerInfo = { name: SERVER_NAME, version, instructions: INSTRUCTIONS };
  return new McpCore(info, agentToolDefs(tools), send);
}
