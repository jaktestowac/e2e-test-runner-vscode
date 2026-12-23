// Schema parts several tools share (inputs and outputs), and the run-progress adapter. Output parts are
// open objects (VSF-026); a tool's top-level output is typed with `outputOf<Result>` in its module.
import { AGENT_PROFILES, type RunProgress, type RunResult, type RunTestsResult } from '../../agent/types.ts';
import { array, bool, int, object, str, type JsonSchema } from '../jsonSchema.ts';
import type { ToolContext } from '../protocol.ts';
import { outputOf } from '../tool.ts';

// ---- inputs ----

export const target = str('Target name, as list_tests shows it');
export const agent = str('Agent name, as list_tests shows it');
export const selection: JsonSchema = {
  description: 'What to run: variant ids, files (optionally with a 1-based line), a whole project, or the tests list_tests shows for tags and/or grep',
  anyOf: [
    object({ variantIds: array(str(), 1, 'Variant ids from list_tests or get_run') }, ['variantIds']),
    object({ projectId: str(), files: array(object({ file: str('Project-relative path, as list_tests shows it'), line: int(1, undefined, '1-based declaration line') }, ['file']), 1), target, agent }, ['projectId', 'files']),
    object({ projectId: str(), all: { type: 'boolean', const: true }, target, agent }, ['projectId', 'all']),
    object(
      { projectId: str(), tags: array(str(), 1, 'Tests that carry every one of these tags'), grep: str('Case-insensitive substring of the title path'), target, agent },
      ['projectId'],
      'The tests list_tests shows for these filters; give tags, grep or both',
    ),
  ],
};
export const profile: JsonSchema = { type: 'string', enum: AGENT_PROFILES, description: 'run (default, replay cache) · headed · strict (strict replay) · live (no cache; may bill model calls)' };
export const verdict: JsonSchema = { type: 'string', enum: ['passed', 'failed', 'flaky', 'skipped', 'timed-out', 'interrupted', 'errored', 'unknown'] };
export const verdicts = array(verdict);
export const limit = int(1, 500, 'Page size (default 100)');
export const cursor = str('nextCursor from the previous page');
export const runFlags: Record<string, JsonSchema> = {
  profile,
  allowExtra: bool('Approve running the extra variants plan_run lists (the selection cannot run exactly)'),
  confirmLive: bool('Approve a live run above the threshold; ask the user first'),
  maxCostUsd: { type: 'number', exclusiveMinimum: 0, description: 'Lower budget for this call (cannot raise the configured one)' },
  timeoutSec: { type: 'number', exclusiveMinimum: 0, description: 'Wait at most this long (default 45), then return status running; continue with wait_for_run' },
};

// ---- outputs ----

export const s: JsonSchema = { type: 'string' };
export const n: JsonSchema = { type: 'number' };
export const i: JsonSchema = { type: 'integer' };
export const b: JsonSchema = { type: 'boolean' };
export const arr = (items: JsonSchema): JsonSchema => ({ type: 'array', items });
export const out = (properties: Record<string, JsonSchema>, required: readonly string[] = []): JsonSchema => ({ type: 'object', properties, required });
export const anyObject: JsonSchema = { type: 'object' };

export const variantRef = (extra: Record<string, JsonSchema> = {}, required: readonly string[] = []): JsonSchema =>
  out({ variantId: s, label: s, file: s, line: i, ...extra }, ['variantId', 'label', ...required]);
export const usage = out({ modelCalls: i, tokens: i, costUsd: n, upperBound: b, models: arr(s) }, ['modelCalls', 'tokens', 'upperBound']);
export const summary = out({ total: i, passed: i, failed: i, flaky: i, skipped: i, errored: i, durationMs: n }, ['total', 'passed', 'failed', 'flaky', 'skipped', 'errored', 'durationMs']);
export const status: JsonSchema = { type: 'string', enum: ['finished', 'cancelled', 'running'] };
export const source: JsonSchema = { type: 'string', enum: ['vscode', 'agent'] };
export const page = (item: JsonSchema): JsonSchema => out({ items: arr(item), total: i, nextCursor: s }, ['items', 'total']);

export const runFields = {
  runId: s,
  projectId: s,
  status,
  profile: s,
  at: s,
  source,
  summary,
  failures: arr(variantRef({ verdict: s, error: s }, ['verdict'])),
  usage,
  output: out({ logs: arr(s), tail: arr(s) }, ['logs']),
  notes: arr(s),
};
export const runRequired = ['runId', 'projectId', 'status', 'profile', 'at', 'source', 'summary', 'failures', 'notes'] as const;
export const runResult = outputOf<RunResult>()(runFields, runRequired);
export const runTests = outputOf<RunTestsResult>()({ runs: arr(runResult), commands: arr(s), notes: arr(s) }, ['runs', 'commands', 'notes']);
export const listRunEntry = out({ runId: s, projectId: s, at: s, status, source, profile: s, summary, usage }, ['runId', 'projectId', 'at', 'status', 'source', 'profile', 'summary']);

/** A start counts half a step and a result the other half, so progress reaches total when every variant has a result. */
export const progressOf = (ctx: ToolContext): ((p: RunProgress) => void) | undefined =>
  ctx.progress ? (p) => ctx.progress!(`${p.message} (${p.done}/${p.total || '?'})`, p.total > 0 ? { progress: Math.min(p.total, (p.started + p.done) / 2), total: p.total } : undefined) : undefined;
