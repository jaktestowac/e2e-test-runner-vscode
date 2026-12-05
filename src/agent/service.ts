// Agent service (ADR 0002, decision 1): the agent tools as plain async functions over the same core
// the extension uses (scan, runtime resolver, planner, run session, run files, insights). CLI and
// MCP transports wrap it. No vscode imports; never installs anything; paths stay inside the root.
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, relative, sep } from 'node:path';
import { locateEvidence, ownedPath } from '../artifacts/evidence.ts';
import { runDir, runOutputDir } from '../artifacts/runPaths.ts';
import { equivalentCommand } from '../commands/cliText.ts';
import { compareRuns, costSeries, durationRegressions, estimateCost, flakyTests, slowestTests, type ComparedTest } from '../history/insights.ts';
import { FAILING, summarize, type LedgerResult, type LedgerRun } from '../history/ledger.ts';
import { readRunFiles } from '../history/runFiles.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { variantBelongsTo, variantId as makeVariantId } from '../model/ids.ts';
import type { NormalizedResult, Verdict } from '../model/results.ts';
import { selectionArgs } from '../model/selection.ts';
import type { ProjectContext, ProjectId, ProjectInfo, TestVariant, VariantId } from '../model/types.ts';
import { describeDiagnostic } from '../projects/diagnostics.ts';
import { CurrentProcessNodeResolver, PathNodeResolver, SettingNodeResolver, resolveNode, type NodeResolver, type ResolvedNode } from '../projects/nodeResolvers.ts';
import { resolveProject, type ProjectResolution } from '../projects/runtimeResolver.ts';
import { findConfigFiles, scanFolders } from '../projects/scan.ts';
import type { E2eAdapter } from '../runner/e2eAdapter.ts';
import { E2eCliError } from '../runner/errors.ts';
import { computeStats, totals, type ProjectStats } from '../stats/testStats.ts';
import { PROFILES, type RunProfileProvider } from '../testing/profiles.ts';
import { planSession, plannedVariants } from '../testing/runSession.ts';
import type { Plan } from '../testing/selectionPlanner.ts';
import type { AgentSettings } from './settingsFile.ts';
import { parseTrace } from './traceOutline.ts';
import {
  type DiagnoseInput,
  type Diagnosis,
  type GetTraceInput,
  type ListRunsInput,
  type ProjectStatsOut,
  type Regressions,
  type RegressionsInput,
  type RunListEntry,
  type Stats,
  type StatsBreakdown,
  type StatsInput,
  type TraceResult,
  AGENT_PROFILES,
  AgentError,
  type AgentProfileId,
  type AgentSelection,
  type CompareInput,
  type Comparison,
  type FailureDetail,
  type FailureRef,
  type GetFailureInput,
  type GetRunInput,
  type GetRunResult,
  type Insights,
  type InsightsInput,
  type ListTestsInput,
  type Page,
  type PlanRunInput,
  type PlanRunResult,
  type ProjectEntry,
  type ProjectPlan,
  type RunResult,
  type TestEntry,
  type Usage,
  type VariantRef,
} from './types.ts';

export interface AgentServiceOptions {
  /** Folder the server serves; projects are found below it. */
  root: string;
  adapters: readonly E2eAdapter[];
  settings: AgentSettings;
  /** Absolute path of dist/interrupt-bridge.mjs (runs). */
  bridgePath: string;
  log?: (msg: string) => void;
  platform?: NodeJS.Platform;
  /** Node lookup chain; default: nodePath setting/flag, then PATH, then the Node running the server (no login-shell probe). */
  nodeResolvers?: readonly NodeResolver[];
}

export interface ResolvedAgentProject {
  info: ProjectInfo;
  context: ProjectContext;
  adapter: E2eAdapter;
}

const MAX_LIMIT = 500;
const FAILURES_INLINE = 20;

export function page<T>(items: readonly T[], limit = 100, cursor?: string): Page<T> {
  const size = Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
  const start = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(start) || start < 0) throw new AgentError('BAD_INPUT', `invalid cursor: ${cursor}`);
  const slice = items.slice(start, start + size);
  return { items: slice, total: items.length, ...(start + size < items.length ? { nextCursor: String(start + size) } : {}) };
}

