// Commands that choose what is tested: Select Configs (FR-15), Select Targets (FR-09) and Pin Configs.
// vscode glue over WorkspaceStore; the panel writes the same store.
import { relative } from 'node:path';
import * as vscode from 'vscode';
import { settingKey } from '../identity.ts';
import type { ProjectId } from '../model/types.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import type { WorkspaceStore } from '../testing/workspaceStore.ts';

export interface ConfigCommandDeps {
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  store: WorkspaceStore;
  /** Enables or disables a config (re-renders the tree and relists). */
  setProjectEnabled(projectId: ProjectId, enabled: boolean): Promise<void>;
}

export function createConfigCommands(deps: ConfigCommandDeps) {
  const { registry, store } = deps;

  async function selectConfigs(): Promise<void> {
    const all = registry.all();
    if (all.length === 0) {
      void vscode.window.showInformationMessage('No e2e config found in this workspace.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      all.map((p) => ({ label: p.info.label, description: p.folder.name, picked: store.isEnabled(p.info.id), id: p.info.id })),
      { canPickMany: true, title: 'e2e: Select Configs — enabled configs appear in the tree and in Run all' },
    );
    if (!picked) return;
    const on = new Set(picked.map((p) => p.id));
    for (const p of all) if (store.isEnabled(p.info.id) !== on.has(p.info.id)) await deps.setProjectEnabled(p.info.id, on.has(p.info.id));
  }

  async function selectTargets(): Promise<void> {
    const projects = registry.all().filter((p) => store.allTargets(p.info.id).length > 0);
    if (projects.length === 0) {
      void vscode.window.showInformationMessage('No listed e2e projects yet.');
      return;
    }
    const project =
      projects.length === 1 ? projects[0] : (await vscode.window.showQuickPick(projects.map((p) => ({ label: p.info.label, project: p })), { title: 'e2e: Select Targets — project' }))?.project;
    if (!project) return;
    const enabled = store.effectiveTargets(project.info.id);
    const picked = await vscode.window.showQuickPick(
      store.allTargets(project.info.id).map((t) => ({ label: t, picked: enabled.includes(t) })),
      { canPickMany: true, title: `e2e: Select Targets — ${project.info.label}`, placeHolder: 'Targets used when running containers (files, describes, projects)' },
    );
    if (!picked) return;
    if (picked.length === 0) {
      void vscode.window.showWarningMessage('Keep at least one target selected.');
      return;
    }
    await store.setTargets(project.info.id, picked.map((p) => p.label));
    deps.output.info(`targets for ${project.info.label}: ${picked.map((p) => p.label).join(', ')}`);
  }

  /** Writes the enabled configs to e2eRunner.configPaths in each workspace folder's settings. */
  async function pinConfigs(): Promise<void> {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const paths = registry
        .all()
        .filter((p) => store.isEnabled(p.info.id) && p.folder.uri.toString() === folder.uri.toString())
        .map((p) => relative(folder.uri.fsPath, p.info.configPath).split('\\').join('/'));
      await vscode.workspace.getConfiguration(undefined, folder.uri).update(settingKey('configPaths'), paths, vscode.ConfigurationTarget.WorkspaceFolder);
    }
    void vscode.window.showInformationMessage('Enabled e2e configs written to e2eRunner.configPaths (workspace folder settings).');
  }

  return { selectConfigs, selectTargets, pinConfigs };
}
