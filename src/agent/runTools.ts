// Agent tools that run tests (ADR 0002 step 4): run_tests, rerun_failed, cancel_run. Each project runs
// through the same runSession as the extension, with confirmations given as arguments: widening needs
// allowExtra, a live run above the threshold needs confirmLive, and the budget is a hard stop the
// agent can lower (maxCostUsd) but never raise. The run lock refuses while another process runs.
import { readFileSync } from 'node:fs';
import { tailLines } from '../artifacts/outputLog.ts';
import { RunLocks } from '../artifacts/runLock.ts';
import { settingSources } from './settingsFile.ts';
import { estimateCost, overBudget } from '../history/insights.ts';
import { FAILING, type LedgerRun } from '../history/ledger.ts';
import type { TestVariant, VariantId } from '../model/types.ts';
import type { RunProfileProvider } from '../testing/profiles.ts';
import { ProgressWriter } from '../testing/agentProgress.ts';
import type { MappedResult } from '../testing/resultMapper.ts';
import { runSession, type SessionPorts, type SessionResult } from '../testing/runSession.ts';
import { ActiveRuns, liveListEntry, liveSnapshot, type ActiveRun } from './liveRuns.ts';
import { AgentService, profileFor, type AgentServiceOptions, type Explanation, type ResolvedAgentProject } from './service.ts';
import {
  AgentError,
  type CancelResult,
  type ProjectPlan,
  type RerunFailedInput,
  type RunFlags,
  type RunProgress,
  type RunResult,
  type RunTestsInput,
  type RunTestsResult,
  type ServerStatus,
  type WaitForRunInput,
} from './types.ts';

/** Below the official MCP SDK client's 60 s request timeout (ADR 0002 open question 1). */
export const DEFAULT_TIMEOUT_SEC = 45;
export const DEFAULT_WAIT_SEC = 45;
export const MAX_WAIT_SEC = 55;
/** Lines of e2e output returned when no test ran (VSF-024). */
export const OUTPUT_TAIL_LINES = 40;

export class AgentTools extends AgentService {
  private readonly locks: RunLocks;
  /** The runs this server started and that are still going; the read tools see them through `live`. */
  private readonly running: ActiveRuns;

  /** Where each setting in force came from, read once with the settings themselves. */
  private readonly startupSources: ReturnType<typeof settingSources>;

  /** @param running the registry of running runs (tests pass their own to look inside a run). */
  constructor(opts: AgentServiceOptions, locks: RunLocks = new RunLocks('agent'), running: ActiveRuns = new ActiveRuns()) {
    super({ ...opts, live: running });
    this.locks = locks;
    this.running = running;
    this.startupSources = settingSources(opts.root, opts.overrides);
  }

  /** The budget for this call: the lower of the setting and maxCostUsd (0 setting = no budget). */
  private budget(flags: RunFlags): number | undefined {
    if (flags.maxCostUsd !== undefined && !(typeof flags.maxCostUsd === 'number' && Number.isFinite(flags.maxCostUsd) && flags.maxCostUsd > 0)) {
      throw new AgentError('BAD_INPUT', 'maxCostUsd must be a positive number');
    }
    const limits = [this.opts.settings.costBudgetPerRun, flags.maxCostUsd].filter((b): b is number => b !== undefined && b > 0);
    return limits.length > 0 ? Math.min(...limits) : undefined;
  }

  /** Makes progress file names unique within this process. */
  private static progressSeq = 0;

