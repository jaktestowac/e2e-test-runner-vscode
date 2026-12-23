// One project's part of a run, without VS Code (ADR 0002, decision 3a): plan → widening / live /
// budget checks → run lock → invocations → report mapping → ledger entry and run.json. The extension's
// run handler and the agent service both drive it; everything user-facing goes through SessionPorts.
import { join } from 'node:path';
import { addModelsToReport } from '../artifacts/reportModels.ts';
import { OutputLog, defaultRedaction } from '../artifacts/outputLog.ts';
import type { LockHolder, RunLocks } from '../artifacts/runLock.ts';
import { readSource } from '../artifacts/readSource.ts';
import { newRunId, runDir as runDirOf, runOutputDir } from '../artifacts/runPaths.ts';
import { ledgerLabel, ledgerResult, ledgerUsage, type LedgerResult, type LedgerRun } from '../history/ledger.ts';
import { writeRunFile } from '../history/runFiles.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { variantId as makeVariantId } from '../model/ids.ts';
import type { NormalizedRun, RunUsage, TestUsage } from '../model/results.ts';
import { selectionArgs } from '../model/selection.ts';
import type { ProjectContext, ProjectInfo, TestVariant, VariantId } from '../model/types.ts';
import type { E2eAdapter, RunRequest } from '../runner/e2eAdapter.ts';
import { combineRunUsage } from '../stats/usageStore.ts';
import { formatRunUsage, formatTestUsage } from '../stats/usageFormat.ts';
import type { RunProfileProvider } from './profiles.ts';
import { LineSplitter, ResultDirWatcher, matchListLine, prefixIndex } from './progress.ts';
import { placeFromSource } from './failurePlace.ts';
import { mapRun, type MappedResult } from './resultMapper.ts';
import type { EvidenceRecord, OwnedRun } from './runHistory.ts';
import { planRun, type Invocation, type Plan, type PlanContext } from './selectionPlanner.ts';

export type Outcome = { exitCode: number | null; aborted: boolean; report?: NormalizedRun; reportError?: string };

export const describeVariant = (v: TestVariant | undefined): string => (v ? `${v.file} › ${v.titlePath.join(' › ')} [${v.target}]` : '(unknown)');

export interface SessionInput {
  project: ProjectInfo;
  context: ProjectContext;
  adapter: Pick<E2eAdapter, 'preflight' | 'run'>;
  /** Every discovered variant of the project. */
  variants: readonly TestVariant[];
  include: readonly VariantId[];
  exclude: readonly VariantId[];
  profile: RunProfileProvider;
  /** Effective CLI flags and summary notes (profile + run options). */
  flags: readonly string[];
  notes: readonly string[];
  bridgePath: string;
  signal: AbortSignal;
  /** ISO time the run was requested (ledger). */
  at: string;
  liveConfirmThreshold: number;
  discoveryTimeoutMs: number;
  locks: RunLocks;
  /** 'wait' queues behind another process's run (extension); 'fail' refuses (agent). */
  lockPolicy: 'wait' | 'fail';
  source: 'vscode' | 'agent';
  /** Told why each planner strategy declined (agent `why`, VSF-042); VS Code passes none. */
  planNote?: (strategy: string, reason: string) => void;
}

export interface SessionPorts {
  /** Run output; with a variant id it is attached to that test. */
  append(text: string, variantId?: VariantId): void;
  log: { info(msg: string): void; warn(msg: string): void; error(msg: string): void };
  started(id: VariantId): void;
  enqueued(ids: readonly VariantId[]): void;
  /** Final result of a planned variant. */
  result(id: VariantId, r: MappedResult): void;
  /** Variants that end without running (refused, cancelled before start). */
  skip(ids: readonly VariantId[]): void;
  /** Variants that cannot run because of an error (e.g. planning failed). */
  fail(ids: readonly VariantId[], message: string): void;
  confirmWidening(lines: string[]): Promise<boolean>;
  /** Only asked above the live threshold (D5). */
  confirmLive(count: number): Promise<boolean>;
  /** Budget guard (FR-18); absent = no budget. */
  confirmBudget?(planned: readonly VariantId[]): Promise<boolean>;
  blocked?(reason: string): void;
  /** Runs the invocations through the caller's queue (D12); absent = run at once. */
  schedule?(start: () => Promise<void>): Promise<void>;
  /** Replaces the process run (debug sessions). */
  runInvocation?(request: RunRequest): Promise<Outcome>;
  /** Short label used to prefix per-test output lines; undefined = no line. */
  shortLabel?(id: VariantId): string | undefined;
  /** Label of a test in the usage list. */
  usageLabel?(id: VariantId): string;
  lockWait?(holder: LockHolder | undefined): void;
  onPlan?(strategy: string): void;
  onInvocation?(info: OwnedRun): void;
  onEvidence?(id: VariantId, record: EvidenceRecord): void;
}

