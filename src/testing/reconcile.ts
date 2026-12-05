// Applies a NodeSpec tree onto live test items in place: keeps items whose id survives (so the
// user's selection and expansion stay), updates their fields, removes the rest (PRD §6.2).
// Generic over the parts of vscode.TestItem / TestItemCollection it needs, so it is unit-testable.
import type { NodeSpec } from './treeModel.ts';

export interface CollectionLike<T> {
  get(id: string): T | undefined;
  add(item: T): void;
  delete(id: string): void;
  forEach(cb: (item: T) => void): void;
}

export interface ItemLike<T> {
  readonly id: string;
  readonly children: CollectionLike<T>;
}

export interface ItemOps<T extends ItemLike<T>> {
  /** Creates an item for a spec (vscode: controller.createTestItem(id, label, uri)). */
  create(spec: NodeSpec): T;
  /** True when the item cannot be updated in place (vscode: its uri differs, since uri is read-only). */
  mustRecreate(item: T, spec: NodeSpec): boolean;
  /** Copies mutable fields (label, description, range, tags, error, sortText). */
  apply(item: T, spec: NodeSpec): void;
}

export function reconcile<T extends ItemLike<T>>(collection: CollectionLike<T>, specs: readonly NodeSpec[], ops: ItemOps<T>): void {
  const wanted = new Set(specs.map((s) => s.id));
  const stale: string[] = [];
  collection.forEach((item) => {
    if (!wanted.has(item.id)) stale.push(item.id);
  });
  for (const id of stale) collection.delete(id);

  for (const spec of specs) {
    let item = collection.get(spec.id);
    if (item && ops.mustRecreate(item, spec)) {
      collection.delete(spec.id);
      item = undefined;
    }
    if (!item) {
      item = ops.create(spec);
      collection.add(item);
    }
    ops.apply(item, spec);
    reconcile(item.children, spec.children, ops);
  }
}
