// vscode-specific glue: NodeSpec ⇄ vscode.TestItem.
import * as vscode from 'vscode';
import { reconcile, type ItemOps } from './reconcile.ts';
import type { NodeSpec } from './treeModel.ts';

const tagCache = new Map<string, vscode.TestTag>();
const tag = (id: string): vscode.TestTag => {
  let t = tagCache.get(id);
  if (!t) {
    t = new vscode.TestTag(id);
    tagCache.set(id, t);
  }
  return t;
};

const SORT_PREFIX: Record<NodeSpec['kind'], string> = { project: '0', file: '1', suite: '2', test: '2', variant: '2' };

export function itemOps(controller: vscode.TestController): ItemOps<vscode.TestItem> {
  return {
    create: (spec) => controller.createTestItem(spec.id, spec.label, spec.path ? vscode.Uri.file(spec.path) : undefined),
    mustRecreate: (item, spec) => (item.uri?.fsPath ?? undefined) !== (spec.path ? vscode.Uri.file(spec.path).fsPath : undefined),
    apply: (item, spec) => {
      item.label = spec.label;
      item.description = spec.description ?? '';
      item.range = spec.range ? new vscode.Range(spec.range.line, spec.range.column, spec.range.line, spec.range.column) : undefined;
      item.tags = spec.tags.map(tag);
      item.error = spec.error ?? undefined;
      // Declaration order inside a file; containers sort by label.
      item.sortText = spec.range ? `${SORT_PREFIX[spec.kind]}${String(spec.range.line).padStart(7, '0')}${String(spec.range.column).padStart(5, '0')}` : `${SORT_PREFIX[spec.kind]}${spec.label}`;
    },
  };
}

export function applyTree(controller: vscode.TestController, projects: readonly NodeSpec[]): void {
  reconcile(controller.items, projects, itemOps(controller));
}
