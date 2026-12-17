// Project roots (the folders holding e2e configs) for commands that act on a project folder rather
// than on one config: the HTML report and the e2e update. Several configs in one folder share one
// root, one `.e2e/` and one package.json, so they are listed once. Path identity is scan.ts's
// `canonical` (realpath, case-folded on Windows), the same rule project ids use.
import { basename, isAbsolute, relative } from 'node:path';
import { canonical } from './scan.ts';

export interface RootSource {
  rootPath: string;
  folderName: string;
  folderPath: string;
}

export interface ProjectRoot {
  rootPath: string;
  /** Workspace folder name, plus the path inside it when the root is a subfolder. */
  label: string;
}

export function projectRoots(sources: readonly RootSource[]): ProjectRoot[] {
  const seen = new Map<string, ProjectRoot>();
  for (const s of sources) {
    const k = canonical(s.rootPath);
    if (seen.has(k)) continue;
    const rel = relative(s.folderPath, s.rootPath);
    const outside = rel.startsWith('..') || isAbsolute(rel);
    const label = rel === '' ? s.folderName : outside ? basename(s.rootPath) : `${s.folderName}/${rel.split('\\').join('/')}`;
    seen.set(k, { rootPath: s.rootPath, label });
  }
  return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label) || a.rootPath.localeCompare(b.rootPath));
}

export interface RootPickItem<T> {
  label: string;
  description: string;
  detail?: string;
  root: T;
}

export type ShowRootPick<T> = (items: RootPickItem<T>[], options: { title: string; matchOnDescription: boolean }) => PromiseLike<RootPickItem<T> | undefined>;

/** No pick with zero or one root; otherwise a single-select pick (label, root path, optional detail). */
export async function chooseRoot<T extends ProjectRoot>(roots: readonly T[], title: string, show: ShowRootPick<T>, detail?: (root: T) => string | undefined): Promise<T | undefined> {
  if (roots.length <= 1) return roots[0];
  const items = roots.map((r): RootPickItem<T> => {
    const d = detail?.(r);
    return { label: r.label, description: r.rootPath, ...(d ? { detail: d } : {}), root: r };
  });
  return (await show(items, { title, matchOnDescription: true }))?.root;
}
