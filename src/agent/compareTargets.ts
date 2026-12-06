// compare_targets (VSF-038): one test's results in one run, side by side across its targets and agents,
// with the split in one line ("fails on firefox; passes on chromium") and the variants the run left out.
// Same test = same file and title path. The run's own results decide what ran (a target removed or a test
// renamed since still shows, marked `unlisted`); the current listing adds what the run left out.
// Read-only; no vscode imports.
import type { LedgerResult } from '../history/ledger.ts';
import { variantBelongsTo } from '../model/ids.ts';
import type { Verdict } from '../model/results.ts';
import type { ProjectId, TestVariant, VariantId } from '../model/types.ts';
import { clip, variantRef, type AgentCore } from './core.ts';
import { AgentError, type VariantRef } from './types.ts';

export interface CompareTargetsInput {
  runId: string;
  /** One variant of the test (listed now, or with a result in the run); or file + line. */
  variantId?: VariantId;
  /** Project-relative test file, with `line` (1-based, the test's declaration line). */
  file?: string;
  line?: number;
}

export interface TargetResult extends VariantRef {
  target: string;
  agent: string;
  verdict: Verdict;
  durationMs?: number;
  costUsd?: number;
  modelCalls?: number;
  /** The report's error message, first 200 characters (problem verdicts only). */
  error?: string;
  /** Not in the current listing (target removed or test renamed since the run). */
  unlisted?: true;
}

export interface NotRun extends VariantRef {
  target: string;
  agent: string;
  disposition: TestVariant['disposition'];
  reason?: string;
}

export interface CompareTargetsResult {
  runId: string;
  projectId: ProjectId;
  file: string;
  titlePath: string[];
  results: TargetResult[];
  /** One line: "fails on firefox; passes on chromium", or "same verdict everywhere it ran: passes". */
  split: string;
  notRun: NotRun[];
  /** Pass to run_tests to run the variants the run left out (those the listing would run). */
  runMissing?: { selection: { variantIds: VariantId[] } };
}

const VERB: Record<Verdict, string> = {
  failed: 'fails',
  'timed-out': 'times out',
  errored: 'errors',
  unknown: 'has no known result',
  flaky: 'is flaky',
  interrupted: 'was interrupted',
  skipped: 'is skipped',
  passed: 'passes',
};
/** Order of the split: problems first. */
const ORDER: readonly Verdict[] = ['failed', 'timed-out', 'errored', 'unknown', 'flaky', 'interrupted', 'skipped', 'passed'];
const QUIET: ReadonlySet<Verdict> = new Set(['passed', 'skipped']);
const MAX_TITLES = 5;

interface Where {
  target: string;
  agent: string;
}

/** "title › path [target]" or "[target · agent]" (ledgerLabel) → title path text, target, agent. */
export function parseLabel(label: string): { title: string } & Where {
  const m = /^(.*) \[([^\]]*)\]$/.exec(label);
  if (!m) return { title: label, target: '', agent: 'default' };
  const [target, agent] = m[2]!.split(' · ');
  return { title: m[1]!, target: target!, agent: agent ?? 'default' };
}

/** Names a row by what differs among the compared ones: the target, the agent or both. */
function namer(rows: readonly Where[]): (w: Where) => string {
  if (new Set(rows.map((r) => r.agent)).size === 1) return (w) => w.target;
  if (new Set(rows.map((r) => r.target)).size === 1) return (w) => `agent ${w.agent}`;
  return (w) => `${w.target} · ${w.agent}`;
}

export function splitLine(rows: readonly (Where & { verdict: Verdict })[], notRun = 0): string {
  const tail = notRun > 0 ? ` (${notRun} not run)` : '';
  if (rows.length === 0) return 'the run has no result for this test';
  const name = namer(rows);
  const names = (verdict: Verdict): string => [...new Set(rows.filter((r) => r.verdict === verdict).map(name))].join(', ');
  const verdicts = new Set(rows.map((r) => r.verdict));
  if (rows.length === 1) return `only one variant ran: ${VERB[rows[0]!.verdict]} on ${name(rows[0]!)}${tail}`;
  if (verdicts.size === 1) return `same verdict everywhere it ran: ${VERB[rows[0]!.verdict]}${tail}`;
  return (
    ORDER.filter((v) => verdicts.has(v))
      .map((v) => `${VERB[v]} on ${names(v)}`)
      .join('; ') + tail
  );
}

