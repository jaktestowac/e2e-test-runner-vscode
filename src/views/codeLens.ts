// CodeLens above each e2e test (FR-20): Run · Debug · last result from the run ledger. Only for items
// with a source range whose parent has none (the test, not its target variants), so a test with several
// targets gets one row. e2eRunner.codeLens turns it off.
import * as vscode from 'vscode';
import { COMMANDS } from '../identity.ts';
import type { ItemIndex } from '../testing/intent.ts';
import { walkItems } from '../testing/testItems.ts';
import type { LatestResult } from '../history/ledger.ts';
import { lastResultText } from './lensText.ts';

export interface CodeLensDeps {
  controller: vscode.TestController;
  index(): ItemIndex;
  latest(): ReadonlyMap<string, LatestResult>;
  enabled(): boolean;
  /** False while discovery is not allowed (Restricted Mode): no Run/Debug lenses. */
  canRun(): boolean;
}

export class E2eCodeLensProvider implements vscode.CodeLensProvider {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly deps: CodeLensDeps;

  constructor(deps: CodeLensDeps) {
    this.deps = deps;
  }

  refresh(): void {
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!this.deps.enabled() || !this.deps.canRun()) return [];
    const uri = document.uri.toString();
    const lenses: vscode.CodeLens[] = [];
    const latest = this.deps.latest();
    const index = this.deps.index();
    for (const item of walkItems(this.deps.controller.items)) {
      if (!item.range || item.uri?.toString() !== uri || item.parent?.range) continue;
      const range = new vscode.Range(item.range.start.line, 0, item.range.start.line, 0);
      lenses.push(
        new vscode.CodeLens(range, { title: '$(play) Run', command: COMMANDS.runTest, arguments: [item.id, 'run'], tooltip: `Run ${item.label}` }),
        new vscode.CodeLens(range, { title: '$(debug-alt) Debug', command: COMMANDS.runTest, arguments: [item.id, 'debug'], tooltip: `Debug ${item.label}` }),
      );
      const variants = index.get(item.id)?.variantIds ?? [item.id];
      const last = lastResultText(variants.map((id) => latest.get(id)).filter((r): r is LatestResult => r !== undefined), Date.now());
      if (last) lenses.push(new vscode.CodeLens(range, { title: last.text, command: COMMANDS.openReport, arguments: [last.runId], tooltip: 'Open the report of that run' }));
    }
    return lenses;
  }
}
