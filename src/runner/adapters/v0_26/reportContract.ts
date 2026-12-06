// Validates report.json (schemaVersion "report-1") from e2e 0.26.x and normalizes it (ADR 0001).
// - Only `selected` results are returned.
// - Serial members carry no attempts; their status/duration come from run.serialGroups[].attempts[].members.
// - Artifact paths are relative to <output>/results and must stay inside it (FR-07 traversal guard).
// - Unknown statuses become 'unknown', never 'passed'.
import { isAbsolute, resolve } from 'node:path';
import { isStrictlyInside } from '../../../model/paths.ts';
import type { ArtifactRef, AttemptSummary, NormalizedResult, NormalizedRun, RunError, SourceRef, Verdict } from '../../../model/results.ts';
import { ContractError } from './listContract.ts';
import { runUsage, testUsage } from './usageContract.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const VERDICTS: Record<string, Verdict> = {
  passed: 'passed',
  failed: 'failed',
  flaky: 'flaky',
  skipped: 'skipped',
  'timed-out': 'timed-out',
  interrupted: 'interrupted',
  error: 'errored',
  errored: 'errored',
};

export function insideDir(dir: string, rel: string): string | undefined {
  if (isAbsolute(rel)) return undefined;
  const abs = resolve(dir, rel);
  return isStrictlyInside(dir, abs) ? abs : undefined;
}

/** A report `source` object, unless e2e could not map it (`file: "unknown"`, seen on Windows in 0.26.1). */
const isInt = (n: number | undefined): n is number => n !== undefined && Number.isInteger(n);

function sourceRef(v: unknown): SourceRef | undefined {
  if (!isObject(v)) return undefined;
  const file = str(v['file']);
  const line = num(v['line']);
  // The output schema says integer; a huge path is not a source file.
  if (!file || file === 'unknown' || file.length > 1000 || !isInt(line) || line < 1) return undefined;
  const column = num(v['column']);
  return { file, line, ...(isInt(column) && column >= 0 ? { column } : {}) };
}

const FAILED_STEP = new Set(['failed', 'timed-out', 'errored', 'error']);

/** Failed steps with a known source, innermost first within each branch; nested `steps` included. */
function failedSteps(steps: unknown[]): { src: SourceRef; withError: boolean; depth: number }[] {
  const out: { src: SourceRef; withError: boolean; depth: number }[] = [];
  const walk = (list: unknown[], depth: number): void => {
    for (const s of list) {
      if (!isObject(s)) continue;
      walk(arr(s['steps']), depth + 1);
      const src = sourceRef(s['source']);
      if (src && FAILED_STEP.has(str(s['status']) ?? '')) out.push({ src, withError: isObject(s['error']), depth });
    }
  };
  walk(steps, 0);
  return out;
}

/**
 * The failing place in one attempt, in the order e2e blames it: the innermost failed step carrying an
 * `error`, then the attempt's own `error.source` (set for a failure outside a step), then the last failed step.
 */
function attemptFailedAt(steps: unknown[], attemptError: unknown): SourceRef | undefined {
  const failed = failedSteps(steps);
  const withError = failed.filter((f) => f.withError).sort((a, b) => b.depth - a.depth)[0];
  return withError?.src ?? (isObject(attemptError) ? sourceRef(attemptError['source']) : undefined) ?? failed.at(-1)?.src;
}

/**
 * The failing place: from the attempt that set the error (the same attempt as `message`), else, for
 * serial members (no own attempts), from the last group attempt with a failed step.
 */
function failedStepSource(deciding: Json | undefined, stepLists: readonly unknown[][]): SourceRef | undefined {
  if (deciding) return attemptFailedAt(arr(deciding['steps']), deciding['error']);
  for (const steps of [...stepLists].reverse()) {
    const hit = attemptFailedAt(steps, undefined);
    if (hit) return hit;
  }
  return undefined;
}

function attemptSummary(a: Json): AttemptSummary {
  const out: AttemptSummary = { status: str(a['status']) ?? 'unknown' };
  const d = num(a['durationMs']);
  if (d !== undefined) out.durationMs = d;
  const err = isObject(a['error']) ? a['error'] : undefined;
  const code = str(err?.['code']);
  const message = str(err?.['message']);
  if (code) out.errorCode = code;
  if (message) out.message = message;
  return out;
}

