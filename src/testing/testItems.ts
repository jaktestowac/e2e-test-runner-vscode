// Walks the controller's TestItem tree (vscode glue shared by the run handler, commands and extension).
import type * as vscode from 'vscode';

/** Every item under a collection, depth first. */
export function* walkItems(items: vscode.TestItemCollection): Generator<vscode.TestItem> {
  for (const [, item] of items) {
    yield item;
    yield* walkItems(item.children);
  }
}

export function itemsById(controller: vscode.TestController): Map<string, vscode.TestItem> {
  const map = new Map<string, vscode.TestItem>();
  for (const item of walkItems(controller.items)) map.set(item.id, item);
  return map;
}

export function findItem(controller: vscode.TestController, pred: (item: vscode.TestItem) => boolean): vscode.TestItem | undefined {
  for (const item of walkItems(controller.items)) if (pred(item)) return item;
  return undefined;
}

export const findItemById = (controller: vscode.TestController, id: string): vscode.TestItem | undefined => findItem(controller, (i) => i.id === id);
