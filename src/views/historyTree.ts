// "e2e Run History" tree in the Testing sidebar (FR-16): recorded runs newest first; each run lists its
// failed, errored and flaky tests. Clicking a run opens its report; clicking a test reveals it.
import * as vscode from 'vscode';
import { COMMANDS } from '../identity.ts';
import { FAILING, summarize, type LedgerResult, type LedgerRun } from '../history/ledger.ts';
import type { LedgerStore } from '../history/ledgerStore.ts';
import { modelNames } from '../model/modelUsage.ts';
import { verdictSpan } from './doc.ts';

export const HISTORY_VIEW_ID = 'e2eRunner.historyView';

type Node = { kind: 'run'; run: LedgerRun } | { kind: 'test'; run: LedgerRun; variantId: string; result: LedgerResult };

const ago = (iso: string, now: number): string => {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};

// Built-in testing theme colours keep the icons consistent with the Test Explorer in every theme.
const icon = (id: string, color: string): vscode.ThemeIcon => new vscode.ThemeIcon(id, new vscode.ThemeColor(color));
const ICONS = {
  passed: () => icon('pass', 'testing.iconPassed'),
  failed: () => icon('error', 'testing.iconFailed'),
  flaky: () => icon('warning', 'editorWarning.foreground'),
  cancelled: () => icon('circle-slash', 'testing.iconSkipped'),
};

const problem = (r: LedgerResult): boolean => FAILING.has(r.verdict) || r.verdict === 'errored' || r.verdict === 'flaky' || r.verdict === 'unknown';

export class HistoryTreeProvider implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly ledger: LedgerStore;
  private readonly describe: (run: LedgerRun) => string;
  private readonly hasHtmlReport: (run: LedgerRun) => boolean;

  /** @param hasHtmlReport true when a run folder of the run still holds e2e's HTML report (shows its button) */
  constructor(ledger: LedgerStore, describe: (run: LedgerRun) => string, hasHtmlReport: (run: LedgerRun) => boolean = () => false) {
    this.ledger = ledger;
    this.describe = describe;
    this.hasHtmlReport = hasHtmlReport;
  }

  refresh(): void {
    this.emitter.fire(undefined);
  }

  dispose(): void {
    this.emitter.dispose();
  }

  getChildren(node?: Node): Node[] {
    if (!node) return [...this.ledger.runs()].reverse().map((run) => ({ kind: 'run', run }));
    if (node.kind === 'test') return [];
    return Object.entries(node.run.results)
      .filter(([, r]) => problem(r))
      .sort(([, a], [, b]) => a.label.localeCompare(b.label))
      .map(([variantId, result]) => ({ kind: 'test', run: node.run, variantId, result }));
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'test') {
      const item = new vscode.TreeItem(node.result.label, vscode.TreeItemCollapsibleState.None);
      item.description = verdictSpan(node.result.verdict).text;
      item.tooltip = `${node.result.label}\n${node.result.verdict}${node.result.file ? ` · ${node.result.file}` : ''}`;
      item.iconPath = node.result.verdict === 'flaky' ? ICONS.flaky() : ICONS.failed();
      item.contextValue = 'e2eRunTest';
      item.command = { command: COMMANDS.revealTest, title: 'Reveal in Test Explorer', arguments: [node.variantId] };
      return item;
    }
    const { run } = node;
    const s = summarize(run);
    const failing = s.failed + s.errored > 0;
    const hasProblems = Object.values(run.results).some(problem);
    const item = new vscode.TreeItem(`${run.projectLabel} · ${run.profileLabel}`, hasProblems ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = run.id;
    item.description = `${ago(run.at, Date.now())} · ${this.describe(run)}`;
    item.tooltip = `${run.projectLabel} · ${run.profileLabel}\n${new Date(run.at).toLocaleString()}\n${this.describe(run)}\n${s.total} test(s), ${run.folders.length} invocation(s)${run.usage?.models?.length ? `\nModels: ${modelNames(run.usage.models)}` : ''}`;
    item.iconPath = run.cancelled ? ICONS.cancelled() : failing ? ICONS.failed() : s.flaky ? ICONS.flaky() : ICONS.passed();
    // e2eRunHtml: the run folder holds e2e's HTML report, so the Open HTML Report button shows.
    item.contextValue = this.hasHtmlReport(run) ? 'e2eRunHtml' : 'e2eRun';
    item.accessibilityInformation = { label: `${run.projectLabel}, ${run.profileLabel}, ${failing ? 'failed' : 'passed'}, ${this.describe(run)}` };
    item.command = { command: COMMANDS.openReport, title: 'Open Run Report', arguments: [run.id] };
    return item;
  }
}
