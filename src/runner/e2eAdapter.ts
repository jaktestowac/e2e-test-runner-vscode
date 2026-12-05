// Extension point (PRD §9.6): one adapter per supported e2e minor, chosen by version.
import type { NormalizedRun } from '../model/results.ts';
import type { ProjectContext, TestVariant } from '../model/types.ts';
import type { DoctorReport } from '../model/doctor.ts';
import type { Selection } from '../model/selection.ts';
import type { StepCommand, StepState } from '../model/step.ts';
import type { ProcessCommand } from './processSupervisor.ts';

export interface DiscoveryResult {
  variants: TestVariant[];
  durationMs: number;
}

export interface RunRequest {
  selection: Selection;
  /** Project-relative output directory for this invocation (must be inside the project). */
  outputDir: string;
  /** Extra CLI flags from the run profile (e.g. --headed, --strict-cache, --workers 1). */
  flags: readonly string[];
  /** Extra environment (e.g. NODE_OPTIONS for debugging). */
  env?: Readonly<Record<string, string>>;
  /** Absolute path of the interrupt bridge preloaded with --import. */
  bridgePath: string;
}

export interface RunHooks {
  signal: AbortSignal;
  onStdout?(chunk: string): void;
  onStderr?(chunk: string): void;
}

export interface RunOutcome {
  exitCode: number | null;
  aborted: boolean;
  durationMs: number;
  /** Parsed report, when one was written and readable. */
  report?: NormalizedRun;
  /** Why no report is available (missing, unreadable, contract mismatch). */
  reportError?: string;
  stderrTail: string;
}

/** Optional step-mode capability of an adapter. */
export interface StepSupport {
  /** Starts a stepped run of one selection; returns at the first held step. */
  start(project: ProjectContext, selection: Selection, outputDir: string, flags: readonly string[], signal: AbortSignal): Promise<StepState>;
  /** next (run the held step), rest (run the remainder unheld) or stop (interrupt). */
  control(project: ProjectContext, command: StepCommand, signal: AbortSignal): Promise<StepState>;
}

export interface E2eAdapter {
  /** Human-readable supported range, e.g. "0.26.x". */
  readonly supports: string;
  /** Optional run options this e2e line supports (SPIKE-09); gates panel controls. */
  readonly capabilities: { readonly updateSnapshots: boolean };
  /** True when this adapter is the right one for an installed e2e version. */
  matches(version: string): boolean;
  /** Lists tests. Rejects with E2eCliError (CLI said no) or ContractError (output unreadable). */
  discover(project: ProjectContext, signal: AbortSignal, timeoutMs: number): Promise<DiscoveryResult>;
  /** Lists what a selection would run (no run-only flags, no cost-bearing filters). */
  preflight(project: ProjectContext, selection: Selection, signal: AbortSignal, timeoutMs: number): Promise<TestVariant[]>;
  /** The exact command a run would use (shared with the Debug profile). */
  runCommand(project: ProjectContext, request: RunRequest): ProcessCommand;
  /** Runs, waits, and reads the report. Abort climbs the interrupt ladder. */
  run(project: ProjectContext, request: RunRequest, hooks: RunHooks): Promise<RunOutcome>;
  /** `e2e doctor --json` (never --check-model, which calls models). */
  doctor(project: ProjectContext, signal: AbortSignal, timeoutMs: number): Promise<DoctorReport>;
  /** Step mode, when this e2e line supports it (SPIKE-08). Optional: new adapters may leave it out. */
  readonly step?: StepSupport;
  /** Reads the report of a finished invocation (used after debug sessions). */
  readReport(project: ProjectContext, outputDir: string, aborted: boolean, exitCode: number | null): Promise<Pick<RunOutcome, 'report' | 'reportError'>>;
}