const toUsage = (u: LedgerRun['usage']): Usage | undefined => (u ? { modelCalls: u.modelCalls, tokens: u.tokens, upperBound: u.upperBound, ...(u.costUsd !== undefined ? { costUsd: u.costUsd } : {}) } : undefined);

export function profileFor(id: AgentProfileId | undefined): RunProfileProvider {
  const wanted = id ?? 'run';
  if (!AGENT_PROFILES.includes(wanted)) throw new AgentError('BAD_INPUT', `unknown profile "${wanted}"; use one of ${AGENT_PROFILES.join(', ')}`);
  return PROFILES.find((p) => p.id === wanted)!;
}

export class AgentService {
  protected readonly opts: AgentServiceOptions;
  protected readonly log: (msg: string) => void;
  private projects: Map<ProjectId, ProjectInfo> | undefined;
  private node: Promise<ResolvedNode | undefined> | undefined;
  private readonly resolutions = new Map<ProjectId, Promise<ProjectResolution>>();

  constructor(opts: AgentServiceOptions) {
    this.opts = opts;
    this.log = opts.log ?? (() => {});
  }

  // ---- projects ----

  /** Re-reads config locations (runs no project code). */
  async scan(): Promise<Map<ProjectId, ProjectInfo>> {
    const { root, settings } = this.opts;
    const result = await scanFolders([{ path: root, name: basename(root), configPaths: settings.configPaths }], (f) => findConfigFiles(f.path), false);
    for (const d of result.diagnostics) this.log(`${d.configDir}: ${d.diagnostic.message}`);
    this.projects = new Map(result.projects.map((p) => [p.info.id, p.info]));
    return this.projects;
  }

  private async project(id: ProjectId): Promise<ProjectInfo> {
    const info = (this.projects ?? (await this.scan())).get(id) ?? (await this.scan()).get(id);
    if (!info) throw new AgentError('UNKNOWN_PROJECT', `no e2e project with id ${id}; call list_projects`);
    return info;
  }

  private async onlyOrGiven(id: ProjectId | undefined): Promise<ProjectInfo[]> {
    if (id !== undefined) return [await this.project(id)];
    const all = [...(this.projects ?? (await this.scan())).values()];
    if (all.length === 0) throw new AgentError('NO_PROJECT', `no e2e config found under ${this.opts.root}`);
    return all;
  }

  /** The Node used for every project, looked up once (until diagnose_project resets it). */
  private nodeLookup(): Promise<ResolvedNode | undefined> {
    this.node ??= resolveNode(this.opts.nodeResolvers ?? [new SettingNodeResolver(this.opts.settings.nodePath), new PathNodeResolver(), new CurrentProcessNodeResolver()], this.log);
    return this.node;
  }

  private resolution(info: ProjectInfo): Promise<ProjectResolution> {
    let r = this.resolutions.get(info.id);
    if (!r) {
      r = resolveProject(info.configPath, this.opts.root, { fs: { readFile: (p) => readFile(p, 'utf8').catch(() => undefined) }, node: () => this.nodeLookup(), adapters: this.opts.adapters }, info.id);
      this.resolutions.set(info.id, r);
    }
    return r;
  }

  protected async resolved(id: ProjectId): Promise<ResolvedAgentProject> {
    const info = await this.project(id);
    const r = await this.resolution(info);
    if (!r.ok) throw new AgentError('PROJECT_UNAVAILABLE', `${info.label}: ${describeDiagnostic(r.diagnostics[0]!)}`, { projectId: id });
    return { info, context: r.project.context, adapter: r.project.adapter };
  }

  /** Lists the project's variants (`e2e list`: imports test files, runs no test body). */
  protected async variants(p: ResolvedAgentProject): Promise<TestVariant[]> {
    try {
      return (await p.adapter.discover(p.context, new AbortController().signal, this.opts.settings.discoveryTimeoutMs)).variants;
    } catch (e) {
      throw e instanceof E2eCliError ? new AgentError('E2E_CLI_ERROR', `${e.code}: ${e.message}`, { e2eCode: e.code }) : new AgentError('E2E_CLI_ERROR', errorMessage(e));
    }
  }