export type SessionResult =
  | { kind: 'empty' | 'blocked'; reason: string }
  | { kind: 'error'; message: string }
  | { kind: 'refused'; step: 'widening' | 'live' | 'budget' | 'locked'; plan?: Plan; holder?: LockHolder }
  | {
      kind: 'ran';
      plan: Plan;
      planned: VariantId[];
      cancelled: boolean;
      ledger?: LedgerRun;
      usage?: RunUsage;
      usageTests: { variantId: VariantId; label: string; usage: TestUsage }[];
    };

/** What one project contributes while its invocations run. */
interface Execution {
  variants: TestVariant[];
  byPrefix: ReadonlyMap<string, TestVariant>;
  usageParts: RunUsage[];
  usageTests: { variantId: VariantId; label: string; usage: TestUsage }[];
  ledger: Record<VariantId, LedgerResult>;
  folders: string[];
}

type PlanInput = Pick<SessionInput, 'variants' | 'include' | 'exclude' | 'adapter' | 'context' | 'signal' | 'discoveryTimeoutMs' | 'planNote'>;

/** The planner's context for a session: intent and the adapter's preflight listing. */
export function sessionPlanContext(input: PlanInput): PlanContext {
  return {
    variants: input.variants,
    intent: { include: [...input.include], exclude: [...input.exclude] },
    preflight: (selection) => input.adapter.preflight(input.context, selection, input.signal, input.discoveryTimeoutMs),
    ...(input.planNote ? { note: input.planNote } : {}),
  };
}

/** Plans the selection (preflight listing only; runs no test body). */
export function planSession(input: PlanInput): Promise<Plan> {
  return planRun(sessionPlanContext(input));
}

export const plannedVariants = (plan: Plan): VariantId[] => ('invocations' in plan ? [...new Set(plan.invocations.flatMap((i) => i.variants))] : []);

export async function runSession(input: SessionInput, ports: SessionPorts): Promise<SessionResult> {
  return new Session(input, ports).run();
}

class Session {
  private readonly input: SessionInput;
  private readonly ports: SessionPorts;
  private readonly byId: Map<VariantId, TestVariant>;

  constructor(input: SessionInput, ports: SessionPorts) {
    this.input = input;
    this.ports = ports;
    this.byId = new Map(input.variants.map((v) => [v.id, v]));
  }

  private get aborted(): boolean {
    return this.input.signal.aborted;
  }

  async run(): Promise<SessionResult> {
    const { input, ports } = this;
    const { include, profile } = input;
    ports.append(`Planning ${include.length} test(s) in ${input.project.label}…\n`);

    let plan: Plan;
    try {
      plan = await planSession(input);
    } catch (e) {
      const message = `Could not plan the run: ${errorMessage(e)}`;
      ports.fail(include, message);
      ports.log.error(`${input.project.label}: ${message}`);
      return { kind: 'error', message };
    }
    if (this.aborted) return { kind: 'ran', plan, planned: [], cancelled: true, usageTests: [] };
    ports.onPlan?.('strategy' in plan ? plan.strategy : plan.kind);
    if (plan.kind === 'empty' || plan.kind === 'blocked') {
      ports.append(`${plan.reason}\n`);
      if (plan.kind === 'blocked') {
        ports.skip(include);
        ports.blocked?.(plan.reason);
      }
      return { kind: plan.kind, reason: plan.reason };
    }
    if (plan.kind === 'widened') {
      const lines = [
        ...plan.extra.map((id) => `+ ${describeVariant(this.byId.get(id))}`),
        ...plan.excludedDependencies.map((id) => `! excluded but required: ${describeVariant(this.byId.get(id))}`),
      ];
      if (!(await ports.confirmWidening(lines))) {
        ports.append('Cancelled: the selection could not be run exactly.\n');
        ports.skip(include);
        return { kind: 'refused', step: 'widening', plan };
      }
    }

    const planned = plannedVariants(plan);
    // D5: listing cannot tell agent-backed tests apart (SPIKE-07), so count every planned variant.
    if (profile.costPolicy === 'scale-confirm') {
      if (planned.length > input.liveConfirmThreshold) {
        if (!(await ports.confirmLive(planned.length))) {
          ports.skip(include);
          return { kind: 'refused', step: 'live', plan };
        }
      } else {
        ports.append('Live mode: tests that use agents may call a model, and calls may be billed.\n');
      }
    }
    if (ports.confirmBudget && !(await ports.confirmBudget(planned))) {
      ports.append('Cancelled: the estimated model cost is above e2eRunner.costBudgetPerRun.\n');
      ports.skip(include);
      return { kind: 'refused', step: 'budget', plan };
    }

    // Run lock (ADR 0002, 3b): one e2e run per project across the extension and the agent server.
    const lockId = newRunId();
    let release: (() => void) | undefined;
    if (input.lockPolicy === 'fail') {
      const attempt = input.locks.tryAcquire(input.context.rootPath, lockId);
      if (!attempt.ok) {
        ports.skip(include);
        return { kind: 'refused', step: 'locked', plan, ...(attempt.holder ? { holder: attempt.holder } : {}) };
      }
      release = attempt.release;
    } else {
      release = await input.locks.acquire(input.context.rootPath, lockId, input.signal, (holder) => {
        ports.append(`Waiting for another run of this project to finish${holder ? ` (${holder.owner === 'agent' ? 'started by a coding agent' : 'another VS Code window'}, pid ${holder.pid})` : ''}…\n`);
        ports.lockWait?.(holder);
      });
      if (!release) return { kind: 'ran', plan, planned, cancelled: true, usageTests: [] };
    }

    try {
      return await this.execute(plan, planned);
    } finally {
      release();
    }
  }

