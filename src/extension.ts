// Composition root: wires modules and registries together. Feature logic lives elsewhere (PRD §9.6).
import { basename } from 'node:path';
import * as vscode from 'vscode';
import { COMMANDS, CONTROLLER_ID, DISPLAY_NAME, OUTPUT_CHANNEL_NAME, settingKey } from './identity.ts';
import { setting } from './settings.ts';
import { errorMessage } from './model/errorMessage.ts';
import type { RunUsage, TestUsage } from './model/results.ts';
import type { ProjectId, TestVariant } from './model/types.ts';
import { CONFIG_NAMES, isExcluded } from './projects/configDiscovery.ts';
import { describeDiagnostic } from './projects/diagnostics.ts';
import { ProjectRegistry } from './projects/projectRegistry.ts';
import { AdapterV026 } from './runner/adapters/v0_26/adapter.ts';
import type { E2eAdapter } from './runner/e2eAdapter.ts';
import { E2eCliError } from './runner/errors.ts';
import { createConfigCommands } from './commands/configCommands.ts';
import { createReportCommands } from './commands/reportCommands.ts';
import { createUpdateCommands } from './commands/updateCommands.ts';
import { createDiagnosticsCommands } from './commands/diagnosticsCommands.ts';
import { versionLineOf } from './commands/initProject.ts';
import { createSetupCommands } from './commands/projectSetup.ts';
import { createRunCommands } from './commands/runCommands.ts';
import { createStatsCommand } from './commands/statsCommand.ts';
import { buildStatsDoc } from './views/statsDoc.ts';
import { estimateCost, overBudget } from './history/insights.ts';
import { itemsById } from './testing/testItems.ts';
import { latestResults, runsOf, type LatestResult } from './history/ledger.ts';
import { LedgerStore } from './history/ledgerStore.ts';
import { importableRuns, readRunFiles } from './history/runFiles.ts';
import { registerAgentServer } from './commands/mcpCommands.ts';
import { RunLocks } from './artifacts/runLock.ts';
import { lastRunPage, rootReportAfterRun } from './artifacts/rootReport.ts';
import { confirmOverBudget } from './testing/runPrompts.ts';
import { createPanelController } from './panel/panelController.ts';
import { SETTINGS_VIEW_ID, SettingsViewProvider } from './panel/settingsView.ts';
import { UsageStore } from './stats/usageStore.ts';
import { createTestApi, type ExtensionApiForTests } from './testApi.ts';
import { ContinuousRuns } from './testing/continuousRun.ts';
import { DiscoveryCoordinator } from './testing/discoveryCoordinator.ts';
import { HistoryStore } from './testing/historyStore.ts';
import { variantBelongsTo } from './model/ids.ts';
import { buildIndex, type IndexEntry } from './testing/intent.ts';
import { ListingCache } from './testing/listingCache.ts';
import { PROFILES } from './testing/profiles.ts';
import { createAgentRunMirror } from './testing/agentRunMirror.ts';
import { createRunHandler, type RunHandlerDeps } from './testing/runHandler.ts';
import type { EvidenceRecord, OwnedRun, RunRecord } from './testing/runHistory.ts';
import { RunQueue } from './testing/runQueue.ts';
import { applyTree } from './testing/testTree.ts';
import { buildProjectTree, errorProjectNode, pendingProjectNode, tagVariants, type NodeSpec } from './testing/treeModel.ts';
import { createHistoryCommands, runDescription } from './commands/historyCommands.ts';
import { flakyTests } from './history/insights.ts';
import { E2eCodeLensProvider } from './views/codeLens.ts';
import { DocPanels } from './views/docPanel.ts';
import { HISTORY_VIEW_ID, HistoryTreeProvider } from './views/historyTree.ts';

/** Native test tag on flaky tests; filter the Testing view with @e2eRunner:flaky. */
const FLAKY_TAG = 'flaky';
/** `e2e list` processes that run at once. Each loads the project's config and test files, so more of them only slow each other down. */
const LISTING_PARALLEL = 2;
import { WorkspaceStore } from './testing/workspaceStore.ts';