const titleOf = (v: TestVariant): string => v.titlePath.join(' › ');

export async function compareTargets(core: AgentCore, input: CompareTargetsInput): Promise<CompareTargetsResult> {
  if ((input.variantId === undefined) === (input.file === undefined)) throw new AgentError('BAD_INPUT', 'pass either variantId, or file with line');
  if (input.file !== undefined && input.line === undefined) throw new AgentError('BAD_INPUT', "file needs line (the test's 1-based declaration line)");
  const { info, run } = await core.findRun(input.runId, undefined);
  const variants = (await core.listedVariants(info.id)).filter((v) => v.kind === 'test');

  // The test: file + title path text, from the listing or from the run's own result.
  let key: { file: string; title: string; titlePath: string[] };
  if (input.variantId !== undefined) {
    const listed = variantBelongsTo(input.variantId, info.id) ? variants.find((v) => v.id === input.variantId) : undefined;
    const stored = run.results[input.variantId];
    if (listed) key = { file: listed.file, title: titleOf(listed), titlePath: [...listed.titlePath] };
    else if (stored?.file) {
      const title = parseLabel(stored.label).title;
      key = { file: stored.file, title, titlePath: title.split(' › ') };
    } else throw new AgentError('UNKNOWN_VARIANT', `run ${run.id} has no result for ${input.variantId} and no listed test has that id; call list_tests (the test may have been renamed)`, { variantId: input.variantId });
  } else {
    const hits = variants.filter((v) => v.file === input.file && v.source !== undefined && v.source.line + 1 === input.line);
    const titles = [...new Map(hits.map((v) => [titleOf(v), v])).values()];
    if (titles.length === 0) throw new AgentError('UNKNOWN_VARIANT', `no listed test is declared at ${input.file}:${input.line}; call list_tests with file`, { file: input.file, line: input.line });
    if (titles.length > 1) {
      const shown = titles.slice(0, MAX_TITLES).map(titleOf).join(' | ');
      throw new AgentError('BAD_INPUT', `${titles.length} tests are declared at ${input.file}:${input.line} (${shown}${titles.length > MAX_TITLES ? ' | …' : ''}); pass one of their variantIds`, { file: input.file, line: input.line });
    }
    key = { file: titles[0]!.file, title: titleOf(titles[0]!), titlePath: [...titles[0]!.titlePath] };
  }

  const group = variants.filter((v) => v.file === key.file && titleOf(v) === key.title);
  const listedById = new Map(group.map((v) => [v.id, v]));
  const stored = Object.entries(run.results).filter(([id, r]) => listedById.has(id) || (r.file === key.file && parseLabel(r.label).title === key.title));

  const reports = new Map<string, Awaited<ReturnType<AgentCore['reportResults']>>>();
  const results: TargetResult[] = [];
  for (const [id, r] of stored as [VariantId, LedgerResult][]) {
    const v = listedById.get(id);
    const where: Where = v ? { target: v.target, agent: v.agent } : parseLabel(r.label);
    let message: string | undefined;
    if (!QUIET.has(r.verdict)) {
      if (!reports.has(r.folder)) reports.set(r.folder, await core.reportResults(info, r.folder));
      message = reports.get(r.folder)!.get(id)?.message;
    }
    results.push({
      ...(v ? variantRef(v) : { variantId: id, label: r.label, file: key.file }),
      ...where,
      verdict: r.verdict,
      ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
      ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}),
      ...(r.modelCalls ? { modelCalls: r.modelCalls } : {}),
      ...(message ? { error: clip(message, 200) } : {}),
      ...(v ? {} : { unlisted: true as const }),
    });
  }
  const notRun: NotRun[] = group
    .filter((v) => !run.results[v.id])
    .map((v) => ({ ...variantRef(v), target: v.target, agent: v.agent, disposition: v.disposition, ...(v.reason ? { reason: v.reason } : {}) }));
  const runnable = notRun.filter((n) => n.disposition === 'run').map((n) => n.variantId);
  return {
    runId: run.id,
    projectId: info.id,
    file: key.file,
    titlePath: key.titlePath,
    results,
    split: splitLine(results, runnable.length),
    notRun,
    ...(runnable.length > 0 ? { runMissing: { selection: { variantIds: runnable } } } : {}),
  };
}
