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

/** Usage of one model (VSF-061), named "provider/model" as in e2e's report. */
export interface ModelUsage {
  name: string;
  /** 0 = not called: only steps it recorded earlier were replayed. */
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Agent steps replayed from a recording this model made. */
  replayedSteps: number;
  /** Set when some of its tokens are an adapter upper bound. */
  upperBound?: true;
  /** Set for a coding agent driven over ACP (`@e2e-dev/acp`): each of its calls is a whole prompt turn. */
  acp?: true;
  /** Absent with calls = unknown, never 0. */
  costUsd?: number;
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
  /** Models called, or whose recorded steps were replayed; sorted by name. */
  models: ModelUsage[];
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
  /** Models of all tests; sorted by name. */
  models: ModelUsage[];
}

/** When one attempt ran (VSF-055): for the run timeline. */
export interface AttemptTiming {
  /** Epoch milliseconds of the attempt's `startedAt`. */
  startMs: number;
  durationMs: number;
  status: string;
}

/** Time a result spent in one kind of step, over all its attempts (VSF-055). */
export interface StepTime {
  /** Report `kind` ("app", "locator", "assertion", "session", "agent", …). */
  kind: string;
  /** Report `api` ("app.open", "expect.toHaveText", …); the kind when the step names none. */
  api: string;
  count: number;
  ms: number;
}

export interface NormalizedResult {
  /** One entry per attempt that reports a start and a duration, in report order. */
  timings?: AttemptTiming[];
  /** Top-level steps grouped by kind and api, longest first; absent when the result has no step. */
  stepTimes?: StepTime[];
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
  /** Why e2e skipped it (report `skip.cause`, e.g. "explicit"). */
  skipCause?: string;
  /** Category and phase of the deciding error (report `error.category`, `error.phase`, e.g. "test", "body"). */
  errorCategory?: string;
  errorPhase?: string;
  /** Target and agent the result ran on, and its tags, as the report names them. */
  target?: string;
  agent?: string;
  tags?: string[];
  artifacts: ArtifactRef[];
  /** Where the test is declared (report `source`; project-relative, 1-based). */
  declaredAt?: SourceRef;
  /** Where the failing step is (VSF-040): the deciding attempt's failed step with a known source. */
  failedAt?: SourceRef;
  /** The deciding failed step, when the report does not say where it is (no `failedAt`). */
  failedStep?: FailedStep;
}

/** A failed step as the report names it: `agent.act` with its goal, `expect.toHaveText` with its locator. */
export interface FailedStep {
  api: string;
  label: string;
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

/** Where and on what a run happened, as the report says (VSF-054). Every field is optional: shown, never relied on. */
export interface RunInfo {
  runnerVersion?: string;
  startedAt?: string;
  /** Wall time of the invocation. */
  durationMs?: number;
  os?: string;
  arch?: string;
  runtime?: string;
  ci?: boolean;
  commit?: string;
  branch?: string;
  /** Uncommitted changes when the run started. */
  dirty?: boolean;
  targets: { id: string; platform?: string; engine?: string }[];
  /** Distinct browsers the attempts ran in ("chromium 159.0.8154.6"). */
  browsers: string[];
}

export interface NormalizedRun {
  info?: RunInfo;
  status: string;
  exitCode: number | null;
  results: NormalizedResult[];
  runErrors: RunError[];
  /** Artifact paths that were rejected (outside the results dir). */
  rejectedArtifacts: string[];
  usage: RunUsage;
}
