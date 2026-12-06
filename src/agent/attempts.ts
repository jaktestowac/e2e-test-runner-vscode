// Attempts of one result for get_failure (VSF-037): each attempt from the report with the evidence the
// report links to it, and the attempt that set the verdict. Pure.
import type { Evidence } from '../artifacts/evidence.ts';
import type { NormalizedResult } from '../model/results.ts';
import type { FailureAttempt } from './types.ts';

export interface AttemptView {
  attemptList: FailureAttempt[];
  decidingAttempt?: number;
}

/**
 * Evidence per attempt lists only paths that `evidence` kept (inside the run folder, classified), so this
 * never names a file get_failure's `evidence` refused. The deciding attempt is the last one: e2e stops
 * retrying once an attempt passes, so for a flaky result it is the passing one, for a failure the final one.
 */
export function attemptsOf(reported: NormalizedResult, evidence: Evidence): AttemptView {
  const kept = new Set([...evidence.screenshots, ...evidence.logs, ...evidence.other, ...(evidence.trace ? [evidence.trace] : [])]);
  const attemptList = reported.attempts.map((a, i): FailureAttempt => ({
    attempt: i + 1,
    status: a.status,
    ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
    ...(a.errorCode ? { errorCode: a.errorCode } : {}),
    ...(a.message ? { message: a.message } : {}),
    evidence: reported.artifacts.filter((x) => x.attempt === i + 1 && kept.has(x.path)).map((x) => x.path),
  }));
  return attemptList.length === 0 ? { attemptList } : { attemptList, decidingAttempt: attemptList.length };
}
