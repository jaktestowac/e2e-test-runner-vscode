// Picks e2e config files from candidate paths, following e2e's own rules (e2e 0.26 config.mdx):
// names e2e.config.{ts,mts,js,mjs}; in one directory TS wins over JS; two TS (or two JS) names in
// one directory is ambiguous. Dependency, build and output folders are excluded.
import { basename, dirname, sep } from 'node:path';
import { diag, type ProjectDiagnostic } from './diagnostics.ts';

export const CONFIG_NAMES = ['e2e.config.ts', 'e2e.config.mts', 'e2e.config.js', 'e2e.config.mjs'] as const;
export const CONFIG_GLOB = '**/e2e.config.{ts,mts,js,mjs}';
export const EXCLUDED_DIRS = ['node_modules', '.git', 'dist', 'build', 'out', '.e2e', '.vscode-test'] as const;

const isTs = (name: string): boolean => name.endsWith('.ts') || name.endsWith('.mts');

export interface ConfigCandidates {
  configs: string[];
  diagnostics: { configDir: string; diagnostic: ProjectDiagnostic }[];
}

export function isExcluded(path: string): boolean {
  const parts = path.split(/[\\/]/);
  return parts.some((p) => (EXCLUDED_DIRS as readonly string[]).includes(p));
}

/**
 * @param paths absolute config candidate paths (e.g. from workspace.findFiles)
 * @param canonical maps a path to its canonical form (realpath; case-folded on Windows) for de-duplication
 */
export function selectConfigs(paths: readonly string[], canonical: (p: string) => string = (p) => p): ConfigCandidates {
  const byDir = new Map<string, Map<string, string>>();
  for (const path of paths) {
    const name = basename(path);
    if (!(CONFIG_NAMES as readonly string[]).includes(name) || isExcluded(path)) continue;
    const key = canonical(dirname(path));
    const names = byDir.get(key) ?? new Map<string, string>();
    if (!names.has(name)) names.set(name, path);
    byDir.set(key, names);
  }
  const configs: string[] = [];
  const diagnostics: ConfigCandidates['diagnostics'] = [];
  for (const [dir, names] of [...byDir].sort(([a], [b]) => a.localeCompare(b))) {
    const ts = [...names.keys()].filter(isTs);
    const js = [...names.keys()].filter((n) => !isTs(n));
    const pick = ts.length > 0 ? ts : js;
    if (pick.length > 1) {
      diagnostics.push({
        configDir: dir,
        diagnostic: diag('error', 'CONFIG_AMBIGUOUS', `${dir}${sep} has more than one e2e config: ${pick.sort().join(', ')}`, 'Keep one config per directory, or list the one to use in e2eRunner.configPaths.'),
      });
      continue;
    }
    configs.push(names.get(pick[0]!)!);
  }
  return { configs, diagnostics };
}
