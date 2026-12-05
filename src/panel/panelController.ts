// Settings panel (M6, FR-15): builds the panel state from settings, stores and the registry, and
// applies panel messages. Reads and writes only through those sources ("one source of truth").
import * as vscode from 'vscode';
import { COMMANDS, settingKey } from '../identity.ts';
import { setting } from '../settings.ts';
import type { ProjectId, TestVariant } from '../model/types.ts';
import type { ResolvedNode } from '../projects/nodeResolvers.ts';
import type { ProjectRegistry, RegisteredProject } from '../projects/projectRegistry.ts';
import type { UsageStore } from '../stats/usageStore.ts';
import { findItemById } from '../testing/testItems.ts';
import type { WorkspaceStore } from '../testing/workspaceStore.ts';
import { agentServerStatus, type PanelMessage, type PanelProject, type PanelState } from './panelModel.ts';

export interface PanelControllerDeps {
  controller: vscode.TestController;
  registry: ProjectRegistry;
  store: WorkspaceStore;
  usageStore: UsageStore;
  profiles: ReadonlyMap<string, vscode.TestRunProfile>;
  extensionId: string;
  variantsOf(projectId: ProjectId): readonly TestVariant[];
  /** Enables or disables a config (re-renders the tree and relists). */
  setProjectEnabled(projectId: ProjectId, enabled: boolean): Promise<void>;
  pinConfigs(): Promise<void>;
  /** A panel-visible value changed outside the stores (usage reset). */
  changed(): void;
}

/** Setup consumers: tests on the setup's target that use one of its sessions. */
export function setupConsumers(setup: TestVariant, variants: readonly TestVariant[]): TestVariant[] {
  return variants.filter((t) => t.kind === 'test' && t.target === setup.target && t.session !== undefined && setup.sessions.includes(t.session));
}

export function createPanelController(deps: PanelControllerDeps) {
  const { registry, store } = deps;

  async function projectEntry(p: RegisteredProject, trusted: boolean, node: ResolvedNode | undefined): Promise<{ entry: PanelProject; snapshots: boolean }> {
    const id = p.info.id;
    const variants = deps.variantsOf(id);
    const all = store.allTargets(id);
    const enabled = store.effectiveTargets(id);
    const status: PanelProject['status'] = {};
    if (node) {
      status.node = node.executable;
      status.nodeSource = node.source;
    }
    let snapshots = false;
    if (trusted) {
      const r = await registry.resolve(id);
      if (r?.ok) {
        status.e2eVersion = r.project.context.e2eVersion;
        const warn = r.project.diagnostics.find((d) => d.code === 'E2E_VERSION_UNTESTED');
        if (warn) status.versionWarning = warn.message;
        snapshots = store.isEnabled(id) && r.project.adapter.capabilities.updateSnapshots;
      } else if (r) status.error = r.diagnostics[0]?.message ?? 'cannot be resolved';
    }
    const entry: PanelProject = {
      id,
      label: p.info.label,
      folder: p.folder.name,
      enabled: store.isEnabled(id),
      targets: all.map((t) => ({ name: t, enabled: enabled.includes(t) })),
      setups: variants
        .filter((v) => v.kind === 'setup')
        .map((v) => ({ variantId: v.id, title: v.titlePath.join(' › '), target: v.target, sessions: [...v.sessions], consumers: setupConsumers(v, variants).length })),
      status,
    };
    const usage = deps.usageStore.lastFor(id);
    if (usage) entry.usage = usage;
    return { entry, snapshots };
  }

  async function state(): Promise<PanelState> {
    const trusted = vscode.workspace.isTrusted;
    const node = trusted ? await registry.resolvedNode() : undefined;
    // Projects resolve independently; resolving them in parallel keeps the panel quick with many configs.
    const entries = await Promise.all(registry.all().map((p) => projectEntry(p, trusted, node)));
    return {
      trusted,
      projects: entries.map((e) => e.entry),
      settings: {
        showBrowser: setting('showBrowser'),
        showTraceOnFailure: setting('showTraceOnFailure'),
        revealOutput: setting('revealOutput'),
        saveBeforeRun: setting('saveBeforeRun'),
        concurrency: setting('concurrency'),
        liveConfirmThreshold: setting('liveConfirmThreshold'),
        agentServer: setting('agentServer'),
      },
      updateSnapshotsNextRun: store.updateSnapshotsNextRun(),
      gated: { updateSnapshots: entries.some((e) => e.snapshots) },
      session: deps.usageStore.sessionTotal(),
      agentServer: agentServerStatus(setting('agentServer'), trusted, node !== undefined),
    };
  }

  async function runSetupConsumers(projectId: ProjectId, setupVariantId: string): Promise<void> {
    const variants = deps.variantsOf(projectId);
    const setup = variants.find((v) => v.id === setupVariantId);
    if (!setup) return;
    const items = setupConsumers(setup, variants)
      .map((v) => findItemById(deps.controller, v.id))
      .filter((i): i is vscode.TestItem => !!i);
    const profile = deps.profiles.get('run')!;
    const cts = new vscode.CancellationTokenSource();
    try {
      await profile.runHandler(new vscode.TestRunRequest(items, [], profile), cts.token);
    } finally {
      cts.dispose();
    }
  }

  async function handle(msg: PanelMessage): Promise<void> {
    switch (msg.type) {
      case 'toggleConfig':
        return deps.setProjectEnabled(msg.projectId, msg.enabled);
      case 'toggleTarget': {
        const current = new Set(store.effectiveTargets(msg.projectId));
        if (msg.enabled) current.add(msg.target);
        else current.delete(msg.target);
        if (current.size === 0) {
          void vscode.window.showWarningMessage('Keep at least one target selected.');
          return;
        }
        return store.setTargets(msg.projectId, [...current]);
      }
      case 'setSetting':
        // Workspace scope by default (FR-15 "one source of truth"); the settings UI offers user scope too.
        await vscode.workspace.getConfiguration().update(settingKey(msg.key), msg.value, vscode.ConfigurationTarget.Workspace);
        return;
      case 'setUpdateSnapshots':
        return store.setUpdateSnapshotsNextRun(msg.enabled);
      case 'runSetupConsumers':
        return runSetupConsumers(msg.projectId, msg.setupVariantId);
      case 'revealTest': {
        const item = findItemById(deps.controller, msg.variantId);
        if (item) await vscode.commands.executeCommand('vscode.revealTestInExplorer', item);
        return;
      }
      case 'command': {
        const map: Record<typeof msg.command, () => unknown> = {
          refreshTests: () => vscode.commands.executeCommand(COMMANDS.refreshTests),
          doctor: () => vscode.commands.executeCommand(COMMANDS.doctor),
          showStats: () => vscode.commands.executeCommand(COMMANDS.showStats),
          cleanOldRuns: () => vscode.commands.executeCommand(COMMANDS.cleanOldRuns),
          copyDiagnostics: () => vscode.commands.executeCommand(COMMANDS.copyDiagnostics),
          openSettings: () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${deps.extensionId}`),
          manageTrust: () => vscode.commands.executeCommand('workbench.trust.manage'),
          pinConfigs: () => deps.pinConfigs(),
          resetUsage: () => (deps.usageStore.resetSession(), deps.changed()),
          showInsights: () => vscode.commands.executeCommand(COMMANDS.showInsights),
          openReport: () => vscode.commands.executeCommand(COMMANDS.openReport),
          copyMcpConfig: () => vscode.commands.executeCommand(COMMANDS.copyMcpConfig),
        };
        await map[msg.command]();
        return;
      }
    }
  }

  return { state, handle };
}