  protected runs(info: ProjectInfo): LedgerRun[] {
    return readRunFiles(info.rootPath, info.id);
  }

  async listProjects(): Promise<{ projects: ProjectEntry[] }> {
    const infos = [...(await this.scan()).values()];
    this.resolutions.clear();
    const projects: ProjectEntry[] = [];
    for (const info of infos) {
      const r = await this.resolution(info);
      const base = { projectId: info.id, label: info.label, root: info.rootPath, config: info.configPath };
      if (!r.ok) projects.push({ ...base, status: 'blocked', problem: describeDiagnostic(r.diagnostics[0]!) });
      else {
        const untested = r.project.diagnostics.find((d) => d.code === 'E2E_VERSION_UNTESTED');
        projects.push({ ...base, e2eVersion: r.project.context.e2eVersion, status: untested ? 'untested-version' : 'ok', ...(untested ? { problem: untested.message } : {}) });
      }
    }
    return { projects };
  }

  // ---- tests ----

  private static agentBacked(runs: readonly LedgerRun[]): Map<VariantId, boolean> {
    const m = new Map<VariantId, boolean>();
    for (const run of runs) for (const [id, r] of Object.entries(run.results)) if ((r.modelCalls ?? 0) > 0) m.set(id, true);
    else if (!m.has(id) && r.verdict !== 'skipped' && r.verdict !== 'interrupted') m.set(id, false);
    return m;
  }

  private static latest(runs: readonly LedgerRun[]): Map<VariantId, Verdict> {
    const m = new Map<VariantId, Verdict>();
    for (const run of runs) for (const [id, r] of Object.entries(run.results)) m.set(id, r.verdict);
    return m;
  }

  static ref(v: TestVariant): VariantRef {
    return { variantId: v.id, label: `${v.titlePath.join(' › ')} [${v.agent === 'default' ? v.target : `${v.target} · ${v.agent}`}]`, file: v.file, ...(v.source ? { line: v.source.line + 1 } : {}) };
  }

  async listTests(input: ListTestsInput = {}): Promise<Page<TestEntry>> {
    const out: TestEntry[] = [];
    const grep = input.grep?.toLowerCase();
    for (const info of await this.onlyOrGiven(input.projectId)) {
      const p = await this.resolved(info.id);
      const runs = this.runs(info);
      const backed = AgentService.agentBacked(runs);
      const last = AgentService.latest(runs);
      for (const v of await this.variants(p)) {
        if (!input.includeSkipped && v.disposition !== 'run') continue;
        if (input.file !== undefined && v.file !== input.file) continue;
        if (input.target !== undefined && v.target !== input.target) continue;
        if (input.agent !== undefined && v.agent !== input.agent) continue;
        if (input.tags && !input.tags.every((t) => v.tags.includes(t))) continue;
        if (grep !== undefined && !v.titlePath.join(' ').toLowerCase().includes(grep)) continue;
        const lastVerdict = last.get(v.id);
        out.push({
          ...AgentService.ref(v),
          projectId: info.id,
          titlePath: [...v.titlePath],
          target: v.target,
          agent: v.agent,
          tags: [...v.tags],
          kind: v.kind,
          disposition: v.disposition,
          agentBacked: backed.get(v.id) ?? 'unknown',
          ...(lastVerdict ? { lastVerdict } : {}),
        });
      }
    }
    return page(out, input.limit, input.cursor);
  }

  // ---- planning ----

