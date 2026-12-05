// Turns a config path into a runnable ProjectContext, or into diagnostics explaining why not.
import { dirname } from 'node:path';
import { projectId } from '../model/ids.ts';
import type { ProjectContext } from '../model/types.ts';
import type { E2eAdapter } from '../runner/e2eAdapter.ts';
import { diag, type ProjectDiagnostic } from './diagnostics.ts';
import type { ResolvedNode } from './nodeResolvers.ts';
import { findE2ePackage, type FileReader } from './packageResolver.ts';
import { satisfies } from './semver.ts';
import { checkVersion } from './versionSupport.ts';

export interface ResolvedProject {
  context: ProjectContext;
  adapter: E2eAdapter;
  diagnostics: ProjectDiagnostic[];
}

export type ProjectResolution = { ok: true; project: ResolvedProject } | { ok: false; configPath: string; rootPath: string; diagnostics: ProjectDiagnostic[] };

export interface RuntimeDeps {
  fs: FileReader;
  /** Resolved once per workspace and cached by the caller. */
  node: () => Promise<ResolvedNode | undefined>;
  adapters: readonly E2eAdapter[];
}

/**
 * @param id the project's identity; the registry passes its own so tree, listing and results all agree.
 */
export async function resolveProject(configPath: string, workspaceRoot: string, deps: RuntimeDeps, id: string = projectId(dirname(configPath), configPath)): Promise<ProjectResolution> {
  const rootPath = dirname(configPath);
  const fail = (...diagnostics: ProjectDiagnostic[]): ProjectResolution => ({ ok: false, configPath, rootPath, diagnostics });

  const pkg = await findE2ePackage(rootPath, workspaceRoot, deps.fs);
  if (!pkg) return fail(diag('error', 'E2E_NOT_INSTALLED', 'The e2e package is not installed for this project.', 'Install project dependencies (for example: npm install). The extension never installs packages itself.'));

  const verdict = checkVersion(pkg.version, deps.adapters);
  if (verdict.kind === 'blocked') return fail(verdict.diagnostic);

  const node = await deps.node();
  if (!node) return fail(diag('error', 'NODE_NOT_FOUND', 'No Node.js executable was found.', 'Install Node.js, or set e2eRunner.nodePath to a Node executable.'));
  if (pkg.enginesNode && !satisfies(node.version, pkg.enginesNode)) {
    return fail(diag('error', 'NODE_VERSION_UNSUPPORTED', `Node ${node.version} (from ${node.source}) does not satisfy e2e ${pkg.version}'s requirement ${pkg.enginesNode}.`, 'Switch to a matching Node version, or set e2eRunner.nodePath.'));
  }

  const diagnostics: ProjectDiagnostic[] = verdict.kind === 'newer' ? [verdict.diagnostic] : [];
  return {
    ok: true,
    project: {
      adapter: verdict.adapter,
      diagnostics,
      context: { id, rootPath, configPath, e2eVersion: pkg.version, cliEntry: pkg.cliEntry, nodeExecutable: node.executable },
    },
  };
}
