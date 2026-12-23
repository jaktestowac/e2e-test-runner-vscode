// Inputs and outputs of the agent tools (ADR 0002, "Tools"). Transports (CLI, MCP) declare these as
// JSON Schema; the service works with these types. No vscode imports.
import type { LockOwnerKind } from '../artifacts/runLock.ts';
import type { HistoryAggregate, HistoryEntry } from '../history/testHistory.ts';
import type { Verdict } from '../model/results.ts';
import type { ProjectId, VariantId } from '../model/types.ts';
import type { FailureLocation, SourceLine } from './failureLocation.ts';
import type { SettingSource } from './settingsFile.ts';

/** Profiles offered to agents: 'debug' needs a VS Code debug session. */
export const AGENT_PROFILES = ['run', 'headed', 'strict', 'live'] as const;
export type AgentProfileId = (typeof AGENT_PROFILES)[number];

export type AgentSelection =
  | { variantIds: VariantId[] }
  | { projectId: ProjectId; files: { file: string; line?: number | undefined }[]; target?: string | undefined; agent?: string | undefined }
  | { projectId: ProjectId; all: true; target?: string | undefined; agent?: string | undefined }
  /** VSF-031: what list_tests shows for these filters (tags: all of them; grep: title-path substring). */
  | { projectId: ProjectId; tags?: string[] | undefined; grep?: string | undefined; target?: string | undefined; agent?: string | undefined };
// Inputs come from outside (MCP/CLI arguments), so their optional fields also accept an explicit undefined.

export interface Usage {
  modelCalls: number;
  tokens: number;
  /** Absent = unknown, never 0. */
  costUsd?: number;
  upperBound: boolean;
  /** "provider/model" names, called or replayed from their recordings; absent = not recorded. */
  models?: string[];
}

export interface VariantRef {
  variantId: VariantId;
  label: string;
  file?: string;
  /** 1-based declaration line, when known from the listing. */
  line?: number;
}

export type AgentErrorCode =
  | 'BAD_INPUT'
  | 'NO_PROJECT'
  | 'UNKNOWN_PROJECT'
  | 'UNKNOWN_VARIANT'
  | 'UNKNOWN_RUN'
  | 'NO_TRACE'
  | 'NO_SCREENSHOT'
  | 'PROJECT_UNAVAILABLE'
  | 'E2E_CLI_ERROR'
  | 'WIDENING_REQUIRED'
  | 'LIVE_CONFIRM_REQUIRED'
  | 'OVER_BUDGET'
  | 'RUN_LOCKED'
  | 'NOTHING_TO_RUN'
  | 'SELECTION_BLOCKED';

