// Native run handler: request → intent → save check → per project: resolve → runSession (plan,
// confirmations, lock, queue, execute, mapping, ledger) → TestRun states. The orchestration lives in
// runSession.ts (no vscode, shared with the agent service, ADR 0002); this file is vscode glue.
import { resolve } from 'node:path';
import * as vscode from 'vscode';
import type { RunLocks } from '../artifacts/runLock.ts';
import { setting } from '../settings.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { isStrictlyInside } from '../model/paths.ts';
import type { RunUsage, TestUsage } from '../model/results.ts';
import type { ProjectId, TestVariant, VariantId } from '../model/types.ts';
import { describeDiagnostic } from '../projects/diagnostics.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import type { LedgerRun } from '../history/ledger.ts';
import { runUnderDebugger } from './debugRun.ts';
import { layoutMessage } from './failurePlace.ts';
import { expandIntent, type ItemIndex, type ProjectIntent } from './intent.ts';
import type { RunProfileProvider } from './profiles.ts';
import type { MappedResult } from './resultMapper.ts';
import type { EvidenceRecord, OwnedRun, RunRecord } from './runHistory.ts';
import { effectiveRun, type EffectiveRun, type RunOptionState } from './runOptions.ts';
import { confirmDisabledTargets, confirmLiveRun, confirmWidening, handleDirtyFiles } from './runPrompts.ts';
import type { RunQueue } from './runQueue.ts';
import { runSession, type Outcome, type SessionPorts } from './runSession.ts';
import { itemsById } from './testItems.ts';

export interface RunHandlerDeps {
  controller: vscode.TestController;
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  queue: RunQueue;
  /** Per-project run lock shared with the agent server (ADR 0002). */
  locks: RunLocks;
  bridgePath: string;
  index(): ItemIndex;
  variantsOf(projectId: ProjectId): readonly TestVariant[];
  enabledTargets(projectId: ProjectId): readonly string[] | undefined;
  /** Observer for tests and rerun bookkeeping. */
  onResult?(variantId: VariantId, state: MappedResult['state']): void;
  /** A run folder the extension is about to create (ownership for Clean Old Runs). */
  onInvocation?(info: OwnedRun): void;
  /** Evidence location for a variant's latest result. */
  onEvidence?(variantId: VariantId, record: EvidenceRecord): void;
  /** The finished run, for Rerun Last / Rerun Failed. */
  onRunComplete?(record: RunRecord): void;
  /** The planner tier used for a project (for Copy Diagnostics). */
  onPlan?(projectId: ProjectId, strategy: string): void;
  /** Panel run options (FR-15): read once per run. */
  runOptions?(): RunOptionState;
  /** The one-shot snapshot option was applied to a run and must be switched off. */
  onOneShotConsumed?(): void;
  /** Model usage of a finished run for one project (all its invocations combined). */
  onUsage?(projectId: ProjectId, usage: RunUsage, tests: { variantId: VariantId; label: string; usage: TestUsage }[]): void;
  /** A single-test run failed (Show trace on failure). */
  onSingleFailure?(item: vscode.TestItem): void;
  /** e2eRunner.revealOutput: never | onRun | onFailure. */
  revealOutput?(): 'never' | 'onRun' | 'onFailure';
  /** The effective flags and summary notes of a run (observer for tests). */
  onRunFlags?(flags: readonly string[], notes: readonly string[]): void;
  /** A finished (or cancelled) run of one project, for the run ledger (FR-16). */
  onProjectRun?(run: LedgerRun): void;
  /** Budget guard (FR-18): asked before a planned run starts; false skips the project's tests. */
  confirmBudget?(projectId: ProjectId, planned: readonly VariantId[], profile: RunProfileProvider): Promise<boolean>;
}

const crlf = (s: string): string => s.replace(/\r?\n/g, '\r\n');

