// vscode glue for the project-root pick (Open HTML Report, Update e2e); the rule is chooseRoot.
import * as vscode from 'vscode';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import { chooseRoot, projectRoots, type ProjectRoot } from '../projects/projectRoots.ts';

export function registryRoots(registry: ProjectRegistry): ProjectRoot[] {
  return projectRoots(registry.all().map((p) => ({ rootPath: p.info.rootPath, folderName: p.folder.name, folderPath: p.folder.uri.fsPath })));
}

export function pickProjectRoot<T extends ProjectRoot>(roots: readonly T[], title: string, detail?: (root: T) => string | undefined): Promise<T | undefined> {
  return chooseRoot(roots, title, (items, options) => vscode.window.showQuickPick(items, options), detail);
}
