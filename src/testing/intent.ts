// Turns a native run request (included/excluded item ids) into per-project variant intent (FR-03, FR-09).
// No vscode imports.
import type { ProjectId, VariantId } from '../model/types.ts';
import type { NodeKind, NodeSpec } from './treeModel.ts';

export interface IndexEntry {
  projectId: ProjectId;
  kind: NodeKind;
  variantIds: readonly VariantId[];
}

export type ItemIndex = ReadonlyMap<string, IndexEntry>;

export function buildIndex(projects: readonly NodeSpec[]): Map<string, IndexEntry> {
  const index = new Map<string, IndexEntry>();
  const walk = (n: NodeSpec, projectId: ProjectId): void => {
    index.set(n.id, { projectId, kind: n.kind, variantIds: n.variantIds });
    for (const c of n.children) walk(c, projectId);
  };
  for (const p of projects) walk(p, p.id);
  return index;
}

export interface ProjectIntent {
  include: VariantId[];
  exclude: VariantId[];
  /** Variants the user clicked directly whose target is currently disabled. */
  explicitDisabled: VariantId[];
}

/**
 * @param include item ids, or undefined for "run all"
 * @param targetOf variant id → target name
 * @param enabledTargets project → enabled targets (undefined = all)
 */
export function expandIntent(
  include: readonly string[] | undefined,
  exclude: readonly string[],
  index: ItemIndex,
  targetOf: (variant: VariantId) => string | undefined,
  enabledTargets: (project: ProjectId) => readonly string[] | undefined,
): Map<ProjectId, ProjectIntent> {
  const out = new Map<ProjectId, ProjectIntent>();
  const intentFor = (p: ProjectId): ProjectIntent => {
    let i = out.get(p);
    if (!i) {
      i = { include: [], exclude: [], explicitDisabled: [] };
      out.set(p, i);
    }
    return i;
  };
  const roots = include ?? [...index].filter(([, e]) => e.kind === 'project').map(([id]) => id);
  for (const id of roots) {
    const entry = index.get(id);
    if (!entry) continue;
    const enabled = enabledTargets(entry.projectId);
    const intent = intentFor(entry.projectId);
    const explicitLeaf = include !== undefined && entry.kind === 'variant';
    for (const v of entry.variantIds) {
      const target = targetOf(v);
      const allowed = !enabled || (target !== undefined && enabled.includes(target));
      if (allowed) intent.include.push(v);
      else if (explicitLeaf) intent.explicitDisabled.push(v);
    }
  }
  for (const id of exclude) {
    const entry = index.get(id);
    if (entry) intentFor(entry.projectId).exclude.push(...entry.variantIds);
  }
  for (const [p, i] of out) {
    i.include = [...new Set(i.include)];
    i.exclude = [...new Set(i.exclude)];
    if (i.include.length === 0 && i.explicitDisabled.length === 0) out.delete(p);
  }
  return out;
}