/** The Test Explorer message of a failed or errored result (a diff when expected and actual are known). One rule for VS Code runs and mirrored agent runs (VSF-050). */
export function resultMessage(r: Pick<MappedResult, 'state' | 'message' | 'expected' | 'actual' | 'failedAt'>, rootPath: string | undefined): vscode.TestMessage {
  const text = layoutMessage(r.message ?? (r.state === 'failed' ? 'Test failed' : 'The test could not run'));
  const message = r.state === 'failed' && r.expected !== undefined && r.actual !== undefined ? vscode.TestMessage.diff(text, r.expected, r.actual) : new vscode.TestMessage(text);
  // Shown at the failing step; without a place inside the project, VS Code shows it at the test's declaration.
  const path = r.failedAt && rootPath !== undefined ? resolve(rootPath, r.failedAt.file) : undefined;
  if (r.failedAt && path !== undefined && isStrictlyInside(resolve(rootPath!), path)) {
    message.location = new vscode.Location(vscode.Uri.file(path), new vscode.Position(r.failedAt.line - 1, Math.max(0, (r.failedAt.column ?? 1) - 1)));
  }
  return message;
}

export function createRunHandler(deps: RunHandlerDeps, profile: RunProfileProvider) {
  return async (request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> => {
    const allVariants = new Map<VariantId, TestVariant>();
    for (const p of deps.registry.all()) for (const v of deps.variantsOf(p.info.id)) allVariants.set(v.id, v);

    const intents = expandIntent(
      request.include?.map((i) => i.id),
      (request.exclude ?? []).map((i) => i.id),
      deps.index(),
      (id) => allVariants.get(id)?.target,
      (p) => deps.enabledTargets(p),
    );

    for (const [, intent] of intents) {
      if (intent.explicitDisabled.length === 0) continue;
      const targets = [...new Set(intent.explicitDisabled.map((id) => allVariants.get(id)?.target ?? ''))];
      if (await confirmDisabledTargets(targets)) intent.include.push(...intent.explicitDisabled);
    }
    for (const [p, intent] of intents) if (intent.include.length === 0) intents.delete(p);
    if (intents.size === 0) {
      void vscode.window.showInformationMessage('Nothing to run: the selection has no tests on the enabled targets.');
      return;
    }

    const roots = [...intents.keys()].map((p) => deps.registry.get(p)?.info.rootPath).filter((r): r is string => !!r);
    if (!(await handleDirtyFiles(roots))) return;

    await new HandlerRun(deps, profile, request, token, intents).execute();
  };
}

/** One accepted run request: owns the TestRun, the abort signal and the record until it ends. */
class HandlerRun {
  private readonly deps: RunHandlerDeps;
  private readonly profile: RunProfileProvider;
  private readonly intents: Map<ProjectId, ProjectIntent>;
  private readonly run: vscode.TestRun;
  private readonly items: Map<string, vscode.TestItem>;
  private readonly abort = new AbortController();
  private readonly cancelSubs: vscode.Disposable[];
  private readonly record: RunRecord;
  private readonly options: EffectiveRun;
  private readonly reveal: 'never' | 'onRun' | 'onFailure';
  /** Every state change goes through settle(), so a cancelled run can settle whatever is left (FR-05). */
  private readonly settled = new Set<string>();

  constructor(deps: RunHandlerDeps, profile: RunProfileProvider, request: vscode.TestRunRequest, token: vscode.CancellationToken, intents: Map<ProjectId, ProjectIntent>) {
    this.deps = deps;
    this.profile = profile;
    this.intents = intents;
    this.run = deps.controller.createTestRun(request, `e2e: ${profile.label}`, true);
    this.items = itemsById(deps.controller);
    this.cancelSubs = [
      token.onCancellationRequested(() => this.abort.abort()),
      // Runs started from commands (reruns) are stopped through the TestRun's own token.
      this.run.token.onCancellationRequested(() => this.abort.abort()),
    ];
    this.record = { at: new Date().toISOString(), profileId: profile.id, projects: {}, results: {}, cancelled: false };
    // Panel run options apply to this whole run; the one-shot snapshot option is consumed here.
    this.options = effectiveRun(profile.id, profile.flags, deps.runOptions?.() ?? { showBrowser: false, updateSnapshotsNextRun: false });
    if (this.options.consumedOneShot) deps.onOneShotConsumed?.();
    deps.onRunFlags?.(this.options.flags, this.options.notes);
    this.reveal = deps.revealOutput?.() ?? 'onFailure';
    if (this.reveal === 'onRun') deps.output.show(true);
    for (const [projectId, intent] of intents) this.record.projects[projectId] = { include: [...intent.include], exclude: [...intent.exclude] };
  }

  private get aborted(): boolean {
    return this.abort.signal.aborted;
  }

  private append(text: string, item?: vscode.TestItem): void {
    this.run.appendOutput(crlf(text), undefined, item);
  }

  private itemsOf(ids: readonly VariantId[]): vscode.TestItem[] {
    return ids.map((id) => this.items.get(id)).filter((i): i is vscode.TestItem => !!i);
  }

  // ---- states ----

  private settle(item: vscode.TestItem, s: MappedResult['state']): void {
    this.settled.add(item.id);
    this.record.results[item.id] = s;
    this.deps.onResult?.(item.id, s);
  }

  private passed(item: vscode.TestItem, duration?: number): void {
    this.settle(item, 'passed');
    this.run.passed(item, duration);
  }

  private failed(item: vscode.TestItem, message: vscode.TestMessage, duration?: number): void {
    this.settle(item, 'failed');
    this.run.failed(item, message, duration);
  }

  private errored(item: vscode.TestItem, message: vscode.TestMessage, duration?: number): void {
    this.settle(item, 'errored');
    this.run.errored(item, message, duration);
  }

  private skipped(item: vscode.TestItem): void {
    this.settle(item, 'skipped');
    this.run.skipped(item);
  }

  private publish(item: vscode.TestItem, r: MappedResult, rootPath: string): void {
    if (r.note) this.append(`${item.label}: ${r.note}\n`, item);
    for (const path of r.artifacts) this.append(`artifact: ${path}\n`, item);
    switch (r.state) {
      case 'passed':
        return this.passed(item, r.durationMs);
      case 'skipped':
        return this.skipped(item);
      case 'failed':
        return this.failed(item, resultMessage(r, rootPath), r.durationMs);
      default:
        return this.errored(item, resultMessage(r, rootPath), r.durationMs);
    }
  }

  // ---- lifecycle ----

  async execute(): Promise<void> {
    try {
      for (const [projectId, intent] of this.intents) {
        if (this.aborted) break;
        try {
          await this.runProject(projectId, intent.include, intent.exclude);
        } catch (e) {
          // Unexpected failure (resolution, queue, reporting): explain it on every test still waiting
          // and go on with the next project, instead of leaving tests without a result.
          this.failUnsettled(intent.include, `The run failed unexpectedly: ${errorMessage(e)}`);
          this.deps.output.error(`run of ${this.deps.registry.get(projectId)?.info.label ?? projectId} failed: ${e instanceof Error && e.stack ? e.stack : errorMessage(e)}`);
        }
      }
    } finally {
      this.finish();
    }
  }

  private failUnsettled(ids: readonly VariantId[], message: string): void {
    for (const item of this.itemsOf(ids)) if (!this.settled.has(item.id)) this.errored(item, new vscode.TestMessage(message));
  }

  private finish(): void {
    const { deps, record } = this;
    // Cancelled during planning, preflight, queueing or between projects: nothing may stay "running".
    if (this.aborted) {
      let unsettled = 0;
      for (const intent of this.intents.values()) {
        for (const item of this.itemsOf(intent.include)) {
          if (this.settled.has(item.id)) continue;
          unsettled++;
          this.skipped(item);
        }
      }
      if (unsettled > 0) this.append(`Cancelled: ${unsettled} test(s) did not run.\n`);
    }
    this.run.end();
    for (const s of this.cancelSubs) s.dispose();
    record.cancelled = this.aborted;
    if (Object.keys(record.results).length > 0) deps.onRunComplete?.(record);
    const states = Object.values(record.results);
    if (this.reveal === 'onFailure' && states.some((s) => s === 'failed' || s === 'errored')) deps.output.show(true);
    // Show trace on failure: only for a run of a single test (FR-15).
    const included = [...this.intents.values()].flatMap((i) => i.include);
    if (included.length === 1 && record.results[included[0]!] === 'failed') {
      const item = this.items.get(included[0]!);
      if (item) deps.onSingleFailure?.(item);
    }
  }

  // ---- one project ----

  private async runProject(projectId: ProjectId, include: VariantId[], exclude: VariantId[]): Promise<void> {
    const { deps } = this;
    const project = deps.registry.get(projectId);
    if (!project) return;
    const failAll = (message: string): void => {
      for (const item of this.itemsOf(include)) this.errored(item, new vscode.TestMessage(message));
      deps.output.error(`${project.info.label}: ${message}`);
    };

    const resolution = await deps.registry.resolve(projectId);
    if (!resolution) return failAll('Project not found.');
    if (!resolution.ok) return failAll(describeDiagnostic(resolution.diagnostics[0]!));
    const { context, adapter } = resolution.project;

    const ports: SessionPorts = {
      append: (text, id) => this.append(text, id === undefined ? undefined : this.items.get(id)),
      log: { info: (m) => deps.output.info(m), warn: (m) => deps.output.warn(m), error: (m) => deps.output.error(m) },
      started: (id) => {
        const item = this.items.get(id);
        if (item) this.run.started(item);
      },
      enqueued: (ids) => {
        for (const item of this.itemsOf(ids)) this.run.enqueued(item);
      },
      result: (id, r) => {
        const item = this.items.get(id);
        if (item) this.publish(item, r, project.info.rootPath);
      },
      skip: (ids) => {
        for (const item of this.itemsOf(ids)) this.skipped(item);
      },
      fail: (ids, message) => {
        for (const item of this.itemsOf(ids)) this.errored(item, new vscode.TestMessage(message));
      },
      confirmWidening: (lines) => confirmWidening(lines),
      confirmLive: (count) => confirmLiveRun(count),
      ...(deps.confirmBudget ? { confirmBudget: (planned: readonly VariantId[]) => deps.confirmBudget!(projectId, planned, this.profile) } : {}),
      blocked: (reason) => void vscode.window.showWarningMessage(reason),
      schedule: (start) =>
        deps.queue.enqueue(
          {
            projectId,
            kind: this.profile.kind,
            onPosition: (position, blocker) => {
              if (position > 0) this.append(`Queued (position ${position})${blocker === 'debug' ? ', waiting for a debug session' : ''}…\n`);
            },
            start,
          },
          this.abort.signal,
        ),
      ...(this.profile.kind === 'debug'
        ? {
            runInvocation: async (request): Promise<Outcome> => {
              const result = await runUnderDebugger({
                folder: project.folder,
                name: `e2e: debug ${project.info.label}`,
                command: adapter.runCommand(context, request),
                marker: request.outputDir,
                testRun: this.run,
                signal: this.abort.signal,
              });
              if (!result.ok) return { exitCode: null, aborted: false, reportError: result.reason };
              return { exitCode: null, aborted: this.aborted, ...(await adapter.readReport(context, request.outputDir, this.aborted, null)) };
            },
          }
        : {}),
      shortLabel: (id) => this.items.get(id)?.label,
      usageLabel: (id) => {
        const item = this.items.get(id);
        return item ? `${item.parent?.label ? `${item.parent.label} › ` : ''}${item.label}` : id;
      },
      onPlan: (strategy) => deps.onPlan?.(projectId, strategy),
      ...(deps.onInvocation ? { onInvocation: (info: OwnedRun) => deps.onInvocation!(info) } : {}),
      ...(deps.onEvidence ? { onEvidence: (id: VariantId, record: EvidenceRecord) => deps.onEvidence!(id, record) } : {}),
    };

    const result = await runSession(
      {
        project: project.info,
        context,
        adapter,
        variants: deps.variantsOf(projectId),
        include,
        exclude,
        profile: this.profile,
        flags: this.options.flags,
        notes: this.options.notes,
        bridgePath: deps.bridgePath,
        signal: this.abort.signal,
        at: this.record.at,
        liveConfirmThreshold: setting('liveConfirmThreshold'),
        discoveryTimeoutMs: setting('discoveryTimeoutMs'),
        locks: deps.locks,
        lockPolicy: 'wait',
        source: 'vscode',
      },
      ports,
    );
    if (result.kind !== 'ran') return;
    if (result.usage) deps.onUsage?.(projectId, result.usage, result.usageTests);
    if (result.ledger) deps.onProjectRun?.(result.ledger);
  }
}