export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly data: Record<string, unknown> | undefined;
  constructor(code: AgentErrorCode, message: string, data?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

// ---- list_projects ----

export interface ProjectEntry {
  projectId: ProjectId;
  label: string;
  root: string;
  config: string;
  e2eVersion?: string;
  status: 'ok' | 'untested-version' | 'blocked';
  problem?: string;
}

// ---- list_tests ----

export interface ListTestsInput {
  projectId?: ProjectId | undefined;
  file?: string | undefined;
  /** Case-insensitive substring of the title path. */
  grep?: string | undefined;
  tags?: string[] | undefined;
  target?: string | undefined;
  agent?: string | undefined;
  includeSkipped?: boolean | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface TestEntry extends VariantRef {
  projectId: ProjectId;
  titlePath: string[];
  target: string;
  agent: string;
  tags: string[];
  kind: 'test' | 'setup';
  disposition: 'run' | 'skip' | 'filtered';
  /** From stored runs: listing cannot tell agent tests apart (ADR 0001). */
  agentBacked: boolean | 'unknown';
  lastVerdict?: Verdict;
}

export interface Page<T> {
  items: T[];
  total: number;
  nextCursor?: string;
}

// ---- plan_run ----

export interface PlanRunInput {
  selection: AgentSelection;
  profile?: AgentProfileId | undefined;
}

export type PlanRequirement = 'allowExtra' | 'confirmLive' | 'overBudget';

export interface ProjectPlan {
  projectId: ProjectId;
  /** Planner result: exact / batched / widened (needs allowExtra) / empty / blocked. */
  tier: 'exact' | 'batched' | 'widened' | 'empty' | 'blocked';
  strategy?: string;
  reason?: string;
  /** Equivalent CLI, one line per invocation, run from the project root. */
  commands: string[];
  selected: VariantRef[];
  dependencies: VariantRef[];
  extra: VariantRef[];
  /** Every variant the run would execute (D5 counts these for live runs). */
  plannedCount: number;
  agentBackedCount: number;
  estimate?: { costUsd: number; priced: number; unknown: number; unseen: number };
  requires: PlanRequirement[];
  /** Widened or blocked (VSF-042): each strategy tried, in order, and why it could not run the selection exactly. */
  why?: { strategy: string; reason: string }[];
  /** Widened or blocked: up to 3 nearby selections that run exactly (try one before allowExtra). */
  alternatives?: PlanAlternative[];
}

export interface PlanAlternative {
  kind: 'describe' | 'files' | 'target' | 'file';
  label: string;
  tier: 'exact' | 'batched';
  strategy: string;
  /** Variants it runs (dependencies not counted). */
  count: number;
  addCount: number;
  dropCount: number;
  /** First 20 tests it adds / requested tests it leaves out. */
  adds: VariantRef[];
  drops: VariantRef[];
  /** Pass to run_tests or plan_run. */
  selection: { variantIds: VariantId[] };
}

export interface PlanRunResult {
  profile: AgentProfileId;
  projects: ProjectPlan[];
}

// ---- run results ----

export interface RunSummaryOut {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  errored: number;
  durationMs: number;
}

export interface FailureRef extends VariantRef {
  verdict: Verdict;
  error?: string;
}

export interface RunResult {
  runId: string;
  projectId: ProjectId;
  /** 'running': the call's timeout passed; the run goes on — wait_for_run or cancel_run. */
  status: 'finished' | 'cancelled' | 'running';
  profile: string;
  at: string;
  source: 'vscode' | 'agent';
  summary: RunSummaryOut;
  /** First 20 failing results; get_run with verdicts lists all. */
  failures: FailureRef[];
  usage?: Usage;
  /** e2e's own output (VSF-024): output.log per invocation folder, and its last lines when no test ran. */
  output?: { logs: string[]; tail?: string[] };
  notes: string[];
}

export interface GetRunInput {
  runId?: string | undefined;
  projectId?: ProjectId | undefined;
  verdicts?: Verdict[] | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface RunResultEntry extends VariantRef {
  verdict: Verdict;
  durationMs?: number;
  attempts: number;
  costUsd?: number;
}

export interface GetRunResult extends RunResult {
  results: Page<RunResultEntry>;
}

// ---- run_tests / rerun_failed / cancel_run ----

export interface RunFlags {
  profile?: AgentProfileId | undefined;
  /** Approve a widened plan (D4 tier 4); see plan_run's `extra`. */
  allowExtra?: boolean | undefined;
  /** Approve a live run above e2eRunner.liveConfirmThreshold (D5). */
  confirmLive?: boolean | undefined;
  /** Lowers the budget for this call; can never raise e2eRunner.costBudgetPerRun. */
  maxCostUsd?: number | undefined;
  /** Seconds to wait before returning status 'running' (default 45, below the 60 s client default). */
  timeoutSec?: number | undefined;
}

export interface WaitForRunInput {
  runId: string;
  /** Seconds to wait for the run to end (default 45, at most 55). */
  waitSec?: number | undefined;
}

export interface RunTestsInput extends RunFlags {
  selection: AgentSelection;
}

export interface RerunFailedInput extends RunFlags {
  runId?: string | undefined;
  projectId?: ProjectId | undefined;
}

export interface RunTestsResult {
  /** One run per project. */
  runs: RunResult[];
  /** Equivalent CLI commands, per project, one line per invocation. */
  commands: string[];
  notes: string[];
}

export interface CancelResult {
  runId: string;
  cancelled: boolean;
  reason?: 'not-running';
}

export interface RunProgress {
  message: string;
  /** Variants with a result. */
  done: number;
  /** Variants started or with a result (a result proves a start); never below done. */
  started: number;
  /** Variants enqueued for the run; 0 until known. */
  total: number;
}

// ---- get_failure ----

// ---- get_test_history (VSF-030) ----

export interface TestHistoryInput {
  variantId: VariantId;
  /** Results to return, newest first (default 20, at most 50). */
  limit?: number | undefined;
  /** Only results of this profile (default: all). */
  profile?: string | undefined;
}

export interface TestHistoryResult {
  variantId: VariantId;
  projectId: ProjectId;
  label?: string;
  entries: HistoryEntry[];
  /** Aggregates per profile, each over that profile's `limit` newest results. */
  byProfile: Record<string, HistoryAggregate>;
  notes: string[];
}

// ---- triage_run (VSF-029) ----

export interface TriageInput {
  runId?: string | undefined;
  projectId?: ProjectId | undefined;
  /** Clusters per page, largest first (default 20). */
  limit?: number | undefined;
  cursor?: string | undefined;
}

/** One failure going into triage_run's clusters. */
export type TriageItem = VariantRef & { verdict: Verdict; errorCode?: string; message?: string; expected?: string; actual?: string };

export interface FailureCluster {
  count: number;
  code?: string;
  /** The message with run-specific values replaced (<n>, <str>, <hash>, <id>). */
  message: string;
  representative: VariantRef & {
    verdict: Verdict;
    error?: { code?: string; message: string; expected?: string; actual?: string };
    /** The first step of its trace that did not pass, when the trace exists. */
    failingStep?: { n: number; status: string; text: string; details: string[] };
  };
  /** The cluster's variant ids, at most 100 (`count` is the full number; see `variantIdsCapped`). */
  variantIds: VariantId[];
  /** Set when `variantIds` (and the rerun selection) hold only the first 100 of `count`. */
  variantIdsCapped?: boolean;
  rerun: { selection: { variantIds: VariantId[] } };
}

export interface TriageResult {
  runId: string;
  projectId: ProjectId;
  status: RunResult['status'];
  /** Failed, errored and timed-out results, grouped by cause, largest first; one page of them. */
  clusters: FailureCluster[];
  /** All clusters of the run (the page is `clusters`). */
  totalClusters: number;
  nextCursor?: string;
  /** Results that passed on a retry (not clustered). */
  flaky: VariantRef[];
  notes: string[];
}

// ---- get_server_status (VSF-028) ----

export interface ServerStatus {
  root: string;
  node?: { executable: string; version: string; source: string };
  /** The settings file read, when there is one. */
  settingsFile?: string;
  overrides: Record<string, unknown>;
  limits: {
    costBudgetPerRun: { value: number; source: SettingSource };
    liveConfirmThreshold: { value: number; source: SettingSource };
    discoveryTimeoutMs: { value: number; source: SettingSource };
    defaultRunWaitSec: { value: number; source: 'default' };
  };
  projects: { projectId: ProjectId; label: string; lock: { state: 'free' } | { state: 'held'; owner: LockOwnerKind; pid: number; runId: string; at: string; stale: boolean } }[];
  /** Runs this server started that are still going. */
  activeRuns: RunListEntry[];
  notes?: string[];
}

// ---- get_screenshot (VSF-025) ----

export interface GetScreenshotInput {
  runId: string;
  variantId: VariantId;
  /** 0-based index into `screenshots` (default: the last one, usually taken at the failure). */
  index?: number | undefined;
}

export interface ScreenshotInfo {
  runId: string;
  variantId: VariantId;
  index: number;
  path: string;
  name: string;
  sizeBytes: number;
  /** Every screenshot of the variant, in evidence order. */
  screenshots: string[];
  /** Set when the image is not sent inline (too large, not an image type). */
  notInline?: string;
}

export interface ScreenshotResult {
  info: ScreenshotInfo;
  image?: { data: string; mimeType: string };
}

export interface GetFailureInput {
  runId: string;
  variantId: VariantId;
  traceTailLines?: number | undefined;
  /** Add this many source lines (max 30) around the failure location (VSF-040). */
  sourceLines?: number | undefined;
}

export interface FailureAttempt {
  /** 1-based. */
  attempt: number;
  status: string;
  durationMs?: number;
  errorCode?: string;
  message?: string;
  /**
   * Evidence files the report links to this attempt (screenshots, logs, other; inside the run folder).
   * Always empty for a serial-group member: the report links its files to the group, not the attempt
   * (they are still in `evidence`).
   */
  evidence: string[];
}

export interface FailureDetail extends VariantRef {
  runId: string;
  verdict: Verdict;
  attempts: number;
  /** Each attempt from the run's report, in order (VSF-037). Missing when the report is gone. */
  attemptList?: FailureAttempt[];
  /** The attempt that set the verdict: the last one (e2e stops retrying once an attempt passes). */
  decidingAttempt?: number;
  /** From the last attempt that failed — for a flaky result an earlier attempt than `decidingAttempt`. */
  error?: { code?: string; message: string; expected?: string; actual?: string };
  /** Where it failed (VSF-040): the failing step's place, else the declaration (`from` says which). */
  location?: FailureLocation;
  /** Where the test is declared (project-relative, 1-based). */
  declaration?: { file: string; line: number };
  /** With `sourceLines`: the source around `location`. */
  sourceLines?: SourceLine[];
  /** Why a location or source is missing or partial. */
  notes?: string[];
  traceTail?: string;
  evidence: { testDir?: string; trace?: string; screenshots: string[]; logs: string[]; other: string[] };
  /** Last 10 results of this variant, oldest first. */
  history: { runId: string; at: string; verdict: Verdict }[];
  usage?: Usage;
  /** Pass to run_tests to rerun just this variant. */
  rerun: { selection: { variantIds: VariantId[] } };
}

// ---- insights and comparison ----

export interface InsightsInput {
  projectId: ProjectId;
  window?: number | undefined;
  limit?: number | undefined;
}

export interface Insights {
  runs: number;
  flaky: (VariantRef & { flips: number; flakyCount: number; failRate: number; history: Verdict[] })[];
  slowest: (VariantRef & { lastMs: number; medianMs?: number })[];
  cost: {
    totalKnownUsd: number;
    perRun: { runId: string; at: string; costUsd?: number }[];
    topTests: (VariantRef & { knownUsd: number; unknownRuns: number })[];
  };
}

export interface RegressionsInput {
  projectId: ProjectId;
  window?: number | undefined;
  /** Latest duration must be at least this × the median of earlier runs (default 1.5). */
  ratio?: number | undefined;
  /** And at least this much slower (default 1000). */
  minDeltaMs?: number | undefined;
  limit?: number | undefined;
}

export interface Regressions {
  runs: number;
  regressions: (VariantRef & { latestMs: number; medianMs: number; ratio: number; samples: number })[];
}

// ---- list_runs ----

export interface ListRunsInput {
  projectId?: ProjectId | undefined;
  source?: 'vscode' | 'agent' | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface RunListEntry {
  runId: string;
  projectId: ProjectId;
  at: string;
  status: RunResult['status'];
  source: 'vscode' | 'agent';
  profile: string;
  summary: RunSummaryOut;
  usage?: Usage;
}

// ---- diagnose_project ----

export interface DiagnoseInput {
  projectId: ProjectId;
}

export interface Diagnosis {
  projectId: ProjectId;
  label: string;
  status: ProjectEntry['status'];
  e2eVersion?: string;
  node?: { executable: string; version: string; source: string };
  /** Why the project cannot run, or warnings, each with what to do about it. */
  problems: { severity: 'error' | 'warning'; code: string; message: string; remedy?: string }[];
  /** `e2e doctor --json` (loads the config, never calls models); absent when the project is blocked. */
  doctor?: { ok: boolean; checks: { id: string; status: 'pass' | 'fail' | 'skip' | 'warn' | 'unknown'; message: string; code?: string; target?: string; agent?: string }[] };
  doctorError?: string;
}

// ---- get_trace ----

export interface GetTraceInput {
  runId: string;
  variantId: VariantId;
  /** First step to return (1-based, default 1). */
  fromStep?: number | undefined;
  /** Steps to return (default 50). */
  maxSteps?: number | undefined;
  /** Only steps that did not pass (fail, warn, skip). */
  onlyProblems?: boolean | undefined;
  /** Section headings to include (e.g. "Screen at failure"); default all. */
  sections?: string[] | undefined;
}

export interface TraceResult {
  runId: string;
  variantId: VariantId;
  trace: string;
  title: string;
  header: string;
  steps: { n: number; status: 'pass' | 'fail' | 'warn' | 'skip' | 'none'; text: string; durationMs?: number; details: string[] }[];
  stepsTotal: number;
  /** Pass as fromStep for the next steps. */
  nextStep?: number;
  sections: { heading: string; text: string }[];
  /** Headings left out by `sections`. */
  otherSections: string[];
}

// ---- get_stats ----

export type StatsBreakdown = 'tag' | 'describe' | 'file' | 'folder';

export interface StatsInput {
  projectId?: ProjectId | undefined;
  /** Breakdowns to include (default tag, describe, folder; file can be long). */
  breakdowns?: StatsBreakdown[] | undefined;
}

export interface ProjectStatsOut {
  projectId: ProjectId;
  label: string;
  tests: number;
  variants: { total: number; test: number; setup: number; run: number; skipped: number; filtered: number };
  serialGroups: number;
  sessions: string[];
  targets: Record<string, number>;
  agents: Record<string, number>;
  byTag?: Record<string, { tests: number; variants: number }>;
  byTopLevelDescribe?: Record<string, { tests: number; variants: number }>;
  byFile?: Record<string, { tests: number; variants: number }>;
  byFolder?: Record<string, { tests: number; variants: number }>;
}

export interface Stats {
  projects: ProjectStatsOut[];
  totals: { projects: number; tests: number; variants: number; skipped: number };
}

export interface CompareInput {
  baseRunId: string;
  headRunId: string;
}

export interface Comparison {
  newlyFailing: VariantRef[];
  fixed: VariantRef[];
  stillFailing: VariantRef[];
  added: VariantRef[];
  removed: VariantRef[];
  slower: (VariantRef & { baseMs?: number; headMs?: number })[];
  faster: (VariantRef & { baseMs?: number; headMs?: number })[];
  costDeltaUsd?: number;
  unchanged: number;
}