  /** Selection → included variant ids per project (validated against the listing). */
  protected async selectionByProject(selection: AgentSelection): Promise<Map<ProjectId, { project: ResolvedAgentProject; variants: TestVariant[]; include: VariantId[] }>> {
    const out = new Map<ProjectId, { project: ResolvedAgentProject; variants: TestVariant[]; include: VariantId[] }>();
    const load = async (id: ProjectId) => {
      let entry = out.get(id);
      if (!entry) {
        const project = await this.resolved(id);
        entry = { project, variants: await this.variants(project), include: [] };
        out.set(id, entry);
      }
      return entry;
    };
    if ('variantIds' in selection) {
      if (!Array.isArray(selection.variantIds) || selection.variantIds.length === 0) throw new AgentError('BAD_INPUT', 'variantIds is empty');
      const projects = [...(this.projects ?? (await this.scan())).values()];
      for (const id of new Set(selection.variantIds)) {
        const info = projects.find((p) => variantBelongsTo(id, p.id));
        const entry = info && (await load(info.id));
        if (!entry || !entry.variants.some((v) => v.id === id)) throw new AgentError('UNKNOWN_VARIANT', `unknown variant ${id}; call list_tests`, { variantId: id });
        entry.include.push(id);
      }
      return out;
    }
    const entry = await load(selection.projectId);
    const ok = (v: TestVariant): boolean => v.kind === 'test' && v.disposition === 'run' && (selection.target === undefined || v.target === selection.target) && (selection.agent === undefined || v.agent === selection.agent);
    if ('all' in selection) {
      entry.include.push(...entry.variants.filter(ok).map((v) => v.id));
    } else {
      if (!Array.isArray(selection.files) || selection.files.length === 0) throw new AgentError('BAD_INPUT', 'files is empty');
      for (const f of selection.files) {
        const hits = entry.variants.filter((v) => ok(v) && v.file === f.file && (f.line === undefined || (v.source !== undefined && v.source.line + 1 === f.line)));
        if (hits.length === 0) throw new AgentError('UNKNOWN_VARIANT', `no runnable test at ${f.file}${f.line === undefined ? '' : `:${f.line}`}`, { file: f.file, ...(f.line === undefined ? {} : { line: f.line }) });
        entry.include.push(...hits.map((v) => v.id));
      }
    }
    entry.include = [...new Set(entry.include)];
    if (entry.include.length === 0) throw new AgentError('NOTHING_TO_RUN', 'the selection has no runnable tests');
    return out;
  }

  protected describePlan(project: ResolvedAgentProject, variants: readonly TestVariant[], include: readonly VariantId[], plan: Plan, profile: RunProfileProvider): ProjectPlan {
    const byId = new Map(variants.map((v) => [v.id, v]));
    const ref = (id: VariantId): VariantRef => {
      const v = byId.get(id);
      return v ? AgentService.ref(v) : { variantId: id, label: id };
    };
    const base = { projectId: project.info.id, commands: [] as string[], selected: [] as VariantRef[], dependencies: [] as VariantRef[], extra: [] as VariantRef[], plannedCount: 0, agentBackedCount: 0, requires: [] as ProjectPlan['requires'] };
    if (plan.kind === 'empty' || plan.kind === 'blocked') return { ...base, tier: plan.kind, reason: plan.reason, selected: include.map(ref) };
    const planned = plannedVariants(plan);
    const runs = this.runs(project.info);
    const backed = AgentService.agentBacked(runs);
    const estimate = estimateCost(runs, planned);
    const requires: ProjectPlan['requires'] = [];
    if (plan.kind === 'widened') requires.push('allowExtra');
    if (profile.costPolicy === 'scale-confirm' && planned.length > this.opts.settings.liveConfirmThreshold) requires.push('confirmLive');
    const budget = this.opts.settings.costBudgetPerRun;
    if (budget > 0 && estimate.knownUsd > budget) requires.push('overBudget');
    const config = relative(project.info.rootPath, project.info.configPath).split(sep).join('/');
    const includeSet = new Set(include);
    return {
      ...base,
      tier: plan.kind,
      strategy: plan.strategy,
      commands: plan.invocations.map((inv) => equivalentCommand({ projectDir: '', config, invocations: [selectionArgs(inv.selection)], profileFlags: profile.flags, platform: this.opts.platform ?? process.platform })),
      selected: planned.filter((id) => includeSet.has(id)).map(ref),
      dependencies: plan.dependencies.map(ref),
      extra: plan.kind === 'widened' ? plan.extra.map(ref) : [],
      plannedCount: planned.length,
      agentBackedCount: planned.filter((id) => backed.get(id) === true).length,
      estimate: { costUsd: estimate.knownUsd, priced: estimate.priced, unknown: estimate.unknown, unseen: estimate.unseen },
      requires,
    };
  }

