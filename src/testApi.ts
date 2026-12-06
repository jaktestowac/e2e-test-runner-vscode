// API returned from activate() only in ExtensionMode.Test, for extension-host tests. Not a public API (D13).
import * as vscode from 'vscode';
import { locateEvidence, type Evidence } from './artifacts/evidence.ts';
import type { LedgerRun } from './history/ledger.ts';
import type { LedgerStore } from './history/ledgerStore.ts';
import type { PanelState } from './panel/panelModel.ts';
import type { BuiltDoc } from './views/doc.ts';
import type { DocPanels } from './views/docPanel.ts';
import type { ProjectRegistry } from './projects/projectRegistry.ts';
import type { DiscoveryCoordinator } from './testing/discoveryCoordinator.ts';
import type { HistoryStore } from './testing/historyStore.ts';
import { findItem, itemsById } from './testing/testItems.ts';
import type { WorkspaceStore } from './testing/workspaceStore.ts';

export interface ExtensionApiForTests {
  refresh(): Promise<void>;
  projectStates(): { label: string; variants: number; stale: boolean; error?: string }[];
  projectIds(): string[];
  findItem(pred: (item: vscode.TestItem) => boolean): vscode.TestItem | undefined;
  /** How many times project code could have run (runtime resolution + listing). */
  executions(): number;
  /** Runs items with a profile and waits; results are observable through lastResults(). */
  run(itemIds: string[], profileId: string, options?: { cancelAfterMs?: number; exclude?: string[] }): Promise<void>;
  lastResults(): Map<string, string>;
  setEnabledTargets(projectId: string, targets: string[] | undefined): Promise<void>;
  /** Starts a continuous run of the items; returns a function that stops it. */
  startContinuous(itemIds: string[]): () => void;
  /** Sends a message through the settings panel's validation and handler, as the webview would. */
  panelMessage(raw: unknown): Promise<void>;
  panelState(): Promise<PanelState>;
  lastRunFlags(): { flags: string[]; notes: string[] } | undefined;
  /** Evidence for a variant's latest result. */
  evidence(variantId: string): Evidence | undefined;
  /** Run ledger entries, oldest first (FR-16). */
  ledgerRuns(): LedgerRun[];
  /** Open document views (report:<id>, compare:<a>:<b>, insights:<project>, trace:<path>). */
  docKeys(): string[];
  /** States the agent-run mirror applied, per test id, in order (VSF-050). */
  agentRunStates(): Map<string, string[]>;
  docFor(key: string): BuiltDoc | undefined;
  /** Clicks an action of an open document view. */
  triggerDocAction(key: string, actionId: string): Promise<void>;
}

export interface TestApiDeps {
  controller: vscode.TestController;
  registry: ProjectRegistry;
  coordinator: DiscoveryCoordinator;
  history: HistoryStore;
  store: WorkspaceStore;
  profiles: ReadonlyMap<string, vscode.TestRunProfile>;
  lastResults: Map<string, string>;
  lastRunFlags(): { flags: string[]; notes: string[] } | undefined;
  executions(): number;
  ready: Promise<void>;
  rescanAndRefresh(): Promise<void>;
  panelMessage(raw: unknown): Promise<void>;
  panelState(): Promise<PanelState>;
  ledger: LedgerStore;
  docs: DocPanels;
  /** States the agent-run mirror applied, per test id, in order (VSF-050). */
  agentRunStates: Map<string, string[]>;
}

export function createTestApi(deps: TestApiDeps): ExtensionApiForTests {
  const { controller, profiles } = deps;
  const lookup = (ids: readonly string[]): vscode.TestItem[] => {
    const all = itemsById(controller);
    return ids.map((id) => all.get(id)).filter((i): i is vscode.TestItem => !!i);
  };
  return {
    run: async (itemIds, profileId, options = {}) => {
      const profile = profiles.get(profileId);
      if (!profile) throw new Error(`no profile ${profileId}`);
      const cts = new vscode.CancellationTokenSource();
      const timer = options.cancelAfterMs === undefined ? undefined : setTimeout(() => cts.cancel(), options.cancelAfterMs);
      try {
        await profile.runHandler(new vscode.TestRunRequest(lookup(itemIds), lookup(options.exclude ?? []), profile), cts.token);
      } finally {
        clearTimeout(timer);
        cts.dispose();
      }
    },
    lastResults: () => deps.lastResults,
    ledgerRuns: () => deps.ledger.runs(),
    docKeys: () => deps.docs.keys(),
    agentRunStates: () => deps.agentRunStates,
    docFor: (key) => deps.docs.docFor(key),
    triggerDocAction: (key, id) => deps.docs.trigger(key, id),
    evidence: (id) => {
      const rec = deps.history.evidence(id);
      return rec && locateEvidence(rec.runId, rec.outputDir, rec.frameworkId, rec.artifacts);
    },
    startContinuous: (itemIds) => {
      const profile = profiles.get('run')!;
      const cts = new vscode.CancellationTokenSource();
      void profile.runHandler(new vscode.TestRunRequest(lookup(itemIds), [], profile, true), cts.token);
      return () => {
        cts.cancel();
        cts.dispose();
      };
    },
    panelMessage: (raw) => deps.panelMessage(raw),
    panelState: () => deps.panelState(),
    lastRunFlags: () => deps.lastRunFlags(),
    setEnabledTargets: (projectId, targets) => deps.store.writeTargets(projectId, targets),
    projectIds: () => deps.registry.all().map((p) => p.info.id),
    findItem: (pred) => findItem(controller, pred),
    executions: () => deps.executions(),
    refresh: async () => {
      await deps.ready;
      await deps.rescanAndRefresh();
    },
    projectStates: () =>
      deps.registry.all().map((p) => {
        const s = deps.coordinator.state(p.info.id);
        const out: { label: string; variants: number; stale: boolean; error?: string } = { label: p.info.label, variants: s?.variants.length ?? 0, stale: s?.stale ?? false };
        if (s?.error) out.error = s.error;
        return out;
      }),
  };
}
