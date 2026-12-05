// Inputs and outputs of the agent tools (ADR 0002, "Tools"). Transports (CLI, MCP) declare these as
// JSON Schema; the service works with these types. No vscode imports.
import type { Verdict } from '../model/results.ts';
import type { ProjectId, VariantId } from '../model/types.ts';

/** Profiles offered to agents: 'debug' needs a VS Code debug session. */
export const AGENT_PROFILES = ['run', 'headed', 'strict', 'live'] as const;
export type AgentProfileId = (typeof AGENT_PROFILES)[number];

export type AgentSelection =
  | { variantIds: VariantId[] }
  | { projectId: ProjectId; files: { file: string; line?: number | undefined }[]; target?: string | undefined; agent?: string | undefined }
  | { projectId: ProjectId; all: true; target?: string | undefined; agent?: string | undefined };
// Inputs come from outside (MCP/CLI arguments), so their optional fields also accept an explicit undefined.

export interface Usage {
  modelCalls: number;
  tokens: number;
  /** Absent = unknown, never 0. */
  costUsd?: number;
  upperBound: boolean;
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
  /** 'running': the call's timeout passed; the run goes on — poll get_run or cancel_run. */
  status: 'finished' | 'cancelled' | 'running';
  profile: string;
  at: string;
  source: 'vscode' | 'agent';
  summary: RunSummaryOut;
  /** First 20 failing results; get_run with verdicts lists all. */
  failures: FailureRef[];
  usage?: Usage;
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
  /** Seconds to wait before returning status 'running' (default 600). */
  timeoutSec?: number | undefined;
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
  done: number;
  total: number;
}

// ---- get_failure ----

export interface GetFailureInput {
  runId: string;
  variantId: VariantId;
  traceTailLines?: number | undefined;
}

export interface FailureDetail extends VariantRef {
  runId: string;
  verdict: Verdict;
  attempts: number;
  error?: { code?: string; message: string; expected?: string; actual?: string };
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