  /** Dry run: what run_tests would do. Runs only preflight listings. */
  async planRun(input: PlanRunInput): Promise<PlanRunResult> {
    const profile = profileFor(input.profile);
    const projects: ProjectPlan[] = [];
    for (const [, { project, variants, include }] of await this.selectionByProject(input.selection)) {
      let plan: Plan;
      try {
        plan = await planSession({ variants, include, exclude: [], adapter: project.adapter, context: project.context, signal: new AbortController().signal, discoveryTimeoutMs: this.opts.settings.discoveryTimeoutMs });
      } catch (e) {
        throw e instanceof E2eCliError ? new AgentError('E2E_CLI_ERROR', `${e.code}: ${e.message}`, { e2eCode: e.code }) : new AgentError('E2E_CLI_ERROR', `could not plan the run: ${errorMessage(e)}`);
      }
      projects.push(this.describePlan(project, variants, include, plan, profile));
    }
    return { profile: input.profile ?? 'run', projects };
  }

  // ---- stored runs ----

  protected async findRun(runId: string | undefined, projectId: ProjectId | undefined): Promise<{ info: ProjectInfo; run: LedgerRun; runs: LedgerRun[] }> {
    let best: { info: ProjectInfo; run: LedgerRun; runs: LedgerRun[] } | undefined;
    for (const info of await this.onlyOrGiven(projectId)) {
      const runs = this.runs(info);
      const run = runId === undefined ? runs.at(-1) : runs.find((r) => r.id === runId);
      if (run && (!best || run.at > best.run.at)) best = { info, run, runs };
    }
    if (!best) throw new AgentError('UNKNOWN_RUN', runId === undefined ? 'no stored runs yet (runs from before ADR 0002 have no run.json)' : `no run ${runId}`, runId === undefined ? undefined : { runId });
    return best;
  }

  private static resultRef(id: VariantId, r: LedgerResult): VariantRef {
    return { variantId: id, label: r.label, ...(r.file ? { file: r.file } : {}) };
  }

  /** Report results of a run folder, by variant id (empty when the report is gone or the project cannot resolve). */
  private async reportResults(info: ProjectInfo, folder: string): Promise<Map<VariantId, NormalizedResult>> {
    try {
      const p = await this.resolved(info.id);
      const { report } = await p.adapter.readReport(p.context, runOutputDir(folder), false, null);
      return new Map((report?.results ?? []).map((r) => [makeVariantId(info.id, r.frameworkId), r]));
    } catch {
      return new Map();
    }
  }

  protected async runResult(info: ProjectInfo, run: LedgerRun, notes: string[] = []): Promise<RunResult> {
    const failing = Object.entries(run.results).filter(([, r]) => FAILING.has(r.verdict) || r.verdict === 'errored');
    const reports = new Map<string, Map<VariantId, NormalizedResult>>();
    const failures: FailureRef[] = [];
    for (const [id, r] of failing.slice(0, FAILURES_INLINE)) {
      if (!reports.has(r.folder)) reports.set(r.folder, await this.reportResults(info, r.folder));
      const message = reports.get(r.folder)!.get(id)?.message;
      failures.push({ ...AgentService.resultRef(id, r), verdict: r.verdict, ...(message ? { error: message } : {}) });
    }
    if (failing.length > FAILURES_INLINE) notes.push(`${failing.length - FAILURES_INLINE} more failing result(s); call get_run with verdicts`);
    const usage = toUsage(run.usage);
    return {
      runId: run.id,
      projectId: run.projectId,
      status: run.cancelled ? 'cancelled' : 'finished',
      profile: run.profileId,
      at: run.at,
      source: run.source ?? 'vscode',
      summary: summarize(run),
      failures,
      ...(usage ? { usage } : {}),
      notes,
    };
  }

