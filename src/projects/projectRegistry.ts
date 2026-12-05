// Finds e2e projects in the workspace and resolves their runtime. vscode-facing; logic lives in
// configDiscovery.ts and runtimeResolver.ts.
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import * as vscode from 'vscode';
import type { ProjectId, ProjectInfo } from '../model/types.ts';
import type { E2eAdapter } from '../runner/e2eAdapter.ts';
import { CONFIG_GLOB, EXCLUDED_DIRS } from './configDiscovery.ts';
import type { ProjectDiagnostic } from './diagnostics.ts';
import { LoginShellNodeResolver, PathNodeResolver, SettingNodeResolver, resolveNode, type ResolvedNode } from './nodeResolvers.ts';
import { resolveProject, type ProjectResolution } from './runtimeResolver.ts';
import { scanFolders } from './scan.ts';
import { setting } from '../settings.ts';

export interface RegisteredProject {
  info: ProjectInfo;
  folder: vscode.WorkspaceFolder;
}

export class ProjectRegistry {
  private projects = new Map<ProjectId, RegisteredProject>();
  private node: Promise<ResolvedNode | undefined> | undefined;
  private readonly adapters: readonly E2eAdapter[];
  private readonly log: (msg: string) => void;
  scanDiagnostics: { configDir: string; diagnostic: ProjectDiagnostic }[] = [];

  constructor(adapters: readonly E2eAdapter[], log: (msg: string) => void) {
    this.adapters = adapters;
    this.log = log;
  }

  all(): RegisteredProject[] {
    return [...this.projects.values()];
  }

  get(id: ProjectId): RegisteredProject | undefined {
    return this.projects.get(id);
  }

  /** Project whose root contains the path (longest root wins, for nested projects). */
  owning(path: string): RegisteredProject | undefined {
    let best: RegisteredProject | undefined;
    for (const p of this.projects.values()) {
      const rel = relative(p.info.rootPath, path);
      if (rel.startsWith('..') || isAbsolute(rel)) continue;
      if (!best || p.info.rootPath.length > best.info.rootPath.length) best = p;
    }
    return best;
  }

  /** Re-reads config locations. Reading file names runs no project code, so it is fine when untrusted. */
  async scan(): Promise<{ added: ProjectId[]; removed: ProjectId[] }> {
    const next = new Map<ProjectId, RegisteredProject>();
    // Multi-root labels count every folder, as before (non-file folders included).
    const all = vscode.workspace.workspaceFolders ?? [];
    const folders = all.filter((f) => f.uri.scheme === 'file');
    const byPath = new Map(folders.map((f) => [f.uri.fsPath, f]));
    const exclude = `**/{${EXCLUDED_DIRS.join(',')}}/**`;
    const scanned = await scanFolders(
      folders.map((f) => ({ path: f.uri.fsPath, name: f.name, configPaths: setting('configPaths', f.uri) })),
      async (f) => (await vscode.workspace.findFiles(new vscode.RelativePattern(byPath.get(f.path)!, CONFIG_GLOB), exclude)).map((u) => u.fsPath),
      all.length > 1,
    );
    this.scanDiagnostics = scanned.diagnostics;
    for (const p of scanned.projects) next.set(p.info.id, { info: p.info, folder: byPath.get(p.folderPath)! });
    const added = [...next.keys()].filter((id) => !this.projects.has(id));
    const removed = [...this.projects.keys()].filter((id) => !next.has(id));
    this.projects = next;
    return { added, removed };
  }

  /** The resolved Node (runs the login-shell probe once). Trusted workspaces only. */
  resolvedNode(): Promise<ResolvedNode | undefined> {
    this.node ??= this.resolveNodeOnce();
    return this.node;
  }

  /** Clears the cached Node resolution (doctor, settings change). */
  resetNode(): void {
    this.node = undefined;
  }

  /** Resolves a project's runtime. Must only be called when the workspace is trusted (runs a login shell). */
  async resolve(id: ProjectId): Promise<ProjectResolution | undefined> {
    const p = this.projects.get(id);
    if (!p) return undefined;
    this.node ??= this.resolveNodeOnce();
    return resolveProject(
      p.info.configPath,
      p.folder.uri.fsPath,
      {
        fs: { readFile: (path) => readFile(path, 'utf8').catch(() => undefined) },
        node: () => this.node!,
        adapters: this.adapters,
      },
      p.info.id,
    );
  }

  private async resolveNodeOnce(): Promise<ResolvedNode | undefined> {
    const found = await resolveNode([new SettingNodeResolver(setting('nodePath')), new LoginShellNodeResolver(), new PathNodeResolver()], this.log);
    this.log(found ? `using Node ${found.version} at ${found.executable} (${found.source})` : 'no Node.js executable found');
    return found;
  }
}