  private static unmet(plan: ProjectPlan, flags: RunFlags, budget: number | undefined): AgentError | undefined {
    if (plan.tier === 'empty') return new AgentError('NOTHING_TO_RUN', plan.reason ?? 'nothing to run', { plan });
    if (plan.tier === 'blocked') return new AgentError('SELECTION_BLOCKED', plan.reason ?? 'the selection cannot be run exactly', { plan });
    if (plan.requires.includes('allowExtra') && !flags.allowExtra) return new AgentError('WIDENING_REQUIRED', `the selection can only run with ${plan.extra.length} extra variant(s); try one of plan.alternatives (exact), or call again with allowExtra: true to run the extras`, { plan });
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
    const deadline = Date.now() + Math.max(this.opts.minRunWaitMs ?? 1000, (input.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000);

    // The run lock is re-entrant within one process (the extension's lanes need that), so it does not
    // stop this server from starting a second run of a project it is already running: refuse here.
    for (const projectId of selected.keys()) {
      const busy = this.running.newest(projectId);
      if (busy) throw new AgentError('RUN_LOCKED', `this server is already running tests of ${selected.get(projectId)!.project.info.label} (run ${busy.key}); wait_for_run or cancel_run first`, { runId: busy.key });
    }

    // Several projects: check every plan first, so a refusal never leaves a partial run behind.
    if (selected.size > 1) {
      const plans = await this.planRun({ selection: input.selection, profile: input.profile ?? 'run' }, { explain: !input.allowExtra });
      for (const p of plans.projects) {
        const refusal = AgentTools.unmet(p, input, budget);
        if (refusal) throw refusal;
      }
    }

    const out: RunTestsResult = { runs: [], commands: [], notes: [] };
    // Progress over several projects: earlier projects' variants count as done, so the value and the
    // total only grow.
    let base = 0;
    let lastTotal = 0;
    const progress = onProgress
      ? (p: RunProgress): void => {
          lastTotal = p.total;
          onProgress(p.total > 0 ? { ...p, done: base + p.done, started: base + p.started, total: base + p.total } : p);
        }
      : undefined;
    for (const [projectId, { project, variants, include }] of selected) {
      if (Date.now() >= deadline) {
        out.notes.push(`not started (timeout reached): ${project.info.label}; call run_tests again for its tests`);
        continue;
      }
      if (signal?.aborted) {
        out.notes.push(`not started (cancelled): ${project.info.label}`);
        continue;
      }
      const { result, commands } = await this.runProject(project, variants, include, profile.id, input, budget, deadline, progress, signal);
      base += lastTotal;
      lastTotal = 0;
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
    const run: ActiveRun = this.running.start(project.info.id, profileId, new Map(variants.map((v) => [v.id, AgentService.ref(v)])));
    const text: string[] = [];
    const label = (id: VariantId): string => run.refs.get(id)?.label ?? id;
    const progress = (message: string): void => onProgress?.({ message, done: run.results.size, started: run.started.size, total: run.total });
    // Live progress for the VS Code Test Explorer (VSF-050): one JSON line per event, never failing the run.
    const live = new ProgressWriter(project.info.rootPath, `${Date.now()}-${process.pid}-${++AgentTools.progressSeq}`);
    const liveResult = (id: VariantId, r: MappedResult): void => {
      const { artifacts: _paths, ...rest } = r;
      live.write({ t: 'result', id, r: rest });
    };
    const ports: SessionPorts = {
      append: (t) => {
        text.push(t);
        if (text.length > 400) text.shift();
      },
      log: { info: this.log, warn: this.log, error: this.log },
      // Both the result folder and the list line report a start (D8); tell the agent once.
      started: (id) => {
        if (run.started.has(id)) return;
        run.started.add(id);
        live.write({ t: 'started', id });
        progress(`started ${label(id)}`);
      },
      enqueued: (ids) => {
        run.total = ids.length;
        live.write({ t: 'plan', ids: [...ids], label: profile.label, pid: process.pid });
      },
      result: (id, r) => {
        run.started.add(id);
        run.results.set(id, r);
        liveResult(id, r);
        progress(`${r.state} ${label(id)}`);
      },
      skip: (ids) => {
        for (const id of ids) liveResult(id, { state: 'skipped', artifacts: [] });
      },
      fail: (ids, message) => {
        for (const id of ids) liveResult(id, { state: 'errored', message, artifacts: [] });
      },
      confirmWidening: async () => flags.allowExtra === true,
      confirmLive: async () => flags.confirmLive === true,
      ...(budget !== undefined ? { confirmBudget: async (planned: readonly VariantId[]) => !overBudget(estimateCost(runs, planned), budget) } : {}),
      // The first invocation's folder id is the run id (ledger); later ones, and the pending key a
      // timed-out run_tests may already have returned, stay aliases.
      onInvocation: (info) => this.running.alias(run, info.runId),
    };

    // Why each planner strategy declined, from the session's own plan (no second planning on refusal).
    const why: Explanation['why'] = [];
    const session = runSession(
      {
        planNote: (strategy, reason) => void why.push({ strategy, reason }),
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
    );
    // The run stays active (wait_for_run, get_run) until its final result is ready.
    // The session settled (results, refusal, cancel or error): the Test Explorer mirror ends its run.
    const ended = (): void => live.write({ t: 'end', cancelled: run.abort.signal.aborted });
    session.then(ended, ended);
    const final = session.then((r) => {
      run.sessionDone = true;
      return this.finish(project, variants, include, r, profile, text, why, run.abort.signal);
    });
    run.final = final;
    void final.then(
      () => this.running.retire(run),
      () => this.running.retire(run),
    );

    const onCancel = (): void => run.abort.abort();
    signal?.addEventListener('abort', onCancel, { once: true });
    const outcome = await AgentTools.within(final, deadline - Date.now());
    signal?.removeEventListener('abort', onCancel);
    if (outcome === 'timeout') {
      // The run goes on; a later failure is logged, never thrown at nobody.
      final.catch((e: unknown) => this.log(`run ${run.key} failed: ${String(e)}`));
      return { result: liveSnapshot(run, ['the call timed out; the run continues: call wait_for_run with this runId, or cancel_run']), commands: [] };
    }
    return outcome;
  }

  /** The promise's value, or 'timeout' after ms (the promise keeps going; a rejection is passed on). */
  private static async within<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | 'timeout'> {
    if (signal?.aborted) return 'timeout';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, ms));
      onAbort = () => resolve('timeout');
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([p, timedOut]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  private async finish(project: ResolvedAgentProject, variants: TestVariant[], include: VariantId[], r: SessionResult, profile: RunProfileProvider, text: string[], why: Explanation['why'], signal: AbortSignal): Promise<{ result: RunResult; commands: string[] }> {
    const describe = (plan: Parameters<AgentService['describePlan']>[3] | undefined) => (plan ? this.describePlan(project, variants, include, plan, profile) : undefined);
    // VSF-042: the session's own plan with its reasons, plus exact alternatives (bounded, cancel_run stops them).
    const explained = async (plan: Parameters<AgentService['describePlan']>[3]) => this.describePlan(project, variants, include, plan, profile, { why, alternatives: await this.alternativesFor(project, variants, include, signal) });
    switch (r.kind) {
      case 'error':
        // Planning failed (e2e list): its stderr is already in the message; no run folder exists.
        throw new AgentError('E2E_CLI_ERROR', r.message);
      case 'empty':
        throw new AgentError('NOTHING_TO_RUN', r.reason);
      case 'blocked':
        throw new AgentError('SELECTION_BLOCKED', r.reason, { plan: await explained({ kind: 'blocked', reason: r.reason }) });
      case 'refused': {
        const plan = r.step === 'widening' && r.plan ? await explained(r.plan) : describe(r.plan);
        const data = { ...(plan ? { plan } : {}), ...(r.holder ? { holder: r.holder } : {}) };
        if (r.step === 'widening') throw new AgentError('WIDENING_REQUIRED', `the selection can only run with ${plan?.extra.length ?? 'some'} extra variant(s); try one of plan.alternatives (exact), or call again with allowExtra: true to run the extras`, data);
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
        const result = await this.runResult(project.info, r.ledger, notes);
        // Every result errored: e2e failed before any test ran (config, browser, port); its output says why.
        const s = result.summary;
        const last = result.output?.logs.at(-1);
        if (s.total > 0 && s.errored === s.total && last) {
          let tail: string[] = [];
          try {
            tail = tailLines(readFileSync(last, 'utf8'), OUTPUT_TAIL_LINES);
          } catch {
            // output.log vanished after it was listed: the result still names it; the tail stays empty.
          }
          result.output = { logs: result.output!.logs, tail };
          notes.push('no test ran: see output.tail (the end of e2e output) and output.logs');
        }
        return { result, commands };
      }
    }
  }

  /**
   * Waits for a run this server started: its final result as soon as it ends, or after waitSec the
   * results so far with status 'running'. Never starts or stops a run; a stored run answers at once.
   * @param signal the caller's cancellation; it ends the wait only.
   */
  async waitForRun(input: WaitForRunInput, signal?: AbortSignal): Promise<RunResult> {
    const waitSec = input.waitSec ?? DEFAULT_WAIT_SEC;
    if (!(Number.isFinite(waitSec) && waitSec > 0 && waitSec <= MAX_WAIT_SEC)) throw new AgentError('BAD_INPUT', `waitSec must be above 0 and at most ${MAX_WAIT_SEC}`);
    const run = this.running.get(input.runId);
    if (run?.final) {
      const outcome = await AgentTools.within(run.final, waitSec * 1000, signal);
      if (outcome !== 'timeout') return outcome.result;
      if (this.running.get(input.runId) === run) return liveSnapshot(run, ['still running: call wait_for_run again, or cancel_run']);
    }
    // A run that ended here: the same result or error as its own run_tests call would have given.
    const recent = this.running.recent(input.runId);
    if (recent) return (await recent).result;
    const { info, run: stored } = await this.findRun(input.runId, undefined);
    return this.runResult(info, stored);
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
    for (const run of this.running.list()) run.abort.abort();
    const end = Date.now() + timeoutMs;
    while (this.running.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  }

  /**
   * The server's state (VSF-028): root, Node, effective limits with their source, each project's run
   * lock (read only, never taken or removed, judged like a run would judge it) and the runs this
   * server is running. Scans config locations only and starts nothing: no e2e, no project code, and
   * no Node lookup (Node is reported once an earlier tool looked it up). Settings sources are the
   * ones read at startup, like the values in force.
   */
  async serverStatus(): Promise<ServerStatus> {
    const { root, settings, overrides = {} } = this.opts;
    const { file, sources } = this.startupSources;
    const node = await this.knownNode();
    const projects = [...(await this.scan()).values()].map((info) => {
      const h = this.locks.inspect(info.rootPath);
      const lock: ServerStatus['projects'][number]['lock'] = h ? { state: 'held', owner: h.owner, pid: h.pid, runId: h.runId, at: h.at, stale: h.stale } : { state: 'free' };
      return { projectId: info.id, label: info.label, lock };
    });
    return {
      root,
      ...(node ? { node: { executable: node.executable, version: node.version, source: node.source } } : { notes: ['Node is not looked up yet (list_projects or list_tests does that)'] }),
      ...(file ? { settingsFile: file } : {}),
      overrides: { ...overrides },
      limits: {
        costBudgetPerRun: { value: settings.costBudgetPerRun, source: sources.costBudgetPerRun },
        liveConfirmThreshold: { value: settings.liveConfirmThreshold, source: sources.liveConfirmThreshold },
        discoveryTimeoutMs: { value: settings.discoveryTimeoutMs, source: sources.discoveryTimeoutMs },
        defaultRunWaitSec: { value: DEFAULT_TIMEOUT_SEC, source: 'default' },
      },
      projects,
      activeRuns: this.running.list().map(liveListEntry),
    };
  }

  /** The project's run lock as a run would judge it (read only; never taken or removed). */
  inspectLock(projectRoot: string): ReturnType<RunLocks['inspect']> {
    return this.locks.inspect(projectRoot);
  }

  cancelRun(input: { runId: string }): CancelResult {
    const run = this.running.get(input.runId);
    if (!run || run.sessionDone) return { runId: input.runId, cancelled: false, reason: 'not-running' };
    run.abort.abort();
    return { runId: input.runId, cancelled: true };
  }
}