  async getRun(input: GetRunInput = {}): Promise<GetRunResult> {
    const { info, run } = await this.findRun(input.runId, input.projectId);
    const wanted = input.verdicts && input.verdicts.length > 0 ? new Set(input.verdicts) : undefined;
    const rows = Object.entries(run.results)
      .filter(([, r]) => !wanted || wanted.has(r.verdict))
      .map(([id, r]) => ({ ...AgentService.resultRef(id, r), verdict: r.verdict, attempts: r.attempts, ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}), ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) }));
    return { ...(await this.runResult(info, run)), results: page(rows, input.limit, input.cursor) };
  }

  /** One variant's result in a run, its report entry, evidence and trace text (when inside the run folder). */
  private async variantResult(runId: string, variantId: VariantId) {
    const { info, run, runs } = await this.findRun(runId, undefined);
    const r = run.results[variantId];
    if (!r) throw new AgentError('UNKNOWN_VARIANT', `run ${run.id} has no result for ${variantId}`, { variantId });
    const reported = (await this.reportResults(info, r.folder)).get(variantId);
    const dir = runDir(info.rootPath, r.folder);
    const evidence = reported ? locateEvidence(r.folder, dir, reported.frameworkId, reported.artifacts) : { runId: r.folder, screenshots: [], logs: [], other: [] };
    let trace: string | undefined;
    if (evidence.trace && ownedPath(dir, evidence.trace)) {
      try {
        trace = readFileSync(evidence.trace, 'utf8');
      } catch {}
    }
    return { info, run, runs, r, reported, evidence, trace };
  }

  async getFailure(input: GetFailureInput): Promise<FailureDetail> {
    const { run, runs, r, reported, evidence, trace } = await this.variantResult(input.runId, input.variantId);
    const traceTail = trace === undefined ? undefined : trace.split(/\r?\n/).slice(-Math.max(1, Math.min(400, input.traceTailLines ?? 40))).join('\n');
    const history = runs
      .filter((x) => x.results[input.variantId])
      .slice(-10)
      .map((x) => ({ runId: x.id, at: x.at, verdict: x.results[input.variantId]!.verdict }));
    const usage = r.modelCalls ? { modelCalls: r.modelCalls, tokens: r.tokens ?? 0, upperBound: false, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) } : undefined;
    return {
      ...AgentService.resultRef(input.variantId, r),
      runId: run.id,
      verdict: r.verdict,
      attempts: r.attempts,
      ...(reported?.message
        ? { error: { message: reported.message, ...(reported.errorCode ? { code: reported.errorCode } : {}), ...(reported.expected !== undefined ? { expected: reported.expected } : {}), ...(reported.actual !== undefined ? { actual: reported.actual } : {}) } }
        : {}),
      ...(traceTail !== undefined ? { traceTail } : {}),
      evidence: { ...(evidence.testDir ? { testDir: evidence.testDir } : {}), ...(evidence.trace ? { trace: evidence.trace } : {}), screenshots: evidence.screenshots, logs: evidence.logs, other: evidence.other },
      history,
      ...(usage ? { usage } : {}),
      rerun: { selection: { variantIds: [input.variantId] } },
    };
  }

  async getInsights(input: InsightsInput): Promise<Insights> {
    const info = await this.project(input.projectId);
    const runs = this.runs(info);
    const limit = Math.max(1, Math.min(MAX_LIMIT, input.limit ?? 10));
    const window = input.window;
    const known = runs.map((r) => r.usage?.costUsd).filter((c): c is number => c !== undefined);
    return {
      runs: runs.length,
      flaky: flakyTests(runs, window)
        .slice(0, limit)
        .map((t) => ({ variantId: t.variantId, label: t.label, ...(t.file ? { file: t.file } : {}), flips: t.flips, flakyCount: t.flaky, failRate: t.runs > 0 ? t.failed / t.runs : 0, history: t.history })),
      slowest: slowestTests(runs, limit, window).map((t) => ({ variantId: t.variantId, label: t.label, ...(t.file ? { file: t.file } : {}), lastMs: t.latestMs, ...(t.medianMs !== undefined ? { medianMs: t.medianMs } : {}) })),
      cost: {
        totalKnownUsd: known.reduce((a, b) => a + b, 0),
        perRun: runs.slice(-15).map((r) => ({ runId: r.id, at: r.at, ...(r.usage?.costUsd !== undefined ? { costUsd: r.usage.costUsd } : {}) })),
        topTests: costSeries(runs)
          .slice(0, limit)
          .map((s) => ({ variantId: s.variantId, label: s.label, knownUsd: s.knownUsd, unknownRuns: s.unknownPoints })),
      },
    };
  }

  async compareRuns(input: CompareInput): Promise<Comparison> {
    const base = await this.findRun(input.baseRunId, undefined);
    const head = await this.findRun(input.headRunId, undefined);
    if (base.run.projectId !== head.run.projectId) throw new AgentError('BAD_INPUT', 'the two runs belong to different projects');
    const c = compareRuns(base.run, head.run);
    const ref = (t: ComparedTest): VariantRef => ({ variantId: t.variantId, label: t.label, ...(t.file ? { file: t.file } : {}) });
    const timed = (t: ComparedTest) => ({ ...ref(t), ...(t.base?.durationMs !== undefined ? { baseMs: t.base.durationMs } : {}), ...(t.head?.durationMs !== undefined ? { headMs: t.head.durationMs } : {}) });
    const bc = base.run.usage?.costUsd;
    const hc = head.run.usage?.costUsd;
    return {
      newlyFailing: c.newFailures.map(ref),
      fixed: c.fixed.map(ref),
      stillFailing: c.stillFailing.map(ref),
      added: c.added.map(ref),
      removed: c.removed.map(ref),
      slower: c.slower.map(timed),
      faster: c.faster.map(timed),
      ...(bc !== undefined && hc !== undefined ? { costDeltaUsd: hc - bc } : {}),
      unchanged: c.unchanged,
    };
  }

  // ---- added tools: list_runs, get_regressions, get_trace, diagnose_project, get_stats ----

  /** Runs still in progress, newest first (none here; AgentTools adds the ones it started). */
  protected activeRuns(): RunListEntry[] {
    return [];
  }

  async listRuns(input: ListRunsInput = {}): Promise<Page<RunListEntry>> {
    const stored: RunListEntry[] = [];
    for (const info of await this.onlyOrGiven(input.projectId)) {
      for (const run of this.runs(info)) {
        const usage = toUsage(run.usage);
        stored.push({ runId: run.id, projectId: run.projectId, at: run.at, status: run.cancelled ? 'cancelled' : 'finished', source: run.source ?? 'vscode', profile: run.profileId, summary: summarize(run), ...(usage ? { usage } : {}) });
      }
    }
    const ids = new Set(stored.map((r) => r.runId));
    const active = this.activeRuns().filter((r) => !ids.has(r.runId) && (input.projectId === undefined || r.projectId === input.projectId));
    const all = [...active, ...stored.sort((a, b) => b.at.localeCompare(a.at) || b.runId.localeCompare(a.runId))].filter((r) => input.source === undefined || r.source === input.source);
    return page(all, input.limit ?? 20, input.cursor);
  }

  async getRegressions(input: RegressionsInput): Promise<Regressions> {
    const info = await this.project(input.projectId);
    const runs = this.runs(info);
    const limit = Math.max(1, Math.min(MAX_LIMIT, input.limit ?? 10));
    return {
      runs: runs.length,
      regressions: durationRegressions(runs, input.ratio, input.minDeltaMs, input.window)
        .slice(0, limit)
        .map((s) => ({ variantId: s.variantId, label: s.label, ...(s.file ? { file: s.file } : {}), latestMs: s.latestMs, medianMs: s.medianMs!, ratio: Math.round((s.latestMs / s.medianMs!) * 100) / 100, samples: s.samples })),
    };
  }

  async getTrace(input: GetTraceInput): Promise<TraceResult> {
    const { run, evidence, trace } = await this.variantResult(input.runId, input.variantId);
    if (trace === undefined || !evidence.trace) throw new AgentError('NO_TRACE', `run ${run.id} has no trace.md for ${input.variantId} (e2e may write none for a passing test, or the run folder was cleaned)`, { runId: run.id, variantId: input.variantId });
    const outline = parseTrace(trace);
    const from = Math.max(1, Math.floor(input.fromStep ?? 1));
    const max = Math.max(1, Math.min(MAX_LIMIT, Math.floor(input.maxSteps ?? 50)));
    const candidates = outline.steps.filter((s) => s.n >= from && (!input.onlyProblems || (s.status !== 'pass' && s.status !== 'none')));
    const wanted = input.sections ? new Set(input.sections.map((s) => s.toLowerCase())) : undefined;
    const keep = (heading: string): boolean => !wanted || wanted.has(heading.toLowerCase());
    const next = candidates[max]?.n;
    return {
      runId: run.id,
      variantId: input.variantId,
      trace: evidence.trace,
      title: outline.title,
      header: outline.header,
      steps: candidates.slice(0, max),
      stepsTotal: outline.steps.length,
      ...(next !== undefined ? { nextStep: next } : {}),
      sections: outline.sections.filter((s) => keep(s.heading)),
      otherSections: outline.sections.filter((s) => !keep(s.heading)).map((s) => s.heading),
    };
  }

  /** Resolution problems, the Node in use and `e2e doctor --json`; re-resolves so fixes show at once. */
  async diagnoseProject(input: DiagnoseInput): Promise<Diagnosis> {
    const info = await this.project(input.projectId);
    this.resolutions.delete(info.id);
    this.node = undefined;
    const r = await this.resolution(info);
    const node = await this.nodeLookup();
    const problems = (r.ok ? r.project.diagnostics : r.diagnostics).map((d) => ({ severity: d.severity, code: d.code, message: d.message, ...(d.remedy ? { remedy: d.remedy } : {}) }));
    const base = { projectId: info.id, label: info.label, problems, ...(node ? { node: { executable: node.executable, version: node.version, source: node.source } } : {}) };
    if (!r.ok) return { ...base, status: 'blocked' };
    const status = problems.some((p) => p.code === 'E2E_VERSION_UNTESTED') ? 'untested-version' : 'ok';
    const out: Diagnosis = { ...base, status, e2eVersion: r.project.context.e2eVersion };
    try {
      const d = await r.project.adapter.doctor(r.project.context, new AbortController().signal, this.opts.settings.discoveryTimeoutMs);
      out.doctor = { ok: d.ok, checks: d.checks.map((c) => ({ ...c })) };
    } catch (e) {
      out.doctorError = e instanceof E2eCliError ? `${e.code}: ${e.message}` : errorMessage(e);
    }
    return out;
  }

  /** Test statistics from the listing (FR-13): counts by kind, disposition, target, agent and breakdowns. */
  async getStats(input: StatsInput = {}): Promise<Stats> {
    const want = new Set<StatsBreakdown>(input.breakdowns ?? ['tag', 'describe', 'folder']);
    const all: ProjectStats[] = [];
    const projects: ProjectStatsOut[] = [];
    for (const info of await this.onlyOrGiven(input.projectId)) {
      const s = computeStats(info.label, await this.variants(await this.resolved(info.id)));
      all.push(s);
      projects.push({
        projectId: info.id,
        label: info.label,
        tests: s.tests,
        variants: s.variants,
        serialGroups: s.serialGroups,
        sessions: s.sessions,
        targets: s.targets,
        agents: s.agents,
        ...(want.has('tag') ? { byTag: s.byTag } : {}),
        ...(want.has('describe') ? { byTopLevelDescribe: s.byTopLevelDescribe } : {}),
        ...(want.has('file') ? { byFile: s.byFile } : {}),
        ...(want.has('folder') ? { byFolder: s.byFolder } : {}),
      });
    }
    return { projects, totals: totals(all) };
  }
}
