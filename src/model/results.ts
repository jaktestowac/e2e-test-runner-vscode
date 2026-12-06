// Normalized run results (PRD §9.3, §9.5). Built from the report; never from console text.

export type Verdict = 'passed' | 'failed' | 'flaky' | 'skipped' | 'timed-out' | 'interrupted' | 'errored' | 'unknown';

export interface ArtifactRef {
  kind: string;
  mediaType?: string;
  /** Absolute path, verified to be inside the run's results directory. */
  path: string;
  /** 1-based attempt that produced it, when the report links it to an attempt (VSF-037). */
  attempt?: number;
}

export interface AttemptSummary {
  status: string;
  durationMs?: number;
  errorCode?: string;
  message?: string;
}

/** Model usage of one test, summed over its agent steps (FR-14). Present only for agent-backed tests. */
export interface TestUsage {
  agentSteps: number;
  /** Agent steps served from e2e's action replay cache. */
  replayedSteps: number;
  /** Agent steps that ran live (cache missed, or no cache record with model calls). */
  liveSteps: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Provider prompt-cache tokens (not e2e's replay cache). */
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Sum of estimatedCostUsd; absent when any step that called a model reported none. */
  costUsd?: number;
  /** Some tokens are an adapter upper bound, not provider-reported. */
  upperBound: boolean;
  models: string[];
  /** Some usage fields were missing or malformed. */
  incomplete: boolean;
}

export interface RunUsage {
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** run.usage.modelTokens as reported by e2e. */
  modelTokens?: number;
  modelCachedTokens?: number;
  /** e2e's run estimate, or the sum of per-test costs when every agent test has one. */
  costUsd?: number;
  upperBound: boolean;
  incomplete: boolean;
}

export interface NormalizedResult {
  usage?: TestUsage;
  /** e2e result id (sha256); equals the listing id. */
  frameworkId: string;
  verdict: Verdict;
  durationMs?: number;
  attempts: AttemptSummary[];
  /** Message of the deciding failure (last failed attempt). */
  message?: string;
  errorCode?: string;
  expected?: string;
  actual?: string;
  skipReason?: string;
  artifacts: ArtifactRef[];
  /** Where the test is declared (report `source`; project-relative, 1-based). */
  declaredAt?: SourceRef;
  /** Where the failing step is (VSF-040): the deciding attempt's failed step with a known source. */
  failedAt?: SourceRef;
}

/** A place in a project file as the report gives it: e2e's path (project-relative POSIX), 1-based line. */
export interface SourceRef {
  file: string;
  line: number;
  column?: number;
}

export interface RunError {
  code: string;
  message: string;
}

export interface NormalizedRun {
  status: string;
  exitCode: number | null;
  results: NormalizedResult[];
  runErrors: RunError[];
  /** Artifact paths that were rejected (outside the results dir). */
  rejectedArtifacts: string[];
  usage: RunUsage;
}