export type { ExtensionApiForTests } from './testApi.ts';

/** Ordered oldest → newest; the last entry is the latest supported e2e minor (D3). */
const ADAPTERS: readonly E2eAdapter[] = [new AdapterV026()];

const UNTRUSTED_MESSAGE = 'Listing e2e tests runs project code, so it is disabled in Restricted Mode. Trust this workspace to discover tests.';

export function activate(context: vscode.ExtensionContext): ExtensionApiForTests | undefined {
  let executions = 0;
  const output = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, { log: true });
  const controller = vscode.tests.createTestController(CONTROLLER_ID, DISPLAY_NAME);
  const log = (msg: string): void => output.info(msg);
  /** Fire-and-forget work: a failure is logged, never an unhandled rejection. */
  const background = (work: PromiseLike<unknown> | undefined, what: string): void => {
    if (work) Promise.resolve(work).catch((e: unknown) => output.error(`${what} failed: ${errorMessage(e)}`));
  };
  const registry = new ProjectRegistry(ADAPTERS, log);
  /** VSF-056: the root `.e2e` HTML report follows the latest finished run (e2eRunner.updateRootReport). */
  const copyRootReport = (projectId: ProjectId, folders: readonly string[]): void => {
    const work = rootReportAfterRun(setting('updateRootReport'), registry.get(projectId)?.info.rootPath, folders);
    work?.then(
      (r) => {
        if ('copied' in r) log(`root HTML report updated: ${r.copied} (from ${r.from})`);
        else if (r.quiet) output.debug(`root HTML report not updated: ${r.skipped}`);
        else log(`root HTML report not updated: ${r.skipped}`);
      },
      (e: unknown) => output.warn(`updating the root HTML report failed: ${errorMessage(e)}`),
    );
  };
  /** Fires after a project was listed successfully (drives continuous run). */
  const relisted = new vscode.EventEmitter<string>();
  /** Fires when a panel-visible value changes (targets, configs, usage, one-shot option, listing). */
  const panelChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(relisted, panelChanged);

  // ---- discovery ----
  const coordinator = new DiscoveryCoordinator({
    isTrusted: () => vscode.workspace.isTrusted,
    debounceMs: () => setting('discoveryDebounceMs'),
    log,
    discover: async (id, signal): Promise<readonly TestVariant[]> => {
      executions++;
      const resolution = await registry.resolve(id);
      if (!resolution) throw new Error('project no longer exists');
      if (!resolution.ok) throw new Error(describeDiagnostic(resolution.diagnostics[0]!));
      for (const d of resolution.project.diagnostics) output.warn(`${resolution.project.context.configPath}: ${d.message}`);
      const { adapter, context: projectContext } = resolution.project;
      try {
        // A first listing after a cold start can pass the limit and the next one be fast: retry a timeout once.
        const result = await adapter.discover(projectContext, signal, setting('discoveryTimeoutMs')).catch((e: unknown) => {
          if (!(e instanceof E2eCliError && e.code === 'TIMEOUT') || signal.aborted) throw e;
          output.warn(`listing timed out for ${projectContext.configPath}; trying once more`);
          return adapter.discover(projectContext, signal, setting('discoveryTimeoutMs'));
        });
        log(`listed ${result.variants.length} tests in ${result.durationMs} ms for ${resolution.project.context.configPath}`);
        return result.variants;
      } catch (e) {
        const hint = e instanceof E2eCliError && e.code === 'TIMEOUT' ? `. Right-click the project and choose "Refresh Tests in This Project", or raise ${settingKey('discoveryTimeoutMs')}` : '';
        const message = (e instanceof E2eCliError ? `${e.code}: ${e.message}` : errorMessage(e)) + hint;
        output.error(`listing failed for ${resolution.project.context.configPath}: ${message}`);
        throw new Error(message);
      }
    },
    // Seven projects listed at once pushed some past the listing timeout; the rest wait and keep "listing…".
    maxParallel: () => LISTING_PARALLEL,
    onListing: () => render(),
    onChange: (id, state) => {
      render();
      if (state.listed && !state.stale && !state.error) {
        background(listingCache.set(id, state.variants), 'storing the listing');
        relisted.fire(id);
      }
    },
  });
  /** Last successful listing per project: shown at once after a reload, while the fresh listing runs. */
  const listingCache = new ListingCache(context.workspaceState, String(context.extension.packageJSON.version ?? 'unknown'));
  const forgetProject = (id: ProjectId): void => {
    coordinator.forget(id);
    background(listingCache.delete(id), 'dropping a stored listing');
  };
  const variantsOf = (id: ProjectId): readonly TestVariant[] => coordinator.state(id)?.variants ?? [];

  // FR-09 / FR-15: disabled configs, enabled targets and the one-shot option live in one store.
  const store = new WorkspaceStore(context.workspaceState, variantsOf, () => panelChanged.fire());
  const enabledProjects = () => registry.all().filter((p) => store.isEnabled(p.info.id));

  // ---- tree ----
  function projectSpec(id: ProjectId): NodeSpec | undefined {
    const project = registry.get(id);
    if (!project) return undefined;
    if (!vscode.workspace.isTrusted) return errorProjectNode(project.info, UNTRUSTED_MESSAGE);
    const state = coordinator.state(id);
    const listing = coordinator.isListing(id);
    // A failed first listing says so on the row itself; its message is only visible when the row is expanded.
    if (!state?.listed) return state?.error && !listing ? errorProjectNode(project.info, state.error, 'listing failed') : pendingProjectNode(project.info);
    const spec = buildProjectTree(project.info, state.variants);
    if (listing) {
      spec.description = 'refreshing…'; // the tests shown are from the last listing (maybe a stored one)
    } else if (state.stale && state.error) {
      spec.error = `Showing the last successful listing. The latest one failed: ${state.error}`;
      spec.description = 'stale';
    }
    return spec;
  }

  let index: Map<string, IndexEntry> = new Map();
  let noProjectsShown: boolean | undefined;
  /** Variants the run ledger marks flaky (FR-17); recomputed when the ledger changes. */
  let flakyIds: ReadonlySet<string> = new Set();
  function render(): void {
    const specs = enabledProjects().map((p) => projectSpec(p.info.id)).filter((s): s is NodeSpec => s !== undefined);
    if (flakyIds.size) for (const s of specs) tagVariants(s, flakyIds, FLAKY_TAG);
    index = buildIndex(specs);
    applyTree(controller, specs);
    // Drives the Testing view welcome ("No e2e project… Initialize"): only shown when this extension is active.
    const none = registry.all().length === 0;
    if (none !== noProjectsShown) {
      noProjectsShown = none;
      void vscode.commands.executeCommand('setContext', 'e2eRunner.noProjects', none);
    }
    panelChanged.fire(); // targets and setups come from the listing
  }

  async function setProjectEnabled(projectId: ProjectId, enabled: boolean): Promise<void> {
    await store.setProjectEnabled(projectId, enabled);
    render();
    if (enabled) await coordinator.refreshNow(projectId);
  }

  async function rescanAndRefresh(): Promise<void> {
    const { removed } = await registry.scan();
    for (const id of removed) forgetProject(id);
    for (const { configDir, diagnostic } of registry.scanDiagnostics) output.warn(`${configDir}: ${diagnostic.message}`);
    // Restricted Mode shows nothing from the project, stored or not (projectSpec), and lists nothing.
    for (const p of enabledProjects()) {
      const stored = coordinator.state(p.info.id) ? undefined : listingCache.get(p.info.id);
      if (stored && coordinator.seed(p.info.id, stored)) log(`showing the stored listing (${stored.length} tests) for ${p.info.configPath} while it is listed again`);
    }
    render();
    scheduleImport();
    await Promise.all(enabledProjects().map((p) => coordinator.refreshNow(p.info.id)));
  }

  // ---- running (M2) ----
  const queue = new RunQueue(() => setting('concurrency'));
  const lastResults = new Map<string, string>();
  const history = new HistoryStore(context.workspaceState);
  const lastStrategies = new Map<string, string>();
  const usageStore = new UsageStore();
  /** Fires when the run ledger changes (history view, CodeLens, flaky tags). */
  const ledgerChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(ledgerChanged);
  const ledger = new LedgerStore(context.workspaceState, () => ledgerChanged.fire());
  // ADR 0002: runs made by the agent server reach the history through their run.json files.
  const importAgentRuns = async (): Promise<void> => {
    const found = registry.all().flatMap((p) => importableRuns(ledger.runs(), readRunFiles(p.info.rootPath, p.info.id), ledger.clearedAt(p.info.id)));
    if (found.length > 0) {
      output.info(`imported ${found.length} run(s) started by a coding agent`);
      await ledger.importRuns(found);
    }
  };
  let importTimer: ReturnType<typeof setTimeout> | undefined;
  const runFileWatcher = vscode.workspace.createFileSystemWatcher('**/.e2e/vscode-runs/*/run.json');
  const scheduleImport = (): void => {
    clearTimeout(importTimer);
    importTimer = setTimeout(() => background(importAgentRuns(), 'importing agent runs'), 500);
  };
  context.subscriptions.push(runFileWatcher, runFileWatcher.onDidCreate(scheduleImport), runFileWatcher.onDidChange(scheduleImport), { dispose: () => clearTimeout(importTimer) });
  /** States the agent-run mirror applied (VSF-050; registered after the first discovery, below). */
  const agentRunStates = new Map<string, string[]>();
  let lastRunFlags: { flags: string[]; notes: string[] } | undefined;
  let runCommands: ReturnType<typeof createRunCommands> | undefined;
  const handlerDeps: RunHandlerDeps = {
    controller,
    output,
    registry,
    queue,
    locks: new RunLocks('vscode'),
    bridgePath: context.asAbsolutePath('dist/interrupt-bridge.mjs'),
    index: () => index,
    variantsOf,
    enabledTargets: (id) => store.enabledTargets(id),
    onResult: (id, state) => void lastResults.set(id, state),
    onInvocation: (run: OwnedRun) => {
      background(history.addOwnedRun(run), 'recording the run folder');
      background(runCommands?.gitignoreNotice(run), 'the .gitignore check');
    },
    onEvidence: (id, rec: EvidenceRecord) => background(history.addEvidence(id, rec), 'recording evidence'),
    onRunComplete: (rec: RunRecord) => background(history.setLastRun(rec), 'recording the last run'),
    onPlan: (projectId, strategy) => void lastStrategies.set(projectId, strategy),
    runOptions: () => ({ showBrowser: setting('showBrowser'), updateSnapshotsNextRun: store.updateSnapshotsNextRun() }),
    onOneShotConsumed: () => background(store.setUpdateSnapshotsNextRun(false), 'switching off snapshot update'),
    onUsage: (projectId, usage: RunUsage, tests: { variantId: string; label: string; usage: TestUsage }[]) => {
      usageStore.record(projectId, new Date().toISOString(), usage, tests);
      panelChanged.fire();
    },
    onSingleFailure: (item) => {
      if (setting('showTraceOnFailure')) background(runCommands?.openTrace(item), 'opening the trace');
    },
    revealOutput: () => setting('revealOutput'),
    onRunFlags: (flags, notes) => void (lastRunFlags = { flags: [...flags], notes: [...notes] }),
    onProjectRun: (run) => {
      background(ledger.add(run), 'recording run history');
      copyRootReport(run.projectId, run.folders);
    },
    confirmBudget: async (projectId, planned, profile) => {
      const budget = setting('costBudgetPerRun');
      if (budget <= 0) return true;
      const estimate = estimateCost(runsOf(ledger.runs(), projectId), planned);
      return !overBudget(estimate, budget) || confirmOverBudget(estimate, budget, profile.label);
    },
  };

  const continuousRuns = new ContinuousRuns({ output, index: () => index, relisted: relisted.event, projectLabel: (id) => registry.get(id)?.info.label ?? id });
  context.subscriptions.push(continuousRuns);
  const profiles = new Map<string, vscode.TestRunProfile>();
  for (const p of PROFILES) {
    const kind = p.kind === 'debug' ? vscode.TestRunProfileKind.Debug : vscode.TestRunProfileKind.Run;
    const handler = createRunHandler(handlerDeps, p);
    const supportsContinuous = p.id === 'run';
    const profile: vscode.TestRunProfile = controller.createRunProfile(
      p.label,
      kind,
      (request, token) => (request.continuous && supportsContinuous ? continuousRuns.run(request, token, profile, handler) : handler(request, token)),
      p.isDefault,
      undefined,
      supportsContinuous,
    );
    profiles.set(p.id, profile);
    context.subscriptions.push(profile);
  }

  // ---- run history, reports, insights, trace view, CodeLens (M7, FR-16..FR-20) ----
  let historyCmds: ReturnType<typeof createHistoryCommands> | undefined;
  const docs = new DocPanels({ extensionUri: context.extensionUri, log, perform: async (a) => historyCmds?.perform(a) });
  historyCmds = createHistoryCommands({ controller, output, registry, ledger, docs });
  const hist = historyCmds;
  /**
   * VSF-060: which history runs have an HTML report page (shows the globe button). Cached per run id,
   * since the tree asks on every refresh; cleared with refreshHtmlButtons when runs, projects or run
   * folders change (ledger change, first scan, Clean Old Runs).
   */
  const htmlButtons = new Map<string, boolean>();
  const historyTree = new HistoryTreeProvider(ledger, runDescription, (run) => {
    if (!vscode.workspace.isTrusted) return false;
    let has = htmlButtons.get(run.id);
    if (has === undefined) {
      const root = registry.get(run.projectId)?.info.rootPath;
      has = root !== undefined && lastRunPage(root, run.folders) !== undefined;
      // Unknown project (before the first scan): not cached, so the next refresh asks again.
      if (root !== undefined) htmlButtons.set(run.id, has);
    }
    return has;
  });
  const refreshHtmlButtons = (): void => {
    htmlButtons.clear();
    historyTree.refresh();
  };
  let latest: ReadonlyMap<string, LatestResult> = new Map();
  const codeLens = new E2eCodeLensProvider({ controller, index: () => index, latest: () => latest, enabled: () => setting('codeLens'), canRun: () => vscode.workspace.isTrusted });
  const readLedger = (): void => {
    const all = ledger.runs();
    flakyIds = new Set(flakyTests(all).map((t) => t.variantId));
    latest = latestResults(all);
  };
  const onLedger = (): void => {
    readLedger();
    render();
    refreshHtmlButtons();
    codeLens.refresh();
    void docs.refresh();
  };
  // Startup: data only; the first scan renders the tree (rendering now would flash the "no project" welcome).
  readLedger();
  /** History tree menus pass the tree node; commands also take a run id. */
  const runIdOf = (arg: unknown): string | undefined =>
    typeof arg === 'string' ? arg : typeof arg === 'object' && arg !== null && 'run' in arg ? (arg as { run: { id: string } }).run.id : undefined;
  context.subscriptions.push(
    docs,
    historyTree,
    codeLens,
    ledgerChanged.event(onLedger),
    vscode.window.registerTreeDataProvider(HISTORY_VIEW_ID, historyTree),
    vscode.languages.registerCodeLensProvider([{ scheme: 'file', language: 'typescript' }, { scheme: 'file', language: 'javascript' }], codeLens),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration(settingKey('codeLens')) && codeLens.refresh()),
    vscode.commands.registerCommand(COMMANDS.openReport, (arg?: unknown) => hist.openReport(runIdOf(arg))),
    vscode.commands.registerCommand(COMMANDS.compareRuns, () => hist.compareRuns()),
    vscode.commands.registerCommand(COMMANDS.compareWithPrevious, (arg?: unknown) => hist.compareWithPrevious(runIdOf(arg))),
    vscode.commands.registerCommand(COMMANDS.showModels, (projectId?: unknown) => hist.showModels(typeof projectId === 'string' ? projectId : undefined)),
    vscode.commands.registerCommand(COMMANDS.showInsights, (projectId?: unknown) => hist.showInsights(typeof projectId === 'string' ? projectId : undefined)),
    vscode.commands.registerCommand(COMMANDS.clearHistory, () => hist.clearHistory()),
    vscode.commands.registerCommand(COMMANDS.refreshHistory, () => onLedger()),
    vscode.commands.registerCommand(COMMANDS.revealTest, async (id?: unknown) => {
      const item = typeof id === 'string' ? itemsById(controller).get(id) : undefined;
      if (item) await vscode.commands.executeCommand('vscode.revealTestInExplorer', item);
      else void vscode.window.showInformationMessage('That test is no longer in the test tree.');
    }),
    vscode.commands.registerCommand(COMMANDS.runTest, async (id?: unknown, profileId?: unknown) => {
      const item = typeof id === 'string' ? itemsById(controller).get(id) : undefined;
      const profile = profiles.get(typeof profileId === 'string' ? profileId : 'run');
      if (!item || !profile) return;
      const cts = new vscode.CancellationTokenSource();
      try {
        await profile.runHandler(new vscode.TestRunRequest([item], [], profile), cts.token);
      } finally {
        cts.dispose();
      }
    }),
  );

  const runs = createRunCommands({ controller, output, history, profiles, index: () => index, queue, openTraceView: (path, resultsDir, root, title) => hist.openTraceView(path, resultsDir, root, title) });
  runCommands = runs;
  // Step mode (src/commands/stepCommands.ts) is disabled until it works end to end: no commands or menus.
  const setup = createSetupCommands({ output, versionLine: versionLineOf(ADAPTERS.at(-1)!.supports) });
  const configs = createConfigCommands({ output, registry, store, setProjectEnabled });
  const reports = createReportCommands({ output, registry, runOf: (id) => ledger.get(id) });
  const updates = createUpdateCommands({
    output,
    registry,
    locks: handlerDeps.locks,
    versionLine: versionLineOf(ADAPTERS.at(-1)!.supports),
    refresh: async () => void (await vscode.commands.executeCommand(COMMANDS.refreshTests)),
  });
  context.subscriptions.push(updates);
  const diagnostics = createDiagnosticsCommands({
    output,
    registry,
    extensionVersion: String(context.extension.packageJSON.version ?? 'unknown'),
    index: () => index,
    variantsOf,
    projectState: (id) => {
      const s = coordinator.state(id);
      return { listed: s?.variants.length ?? 0, stale: s?.stale ?? false, ...(s?.error ? { error: s.error } : {}) };
    },
    lastStrategy: (id) => lastStrategies.get(id),
  });

  // ---- settings panel (M6, FR-15) ----
  const panel = createPanelController({
    controller,
    registry,
    store,
    usageStore,
    profiles,
    extensionId: context.extension.id,
    variantsOf,
    setProjectEnabled,
    pinConfigs: () => configs.pinConfigs(),
    changed: () => panelChanged.fire(),
  });
  const settingsView = new SettingsViewProvider({ extensionUri: context.extensionUri, getState: panel.state, handle: panel.handle, log });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SETTINGS_VIEW_ID, settingsView),
    panelChanged.event(() => void settingsView.refresh()),
    // "One source of truth": a setting changed anywhere (settings.json, Settings UI) updates the panel.
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('e2eRunner') && void settingsView.refresh()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void settingsView.refresh()),
  );

  // ---- file events ----
  function onFileEvent(uri: vscode.Uri): void {
    if (uri.scheme !== 'file' || isExcluded(uri.fsPath)) return;
    if ((CONFIG_NAMES as readonly string[]).includes(basename(uri.fsPath))) {
      background(
        registry.scan().then(({ added, removed }) => {
          for (const id of removed) forgetProject(id);
          render();
          const owner = registry.owning(uri.fsPath);
          coordinator.schedule([...added, ...(owner ? [owner.info.id] : [])]);
        }),
        'rescanning configs',
      );
      return;
    }
    if (!setting('autoDiscover')) return;
    const owner = registry.owning(uri.fsPath);
    if (owner && store.isEnabled(owner.info.id)) coordinator.schedule([owner.info.id]);
  }

  // Saved files land on disk; discovery reads on-disk files, never unsaved editor content (FR-02).
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{ts,mts,cts,js,mjs,cjs,json}');
  watcher.onDidCreate(onFileEvent);
  watcher.onDidChange(onFileEvent);
  watcher.onDidDelete(onFileEvent);

  controller.refreshHandler = async () => {
    registry.resetNode();
    await rescanAndRefresh();
  };

  // Commands that need the project list wait for the first scan; invoked right after the window opens,
  // they would otherwise see no projects (found by the VSIX smoke test).
  let ready: Promise<void> = Promise.resolve();
  const afterScan =
    (fn: () => unknown) =>
    async (): Promise<unknown> => {
      await ready;
      return fn();
    };

  context.subscriptions.push(
    output,
    controller,
    watcher,
    { dispose: () => coordinator.dispose() },
    vscode.commands.registerCommand(COMMANDS.openOutput, () => output.show()),
    vscode.commands.registerCommand(COMMANDS.selectTargets, afterScan(() => configs.selectTargets())),
    vscode.commands.registerCommand(COMMANDS.rerunLast, afterScan(() => runs.rerunLast())),
    vscode.commands.registerCommand(COMMANDS.rerunFailed, afterScan(() => runs.rerunFailed())),
    vscode.commands.registerCommand(COMMANDS.openTrace, (item?: vscode.TestItem) => runs.openTrace(item)),
    vscode.commands.registerCommand(COMMANDS.cleanOldRuns, async () => {
      await runs.cleanOldRuns();
      refreshHtmlButtons();
    }),
    vscode.commands.registerCommand(COMMANDS.doctor, afterScan(() => diagnostics.doctor())),
    vscode.commands.registerCommand(COMMANDS.copyDiagnostics, afterScan(() => diagnostics.copyDiagnostics())),
    vscode.commands.registerCommand(COMMANDS.copyCommand, async (item?: vscode.TestItem) => (await ready, diagnostics.copyCommand(item))),
    vscode.commands.registerCommand(COMMANDS.initProject, () => setup.initInteractive()),
    vscode.commands.registerCommand(COMMANDS.initProjectQuick, () => setup.initQuick()),
    vscode.commands.registerCommand(COMMANDS.openRepository, () => setup.openRepository()),
    vscode.commands.registerCommand(COMMANDS.openDocs, () => setup.openDocs()),
    vscode.commands.registerCommand(COMMANDS.selectConfigs, afterScan(() => configs.selectConfigs())),
    vscode.commands.registerCommand(COMMANDS.toggleUpdateSnapshots, async () => {
      const next = !store.updateSnapshotsNextRun();
      await store.setUpdateSnapshotsNextRun(next);
      void vscode.window.showInformationMessage(next ? 'The next e2e run updates snapshots (--update-snapshots), then this switches off.' : 'Snapshot update for the next run is off.');
    }),
    vscode.commands.registerCommand(COMMANDS.pinConfigs, afterScan(() => configs.pinConfigs())),
    vscode.commands.registerCommand(COMMANDS.openHtmlReport, afterScan(() => reports.openHtmlReport())),
    vscode.commands.registerCommand(COMMANDS.openRunHtmlReport, async (arg?: unknown) => (await ready, reports.openRunHtmlReport(runIdOf(arg)))),
    vscode.commands.registerCommand(COMMANDS.updateE2e, afterScan(() => updates.updateE2e(false))),
    vscode.commands.registerCommand(COMMANDS.updateE2eDryRun, afterScan(() => updates.updateE2e(true))),
    vscode.commands.registerCommand(COMMANDS.resetUsage, () => (usageStore.resetSession(), panelChanged.fire())),
    vscode.commands.registerCommand(
      COMMANDS.showStats,
      afterScan(() =>
        createStatsCommand({
          output,
          registry,
          relist: async (id) => {
            await coordinator.refreshNow(id);
            const s = coordinator.state(id);
            return { variants: s?.variants ?? [], stale: s?.stale ?? false, ...(s?.error ? { error: s.error } : {}) };
          },
          showDoc: (input) => docs.show('stats', 'e2e test statistics', async () => ({ built: buildStatsDoc(input), imageRoots: [] })),
        })(),
      ),
    ),
    vscode.commands.registerCommand(COMMANDS.refreshTests, async () => {
      const cts = new vscode.CancellationTokenSource();
      try {
        await controller.refreshHandler?.(cts.token);
      } finally {
        cts.dispose();
      }
    }),
    // Listing runs per config, so "refresh this item" re-lists the project that owns it.
    vscode.commands.registerCommand(COMMANDS.refreshItem, async (item?: vscode.TestItem) => {
      await ready;
      const projectId = item ? index.get(item.id)?.projectId : undefined;
      if (!projectId) return controller.refreshHandler?.(new vscode.CancellationTokenSource().token);
      await coordinator.refreshNow(projectId);
    }),
    // ADR 0002: the agent MCP server (stable copy, VS Code agents, config for other agents).
    ...registerAgentServer({ context, output, registry }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => background(rescanAndRefresh().then(refreshHtmlButtons), 'refreshing after trust')),
    vscode.workspace.onDidChangeWorkspaceFolders(() => background(rescanAndRefresh(), 'refreshing after a folder change')),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(settingKey('nodePath'))) registry.resetNode();
      if (e.affectsConfiguration(settingKey('configPaths')) || e.affectsConfiguration(settingKey('nodePath'))) background(rescanAndRefresh(), 'refreshing after a settings change');
    }),
  );

  output.info(`${DISPLAY_NAME} activated (trusted: ${vscode.workspace.isTrusted})`);
  // Never rejects: commands await it, and a failed first scan must not break every command after it.
  ready = rescanAndRefresh().catch((e: unknown) => output.error(`initial scan failed: ${errorMessage(e)}`));
  // The history tree may be drawn before the projects are known; recheck its HTML report buttons then.
  void ready.then(refreshHtmlButtons);
  // VSF-050: agent runs shown live in the Test Explorer (from their progress files), after the first discovery.
  context.subscriptions.push(createAgentRunMirror({ controller, output, ready, rootOf: (id) => registry.all().find((p) => variantBelongsTo(id, p.info.id))?.info.rootPath, onState: (id, s) => void agentRunStates.set(id, [...(agentRunStates.get(id) ?? []), s]) }));

  if (context.extensionMode !== vscode.ExtensionMode.Test) return undefined;
  return createTestApi({
    controller,
    registry,
    coordinator,
    history,
    store,
    profiles,
    lastResults,
    lastRunFlags: () => lastRunFlags,
    executions: () => executions,
    ready,
    rescanAndRefresh,
    panelMessage: (raw) => settingsView.receive(raw),
    panelState: panel.state,
    ledger,
    docs,
    agentRunStates,
  });
}

export function deactivate(): void {}