export function parseReport(text: string, outputDir: string): NormalizedRun {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new ContractError(`report is not JSON (${(e as Error).message})`);
  }
  if (!isObject(doc) || doc['schemaVersion'] !== 'report-1' || !isObject(doc['run'])) throw new ContractError('report must be { schemaVersion: "report-1", run: {...} }');
  const run = doc['run'];
  if (!Array.isArray(run['results'])) throw new ContractError('run.results must be an array');
  const resultsDir = resolve(outputDir, 'results');
  const rejectedArtifacts: string[] = [];

  // Serial members: testId + target → member summary (and steps) from the group attempts.
  const memberAttempts = new Map<string, AttemptSummary[]>();
  const memberSteps = new Map<string, unknown[][]>();
  for (const g of arr(run['serialGroups'])) {
    if (!isObject(g)) continue;
    const target = str(g['targetId']) ?? '';
    for (const a of arr(g['attempts'])) {
      if (!isObject(a)) continue;
      for (const m of arr(a['members'])) {
        if (!isObject(m)) continue;
        const key = `${str(m['testId'])}\u0000${target}`;
        const list = memberAttempts.get(key) ?? [];
        list.push(attemptSummary(m));
        memberAttempts.set(key, list);
        memberSteps.set(key, [...(memberSteps.get(key) ?? []), arr(m['steps'])]);
      }
    }
  }

  const results: NormalizedResult[] = [];
  for (const [i, raw] of run['results'].entries()) {
    if (!isObject(raw)) throw new ContractError(`run.results[${i}] must be an object`);
    const frameworkId = str(raw['id']);
    const status = str(raw['status']);
    if (!frameworkId || !/^[0-9a-f]{64}$/.test(frameworkId)) throw new ContractError(`run.results[${i}].id is not a sha256 hex id`);
    if (!status) throw new ContractError(`run.results[${i}].status must be a string`);
    if (raw['selected'] === false) continue;

    const rawAttempts = arr(raw['attempts']).filter(isObject);
    const memberKey = `${str(raw['testId'])}\u0000${str(raw['targetId']) ?? ''}`;
    let attempts = rawAttempts.map(attemptSummary);
    if (attempts.length === 0) attempts = memberAttempts.get(memberKey) ?? [];

    const result: NormalizedResult = { frameworkId, verdict: VERDICTS[status] ?? 'unknown', attempts, artifacts: [] };
    const stepLists = rawAttempts.length > 0 ? rawAttempts.map((a) => arr(a['steps'])) : (memberSteps.get(memberKey) ?? []);
    const usage = testUsage(stepLists);
    if (usage) result.usage = usage;
    const total = attempts.reduce((sum, a) => sum + (a.durationMs ?? 0), 0);
    if (attempts.some((a) => a.durationMs !== undefined)) result.durationMs = total;

    const deciding = [...rawAttempts].reverse().find((a) => isObject(a['error']));
    const decidingSummary = deciding ? attemptSummary(deciding) : [...attempts].reverse().find((a) => a.message);
    if (decidingSummary?.message) result.message = decidingSummary.message;
    if (decidingSummary?.errorCode) result.errorCode = decidingSummary.errorCode;
    const details = deciding && isObject(deciding['error']) && isObject(deciding['error']['details']) ? deciding['error']['details'] : undefined;
    if (str(details?.['expected'])) result.expected = str(details?.['expected'])!;
    if (str(details?.['observed'])) result.actual = str(details?.['observed'])!;
    const declaredAt = sourceRef(raw['source']);
    if (declaredAt) result.declaredAt = declaredAt;
    if (result.verdict !== 'passed' && result.verdict !== 'skipped') {
      const failedAt = failedStepSource(deciding, stepLists);
      if (failedAt) result.failedAt = failedAt;
    }
    const skip = isObject(raw['skip']) ? raw['skip'] : undefined;
    if (str(skip?.['reason'])) result.skipReason = str(skip?.['reason'])!;

    for (const [n, a] of rawAttempts.entries()) {
      for (const art of arr(a['artifacts'])) {
        if (!isObject(art)) continue;
        const rel = str(art['path']);
        if (!rel) continue;
        const abs = insideDir(resultsDir, rel);
        if (!abs) {
          rejectedArtifacts.push(rel);
          continue;
        }
        // attempt = position in `attempts` (1-based), the same numbering get_failure's attempt list uses.
        const ref: ArtifactRef = { kind: str(art['kind']) ?? 'file', path: abs, attempt: n + 1 };
        const media = str(art['mediaType']);
        if (media) ref.mediaType = media;
        result.artifacts.push(ref);
      }
    }
    results.push(result);
  }

  const runErrors: RunError[] = arr(run['errors'])
    .filter(isObject)
    .map((e) => ({ code: str(e['code']) ?? 'UNKNOWN', message: str(e['message']) ?? '' }));

  const usage = runUsage(run, results.flatMap((r) => (r.usage ? [r.usage] : [])));
  return { status: str(run['status']) ?? 'unknown', exitCode: num(run['exitCode']) ?? null, results, runErrors, rejectedArtifacts, usage };
}
