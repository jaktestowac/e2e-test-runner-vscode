// Agent tools that run tests (ADR 0002 step 4): run_tests, rerun_failed, cancel_run. Each project runs
// through the same runSession as the extension, with confirmations given as arguments: widening needs
// allowExtra, a live run above the threshold needs confirmLive, and the budget is a hard stop the
// agent can lower (maxCostUsd) but never raise. The run lock refuses while another process runs.
import { RunLocks } from '../artifacts/runLock.ts';
import { estimateCost, overBudget } from '../history/insights.ts';
import { FAILING, summarize, type LedgerRun } from '../history/ledger.ts';
import type { Verdict } from '../model/results.ts';
import type { ProjectId, TestVariant, VariantId } from '../model/types.ts';
import type { RunProfileProvider } from '../testing/profiles.ts';
import type { MappedResult } from '../testing/resultMapper.ts';
import { runSession, type SessionPorts, type SessionResult } from '../testing/runSession.ts';
import { AgentService, profileFor, type AgentServiceOptions, type ResolvedAgentProject } from './service.ts';
import {
  AgentError,
  type CancelResult,
  type FailureRef,
  type GetRunInput,
  type GetRunResult,
  type ProjectPlan,
  type RerunFailedInput,
  type RunFlags,
  type RunListEntry,
  type RunProgress,
  type RunResult,
  type RunTestsInput,
  type RunTestsResult,
} from './types.ts';

const DEFAULT_TIMEOUT_SEC = 600;
const STATE_VERDICT: Record<MappedResult['state'], Verdict> = { passed: 'passed', failed: 'failed', errored: 'errored', skipped: 'skipped' };

/** A run this server started and has not finished yet. */
interface ActiveRun {
  key: string;
  projectId: ProjectId;
  profile: string;
  at: string;
  abort: AbortController;
  total: number;
  results: Map<VariantId, MappedResult['state']>;
  labels: Map<VariantId, string>;
}

export class AgentTools extends AgentService {
  private readonly locks: RunLocks;
  private readonly active = new Map<string, ActiveRun>();
  private pending = 0;

  constructor(opts: AgentServiceOptions, locks: RunLocks = new RunLocks('agent')) {
    super(opts);
    this.locks = locks;
  }

  /** The budget for this call: the lower of the setting and maxCostUsd (0 setting = no budget). */
  private budget(flags: RunFlags): number | undefined {
    if (flags.maxCostUsd !== undefined && !(typeof flags.maxCostUsd === 'number' && Number.isFinite(flags.maxCostUsd) && flags.maxCostUsd > 0)) {
      throw new AgentError('BAD_INPUT', 'maxCostUsd must be a positive number');
    }
    const limits = [this.opts.settings.costBudgetPerRun, flags.maxCostUsd].filter((b): b is number => b !== undefined && b > 0);
    return limits.length > 0 ? Math.min(...limits) : undefined;
  }

  private static unmet(plan: ProjectPlan, flags: RunFlags, budget: number | undefined): AgentError | undefined {
    if (plan.tier === 'empty') return new AgentError('NOTHING_TO_RUN', plan.reason ?? 'nothing to run', { plan });
    if (plan.tier === 'blocked') return new AgentError('SELECTION_BLOCKED', plan.reason ?? 'the selection cannot be run exactly', { plan });
    if (plan.requires.includes('allowExtra') && !flags.allowExtra) return new AgentError('WIDENING_REQUIRED', `the selection can only run with ${plan.extra.length} extra variant(s); call again with allowExtra: true to run them`, { plan });
    if (plan.requires.includes('confirmLive') && !flags.confirmLive) return new AgentError('LIVE_CONFIRM_REQUIRED', `a live run of ${plan.plannedCount} variant(s) may call models that are billed; ask the user, then call again with confirmLive: true`, { plan });
    if (budget !== undefined && plan.estimate && plan.estimate.costUsd > budget) return new AgentError('OVER_BUDGET', `estimated cost $${plan.estimate.costUsd.toFixed(2)} is above the budget $${budget.toFixed(2)}`, { plan });
    return undefined;
  }