  private async execute(plan: Exclude<Plan, { kind: 'empty' | 'blocked' }>, planned: VariantId[]): Promise<SessionResult> {
    const { input, ports } = this;
    ports.enqueued(planned);
    const targets = [...new Set(planned.map((id) => this.byId.get(id)?.target))].join(', ');
    ports.append(
      `Running ${planned.length} variant(s) (${plan.dependencies.length} dependency) on ${targets} · ${input.profile.description}` +
        `${input.notes.map((n) => ` · ${n}`).join('')} · ${plan.invocations.length} invocation(s) via ${plan.strategy}\n`,
    );

    const plannedSet = new Set(planned);
    const variants = input.variants.filter((v) => plannedSet.has(v.id));
    const exec: Execution = { variants, byPrefix: prefixIndex(variants), usageParts: [], usageTests: [], ledger: {}, folders: [] };
    for (const invocation of plan.invocations) {
      if (this.aborted) break;
      const start = (): Promise<void> => this.invoke(exec, invocation);
      await (ports.schedule ? ports.schedule(start) : start());
    }
    const usage = exec.usageParts.length > 0 ? combineRunUsage(exec.usageParts) : undefined;
    let ledger: LedgerRun | undefined;
    if (exec.folders.length > 0) {
      ledger = {
        id: exec.folders[0]!,
        projectId: input.project.id,
        projectLabel: input.project.label,
        at: input.at,
        profileId: input.profile.id,
        profileLabel: input.profile.label,
        cancelled: this.aborted,
        folders: exec.folders,
        results: exec.ledger,
        ...(usage ? { usage: ledgerUsage(usage) } : {}),
        source: input.source,
      };
      try {
        writeRunFile(input.context.rootPath, ledger);
      } catch (e) {
        ports.log.warn(`run ${ledger.id}: could not write run.json: ${errorMessage(e)}`);
      }
    }
    return { kind: 'ran', plan, planned, cancelled: this.aborted, ...(ledger ? { ledger } : {}), ...(usage ? { usage } : {}), usageTests: exec.usageTests };
  }

  private async invoke(exec: Execution, invocation: Invocation): Promise<void> {
    const { input, ports } = this;
    if (this.aborted) {
      ports.skip(invocation.variants);
      return;
    }
    const { context } = input;
    const runId = newRunId();
    const runDir = runDirOf(context.rootPath, runId);
    const request: RunRequest = { selection: invocation.selection, outputDir: runOutputDir(runId), flags: input.flags, bridgePath: input.bridgePath };
    const watcher = new ResultDirWatcher(join(runDir, 'results'), exec.byPrefix, (v) => ports.started(v.id));
    ports.onInvocation?.({ projectRoot: context.rootPath, runId, dir: runDir, at: new Date().toISOString() });
    ports.log.info(`run ${runId}: e2e run ${selectionArgs(invocation.selection).join(' ')} ${input.flags.join(' ')}`.trim());
    watcher.start();
    const output = new OutputLog();
    let outcome: Outcome;
    try {
      outcome = ports.runInvocation ? await ports.runInvocation(request) : await this.processInvocation(exec, request, output);
    } finally {
      watcher.stop();
      // VSF-024: e2e's own output stays with the run (redacted, capped); a debug run has none here.
      output.write(runDir, defaultRedaction([context.rootPath]));
    }
    this.report(exec, invocation, runId, runDir, outcome);
    // VSF-061: before the run ends, so the root .e2e copy (VSF-056) is made from the finished page.
    if (outcome.report) {
      try {
        if (await addModelsToReport(context.rootPath, runId, outcome.report.usage)) ports.log.info(`run ${runId}: models added to the HTML report`);
      } catch (e) {
        ports.log.warn(`run ${runId}: could not add the models to the HTML report: ${errorMessage(e)}`);
      }
    }
  }

