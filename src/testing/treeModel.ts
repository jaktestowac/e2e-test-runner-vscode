// Pure tree model: project › file › describe… › test › variant (target/agent). No vscode imports.
// A test with a single variant is shown as one leaf whose id IS the variant id, so results keep
// attaching to the same node if more targets appear later (PRD §6.2).
import { join } from 'node:path';
import { fileNodeId, suiteNodeId } from '../model/ids.ts';
import type { ProjectInfo, TestVariant } from '../model/types.ts';

export type NodeKind = 'project' | 'file' | 'suite' | 'test' | 'variant';

export interface NodeSpec {
  id: string;
  label: string;
  kind: NodeKind;
  /** Absolute file path for file/suite/test/variant nodes; config path for project nodes. */
  path?: string;
  /** Zero-based declaration position. */
  range?: { line: number; column: number };
  description?: string;
  tags: string[];
  /** Variant ids runnable under this node (for selection later). */
  variantIds: string[];
  /** Set on nodes that cannot be listed (project errors). */
  error?: string;
  children: NodeSpec[];
}

const variantLabel = (v: TestVariant): string => (v.agent === 'default' ? v.target : `${v.target} · ${v.agent}`);

function variantDescription(v: TestVariant, compact: boolean): string | undefined {
  const parts: string[] = [];
  if (compact) parts.push(variantLabel(v));
  if (v.kind === 'setup') parts.push('setup');
  if (v.disposition === 'skip') parts.push(v.reason ? `skipped: ${v.reason}` : 'skipped');
  if (v.disposition === 'filtered') parts.push(v.reason ? `filtered: ${v.reason}` : 'filtered');
  return parts.length ? parts.join(' · ') : undefined;
}

function withOptional(spec: NodeSpec, extra: { range?: NodeSpec['range'] | undefined; description?: string | undefined }): NodeSpec {
  if (extra.range) spec.range = extra.range;
  if (extra.description) spec.description = extra.description;
  return spec;
}

const rangeOf = (v: TestVariant): NodeSpec['range'] | undefined => v.source && { line: v.source.line, column: v.source.column };

/** Group key for "the same test" across targets/agents. */
const testKey = (v: TestVariant): string => JSON.stringify([v.file, v.titlePath]);

export function buildProjectTree(project: ProjectInfo, variants: readonly TestVariant[]): NodeSpec {
  const root: NodeSpec = { id: project.id, label: project.label, kind: 'project', path: project.configPath, tags: [], variantIds: [], children: [] };
  const files = new Map<string, NodeSpec>();
  const suites = new Map<string, NodeSpec>();
  const tests = new Map<string, TestVariant[]>();

  for (const v of variants) {
    const list = tests.get(testKey(v)) ?? [];
    list.push(v);
    tests.set(testKey(v), list);
  }

  for (const group of tests.values()) {
    const first = group[0]!;
    const abs = join(project.rootPath, first.file);
    let file = files.get(first.file);
    if (!file) {
      file = { id: fileNodeId(project.id, first.file), label: first.file, kind: 'file', path: abs, tags: [], variantIds: [], children: [] };
      files.set(first.file, file);
      root.children.push(file);
    }
    // describe containers
    let parent = file;
    for (let depth = 1; depth < first.titlePath.length; depth++) {
      const path = first.titlePath.slice(0, depth);
      const key = JSON.stringify([first.file, path]);
      let suite = suites.get(key);
      if (!suite) {
        suite = { id: suiteNodeId(project.id, first.file, path), label: path.at(-1)!, kind: 'suite', path: abs, tags: [], variantIds: [], children: [] };
        suites.set(key, suite);
        parent.children.push(suite);
      }
      parent = suite;
    }
    const title = first.titlePath.at(-1)!;
    const tags = [...new Set(group.flatMap((v) => v.tags))];
    if (group.length === 1) {
      parent.children.push(withOptional({ id: first.id, label: title, kind: 'variant', path: abs, tags, variantIds: [first.id], children: [] }, { range: rangeOf(first), description: variantDescription(first, true) }));
    } else {
      const testNode: NodeSpec = withOptional(
        { id: `${suiteNodeId(project.id, first.file, first.titlePath)}|t`, label: title, kind: 'test', path: abs, tags, variantIds: [], children: [] },
        { range: rangeOf(first), description: first.kind === 'setup' ? 'setup' : undefined },
      );
      for (const v of [...group].sort((a, b) => variantLabel(a).localeCompare(variantLabel(b)))) {
        testNode.children.push(withOptional({ id: v.id, label: variantLabel(v), kind: 'variant', path: abs, tags: [...v.tags], variantIds: [v.id], children: [] }, { range: rangeOf(v), description: variantDescription(v, false) }));
      }
      parent.children.push(testNode);
    }
  }

  // Roll runnable variant ids up to containers; sort files for a stable display.
  const rollUp = (n: NodeSpec): string[] => {
    if (n.kind === 'variant') return n.variantIds;
    n.variantIds = n.children.flatMap(rollUp);
    return n.variantIds;
  };
  root.children.sort((a, b) => a.label.localeCompare(b.label));
  rollUp(root);
  return root;
}

/** Adds `tag` to the variant nodes in `ids` and to their multi-target test nodes (FR-17 flaky tag). */
export function tagVariants(spec: NodeSpec, ids: ReadonlySet<string>, tag: string): boolean {
  if (spec.kind === 'variant') {
    const hit = ids.has(spec.id);
    if (hit && !spec.tags.includes(tag)) spec.tags.push(tag);
    return hit;
  }
  let any = false;
  for (const c of spec.children) any = tagVariants(c, ids, tag) || any;
  if (any && spec.kind === 'test' && !spec.tags.includes(tag)) spec.tags.push(tag);
  return any;
}

/** `description` is shown on the collapsed row; the message itself only shows when the row is expanded. */
export function errorProjectNode(project: ProjectInfo, message: string, description?: string): NodeSpec {
  return { id: project.id, label: project.label, kind: 'project', path: project.configPath, ...(description ? { description } : {}), tags: [], variantIds: [], error: message, children: [] };
}

/** Placeholder while the first listing of a project is running. */
export function pendingProjectNode(project: ProjectInfo): NodeSpec {
  return { id: project.id, label: project.label, kind: 'project', path: project.configPath, description: 'listing…', tags: [], variantIds: [], children: [] };
}