  /**
   * @param signal the caller's cancellation (e.g. the MCP client cancelled the call). It stops runs
   * only while the call waits; a run returned as 'running' is stopped with cancel_run.
   */
  async runTests(input: RunTestsInput, onProgress?: (p: RunProgress) => void, signal?: AbortSignal): Promise<RunTestsResult> {
    const profile = profileFor(input.profile);
    const budget = this.budget(input);
    const selected = await this.selectionByProject(input.selection);
    const deadline = Date.now() + Math.max(1, input.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000;

    // Several projects: check every plan first, so a refusal never leaves a partial run behind.
    if (selected.size > 1) {
      const plans = await this.planRun({ selection: input.selection, profile: input.profile ?? 'run' });
      for (const p of plans.projects) {
        const refusal = AgentTools.unmet(p, input, budget);
        if (refusal) throw refusal;
      }
    }

    const out: RunTestsResult = { runs: [], commands: [], notes: [] };
    for (const [projectId, { project, variants, include }] of selected) {
      if (Date.now() >= deadline) {
        out.notes.push(`not started (timeout reached): ${project.info.label}; call run_tests again for its tests`);
        continue;
      }
      if (signal?.aborted) {
        out.notes.push(`not started (cancelled): ${project.info.label}`);
        continue;
      }
      const { result, commands } = await this.runProject(project, variants, include, profile.id, input, budget, deadline, onProgress, signal);
      out.runs.push(result);
      out.commands.push(...commands);
      if (result.status === 'running') {
        const rest = [...selected.keys()].filter((id) => id !== projectId && !out.runs.some((r) => r.projectId === id));
        if (rest.length > 0) out.notes.push(`${rest.length} other project(s) not started while this run continues`);
        break;
      }
    }
    return out;
  }

  private async runProject(
    project: ResolvedAgentProject,
    variants: TestVariant[],
    include: VariantId[],
    profileId: string,
    flags: RunFlags,
    budget: number | undefined,
    deadline: number,
    onProgress?: (p: RunProgress) => void,
    signal?: AbortSignal,
  ): Promise<{ result: RunResult; commands: string[] }> {
    const profile = profileFor(flags.profile);
    const runs = this.runs(project.info);
    const run: ActiveRun = {
      key: `pending-${++this.pending}`,
      projectId: project.info.id,
      profile: profileId,
      at: new Date().toISOString(),
      abort: new AbortController(),
      total: 0,
      results: new Map(),
      labels: new Map(variants.map((v) => [v.id, AgentService.ref(v).label])),
    };
    this.active.set(run.key, run);
    const text: string[] = [];
    const started = new Set<VariantId>();
    const progress =(message: string): void => onProgress?.({ message, done: run.results.size, total: run.total });
    const ports: SessionPorts = {
      append: (t) => {
        text.push(t);
        if (text.length > 400) text.shift();
      },
      log: { info: this.log, warn: this.log, error: this.log },
      // Both the result folder and the list line report a start (D8); tell the agent once.
      started: (id) => {
        if (started.has(id)) return;
        started.add(id);
        progress(`started ${run.labels.get(id) ?? id}`);
      },
      enqueued: (ids) => {
        run.total = ids.length;
      },
      result: (id, r) => {
        run.results.set(id, r.state);
        progress(`${r.state} ${run.labels.get(id) ?? id}`);
      },
      skip: () => {},
      fail: () => {},
      confirmWidening: async () => flags.allowExtra === true,
      confirmLive: async () => flags.confirmLive === true,
      ...(budget !== undefined ? { confirmBudget: async (planned: readonly VariantId[]) => !overBudget(estimateCost(runs, planned), budget) } : {}),
      onInvocation: (info) => {
        // The first invocation's folder id is the run id (ledger); later ones are aliases.
        if (run.key.startsWith('pending-')) {
          this.active.delete(run.key);
          run.key = info.runId;
        }
        this.active.set(info.runId, run);
      },
    };

    const session = runSession(
      {
        project: project.info,
        context: project.context,
        adapter: project.adapter,
        variants,
        include,
        exclude: [],
        profile,
        flags: profile.flags,
        notes: [],
        bridgePath: this.opts.bridgePath,
        signal: run.abort.signal,
        at: run.at,
        liveConfirmThreshold: this.opts.settings.liveConfirmThreshold,
        discoveryTimeoutMs: this.opts.settings.discoveryTimeoutMs,
        locks: this.locks,
        lockPolicy: 'fail',
        source: 'agent',
      },
      ports,
    ).finally(() => {
      for (const [k, v] of this.active) if (v === run) this.active.delete(k);
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()));
    });
    const onCancel = (): void => run.abort.abort();
    signal?.addEventListener('abort', onCancel, { once: true });
    const outcome = await Promise.race([session, timedOut]);
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCancel);
    if (outcome === 'timeout') {
      // The run goes on; a later failure is logged, never thrown at nobody.
      session.catch((e: unknown) => this.log(`run ${run.key} failed: ${String(e)}`));
      return { result: this.snapshot(run, ['the call timed out; the run continues: poll get_run with this runId, or cancel_run']), commands: [] };
    }
    return this.finish(project, variants, include, outcome, profile, text);
  }

  private async finish(project: ResolvedAgentProject, variants: TestVariant[], include: VariantId[], r: SessionResult, profile: RunProfileProvider, text: string[]): Promise<{ result: RunResult; commands: string[] }> {
    const describe = (plan: Parameters<AgentService['describePlan']>[3] | undefined) => (plan ? this.describePlan(project, variants, include, plan, profile) : undefined);
    switch (r.kind) {
      case 'error':
        throw new AgentError('E2E_CLI_ERROR', r.message);
      case 'empty':
        throw new AgentError('NOTHING_TO_RUN', r.reason);
      case 'blocked':
        throw new AgentError('SELECTION_BLOCKED', r.reason);
      case 'refused': {
        const plan = describe(r.plan);
        const data = { ...(plan ? { plan } : {}), ...(r.holder ? { holder: r.holder } : {}) };
        if (r.step === 'widening') throw new AgentError('WIDENING_REQUIRED', `the selection can only run with ${plan?.extra.length ?? 'some'} extra variant(s); call again with allowExtra: true to run them`, data);
        if (r.step === 'live') throw new AgentError('LIVE_CONFIRM_REQUIRED', `a live run of ${plan?.plannedCount ?? 'these'} variant(s) may call models that are billed; ask the user, then call again with confirmLive: true`, data);
        if (r.step === 'budget') throw new AgentError('OVER_BUDGET', 'the estimated model cost is above the budget (e2eRunner.costBudgetPerRun or maxCostUsd)', data);
        const who = r.holder ? `${r.holder.owner === 'vscode' ? 'VS Code' : 'another agent server'} (pid ${r.holder.pid})` : 'another process';
        throw new AgentError('RUN_LOCKED', `${project.info.label} is already running tests, started by ${who}; try again when it finishes`, data);
      }
      case 'ran': {
        const notes: string[] = [];
        const all = text.join('');
        if (all.includes('APP_ALREADY_RUNNING')) notes.push('APP_ALREADY_RUNNING: something already serves the app URL; an `e2e mcp` session may hold it (close_session first)');
        if (all.includes('Live mode:')) notes.push('live mode: tests that use agents may call a model, and calls may be billed');
        const commands = describe(r.plan)?.commands ?? [];
        if (!r.ledger) {
          const empty: LedgerRun = { id: '', projectId: project.info.id, projectLabel: project.info.label, at: new Date().toISOString(), profileId: profile.id, profileLabel: profile.label, cancelled: true, folders: [], results: {} };
          return { result: { ...(await this.runResult(project.info, empty, [...notes, 'cancelled before e2e started'])), status: 'cancelled' }, commands };
        }
        return { result: await this.runResult(project.info, r.ledger, notes), commands };
      }
    }
  }

  /** A run still in progress, from the results mapped so far. */
  private snapshot(run: ActiveRun, notes: string[]): RunResult {
    const results: LedgerRun['results'] = {};
    for (const [id, state] of run.results) results[id] = { label: run.labels.get(id) ?? id, verdict: STATE_VERDICT[state], attempts: 1, folder: run.key };
    const failures: FailureRef[] = Object.entries(results)
      .filter(([, r]) => FAILING.has(r.verdict) || r.verdict === 'errored')
      .map(([id, r]) => ({ variantId: id, label: r.label, verdict: r.verdict }));
    const summary = summarize({ id: run.key, projectId: run.projectId, projectLabel: '', at: run.at, profileId: run.profile, profileLabel: '', cancelled: false, folders: [], results });
    return { runId: run.key, projectId: run.projectId, status: 'running', profile: run.profile, at: run.at, source: 'agent', summary, failures, notes: [`${run.results.size} of ${run.total || '?'} result(s) so far`, ...notes] };
  }

  protected override activeRuns(): RunListEntry[] {
    return [...this.active.values()]
      .map((run) => this.snapshot(run, []))
      .sort((a, b) => b.at.localeCompare(a.at))
      .map(({ runId, projectId, at, status, source, profile, summary }) => ({ runId, projectId, at, status, source, profile, summary }));
  }

  override async getRun(input: GetRunInput = {}): Promise<GetRunResult> {
    const run = input.runId !== undefined ? this.active.get(input.runId) : undefined;
    if (run) return { ...this.snapshot(run, []), results: { items: [], total: 0 } };
    return super.getRun(input);
  }

  async rerunFailed(input: RerunFailedInput, onProgress?: (p: RunProgress) => void, signal?: AbortSignal): Promise<RunTestsResult> {
    const { info, run } = await this.findRun(input.runId, input.projectId);
    const failing = Object.entries(run.results)
      .filter(([, r]) => FAILING.has(r.verdict) || r.verdict === 'errored')
      .map(([id]) => id);
    if (failing.length === 0) return { runs: [], commands: [], notes: [`nothing to rerun: run ${run.id} has no failed tests`] };
    const listed = new Set((await this.variants(await this.resolved(info.id))).map((v) => v.id));
    const still = failing.filter((id) => listed.has(id));
    const gone = failing.length - still.length;
    if (still.length === 0) return { runs: [], commands: [], notes: [`nothing to rerun: the ${failing.length} failed test(s) of run ${run.id} no longer exist`] };
    const { runId: _r, projectId: _p, ...flags } = input;
    const result = await this.runTests({ ...flags, selection: { variantIds: still } }, onProgress, signal);
    if (gone > 0) result.notes.push(`${gone} failed test(s) of run ${run.id} no longer exist and were not rerun`);
    return result;
  }

  /** Stops every run this server started (server shutdown); resolves when they have settled. */
  async cancelAll(timeoutMs = 20_000): Promise<void> {
    const runs = new Set(this.active.values());
    for (const run of runs) run.abort.abort();
    const end = Date.now() + timeoutMs;
    while (this.active.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  }

  cancelRun(input: { runId: string }): CancelResult {
    const run = this.active.get(input.runId);
    if (!run) return { runId: input.runId, cancelled: false, reason: 'not-running' };
    run.abort.abort();
    return { runId: input.runId, cancelled: true };
  }
}