  /** A failure to start e2e (missing Node, permissions) becomes an explained error, not a stuck run. */
  private async processInvocation(exec: Execution, request: RunRequest, output: OutputLog): Promise<Outcome> {
    const lines = new LineSplitter();
    try {
      return await this.input.adapter.run(this.input.context, request, {
        signal: this.input.signal,
        onStderr: (chunk) => {
          output.append(chunk);
          this.ports.append(chunk);
          for (const line of lines.push(chunk)) {
            const m = matchListLine(line, exec.variants);
            if (m) this.ports.started(m.variant.id); // a finished line also proves it started
          }
        },
        onStdout: (chunk) => output.append(chunk),
      });
    } catch (e) {
      const reportError = `e2e could not start: ${errorMessage(e)}`;
      output.append(`${reportError}\n`);
      return { exitCode: null, aborted: false, reportError };
    }
  }

  private report(exec: Execution, invocation: Invocation, runId: string, runDir: string, outcome: Outcome): void {
    const { input, ports } = this;
    const projectId = input.project.id;
    const toVariant = (fid: string): VariantId => makeVariantId(projectId, fid);
    const cancelled = this.aborted || outcome.aborted;
    const mapped = mapRun({
      planned: invocation.variants,
      toVariant,
      ...(outcome.report ? { report: outcome.report } : {}),
      ...(outcome.reportError ? { reportError: outcome.reportError } : {}),
      cancelled,
    });
    for (const m of mapped.runMessages) {
      ports.append(`${m}\n`);
      ports.log.warn(`run ${runId}: ${m}`);
    }
    for (const a of mapped.anomalies) ports.log.warn(`run ${runId}: ${a}`);
    const reported = new Map((outcome.report?.results ?? []).map((r) => [toVariant(r.frameworkId), r]));
    const sources = new Map<string, string | undefined>();
    const readTest = (file: string): string | undefined => {
      if (!sources.has(file)) sources.set(file, readSource(input.context.rootPath, file));
      return sources.get(file);
    };
    for (const [id, result] of mapped.byVariant) {
      const v = this.byId.get(id);
      const place = v && !result.failedAt && (result.state === 'failed' || result.state === 'errored') ? placeFromSource(v.file, v.source?.line, reported.get(id)?.failedStep, readTest) : undefined;
      ports.result(id, place ? { ...result, failedAt: place } : result);
      const fallback = cancelled && result.state === 'skipped' ? 'interrupted' : result.state;
      exec.ledger[id] = ledgerResult(v ? ledgerLabel(v) : id, v?.file, runId, fallback, reported.get(id));
    }
    exec.folders.push(runId);
    for (const r of outcome.report?.results ?? []) {
      const id = toVariant(r.frameworkId);
      if (!mapped.byVariant.has(id)) continue;
      ports.onEvidence?.(id, { runId, outputDir: runDir, frameworkId: r.frameworkId, artifacts: r.artifacts });
      if (!r.usage) continue;
      const short = ports.shortLabel ? ports.shortLabel(id) : undefined;
      if (short !== undefined) ports.append(`${short}: ${formatTestUsage(r.usage)}\n`, id);
      const v = this.byId.get(id);
      exec.usageTests.push({ variantId: id, label: ports.usageLabel?.(id) ?? (v ? ledgerLabel(v) : id), usage: r.usage });
    }
    // FR-14: one usage line per invocation, from the report only.
    if (outcome.report) {
      exec.usageParts.push(outcome.report.usage);
      const line = formatRunUsage(outcome.report.usage);
      ports.append(`${line}\n`);
      ports.log.info(`run ${runId}: ${line}`);
    }
    ports.log.info(`run ${runId}: exit ${outcome.exitCode}${outcome.aborted ? ' (cancelled)' : ''}; output in ${runDir}`);
  }
}
