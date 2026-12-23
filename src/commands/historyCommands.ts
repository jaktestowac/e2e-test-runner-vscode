// Run history commands (FR-16..FR-19): Open Run Report, Compare Runs, Show Test Insights, Clear Run
// History, and the trace view. vscode glue over the run ledger, the pure Doc builders and DocPanels.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { ownedPath, locateEvidence } from '../artifacts/evidence.ts';
import { OUTPUT_LOG } from '../artifacts/outputLog.ts';
import { runDir, runOutputDir } from '../artifacts/runPaths.ts';
import { summarize, previousRun, runsOf, type LedgerRun } from '../history/ledger.ts';
import type { LedgerStore } from '../history/ledgerStore.ts';
import { variantId } from '../model/ids.ts';
import type { NormalizedResult, RunInfo } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { itemsById } from '../testing/testItems.ts';
import { formatMs, type ActionSpec } from '../views/doc.ts';
import type { DocPanels } from '../views/docPanel.ts';
import { buildCompareDoc, buildInsightsDoc, buildReportDoc } from '../views/historyDocs.ts';
import { buildModelsDoc } from '../views/modelsDoc.ts';
import { buildTraceDoc } from '../views/traceDoc.ts';

export interface HistoryCommandDeps {
  controller: vscode.TestController;
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  ledger: LedgerStore;
  docs: DocPanels;
}

const when = (iso: string): string => new Date(iso).toLocaleString();

/** One-line description of a run for pick lists and the history view. */
export function runDescription(run: LedgerRun): string {
  const s = summarize(run);
  const parts = [`✓${s.passed}`];
  if (s.failed) parts.push(`✗${s.failed}`);
  if (s.flaky) parts.push(`~${s.flaky}`);
  if (s.errored) parts.push(`!${s.errored}`);
  if (s.skipped) parts.push(`–${s.skipped}`);
  const cost = run.usage && (run.usage.modelCalls > 0 || run.usage.costUsd !== undefined) ? ` · ${formatUsd(run.usage.costUsd)}` : '';
  return `${parts.join(' ')} · ${formatMs(s.durationMs)}${cost}${run.cancelled ? ' · cancelled' : ''}`;
}

export function createHistoryCommands(deps: HistoryCommandDeps) {
  const { ledger, docs } = deps;
  const exists = (): ((id: VariantId) => boolean) => {
    const items = itemsById(deps.controller);
    return (id) => items.has(id);
  };

  async function pickRun(title: string, runs: readonly LedgerRun[]): Promise<LedgerRun | undefined> {
    if (runs.length === 0) {
      void vscode.window.showInformationMessage('No e2e runs recorded yet. Run tests from VS Code first.');
      return undefined;
    }
    const picks = [...runs].reverse().map((r) => ({ label: `${r.projectLabel} · ${r.profileLabel}`, description: when(r.at), detail: runDescription(r), run: r }));
    return (await vscode.window.showQuickPick(picks, { title, matchOnDescription: true }))?.run;
  }

  /** Results and traces from the run's report.json files (folders that still exist; trusted only). */
  async function details(run: LedgerRun) {
    const out = { results: new Map<VariantId, NormalizedResult>(), traces: new Map<VariantId, { path: string; resultsDir: string; projectRoot: string }>(), runDirs: [] as string[], outputLogs: [] as string[], info: [] as RunInfo[], note: undefined as string | undefined };
    const project = deps.registry.get(run.projectId);
    if (!project) {
      out.note = 'This project is no longer in the workspace; showing the stored summary only.';
      return out;
    }
    if (!vscode.workspace.isTrusted) {
      out.note = 'Restricted Mode: showing the stored summary only.';
      return out;
    }
    const resolution = await deps.registry.resolve(run.projectId);
    const root = project.info.rootPath;
    let missing = 0;
    for (const folder of run.folders) {
      const dir = runDir(root, folder);
      if (!existsSync(dir)) {
        missing++;
        continue;
      }
      out.runDirs.push(dir);
      const log = join(dir, OUTPUT_LOG);
      if (existsSync(log)) out.outputLogs.push(log);
      if (!resolution?.ok) continue;
      const read = await resolution.project.adapter.readReport(resolution.project.context, runOutputDir(folder), false, null);
      if (read.report?.info) out.info.push(read.report.info);
      for (const r of read.report?.results ?? []) {
        const id = variantId(run.projectId, r.frameworkId);
        if (!(id in run.results)) continue;
        out.results.set(id, r);
        const ev = locateEvidence(folder, dir, r.frameworkId, r.artifacts);
        if (ev.trace) out.traces.set(id, { path: ev.trace, resultsDir: join(dir, 'results'), projectRoot: root });
      }
    }
    if (missing) out.note = `${missing} of ${run.folders.length} run folder(s) were deleted (Clean Old Runs); messages and traces from them are not available.`;
    else if (!resolution?.ok) out.note = 'The project cannot be resolved right now; messages and traces are not available.';
    return out;
  }

  async function openReport(runId?: string): Promise<void> {
    const run = typeof runId === 'string' ? ledger.get(runId) : await pickRun('e2e: Open Run Report', ledger.runs());
    if (!run) {
      if (typeof runId === 'string') void vscode.window.showWarningMessage('That run is no longer in the run history.');
      return;
    }
    await docs.show(`report:${run.id}`, `e2e report · ${run.projectLabel}`, async () => {
      const current = ledger.get(run.id) ?? run;
      const d = await details(current);
      const prev = previousRun(ledger.runs(), current);
      const built = buildReportDoc({ run: current, ...(prev ? { previous: prev } : {}), details: d.results, info: d.info, ...(d.note ? { detailsNote: d.note } : {}), traces: d.traces, runDirs: d.runDirs, outputLogs: d.outputLogs, exists: exists() });
      return { built, imageRoots: [] };
    });
  }

  async function openCompare(baseId: string, headId: string): Promise<void> {
    const base = ledger.get(baseId);
    const head = ledger.get(headId);
    if (!base || !head) {
      void vscode.window.showWarningMessage('One of these runs is no longer in the run history.');
      return;
    }
    await docs.show(`compare:${base.id}:${head.id}`, `e2e compare · ${head.projectLabel}`, async () => ({ built: buildCompareDoc(base, head, exists()), imageRoots: [] }));
  }

  async function compareRuns(): Promise<void> {
    const head = await pickRun('e2e: Compare Runs — pick the newer run', ledger.runs());
    if (!head) return;
    const earlier = runsOf(ledger.runs(), head.projectId).filter((r) => r.at < head.at || (r.at === head.at && r.id < head.id));
    if (earlier.length === 0) {
      void vscode.window.showInformationMessage(`No earlier run of ${head.projectLabel} to compare with.`);
      return;
    }
    const base = await pickRun(`e2e: Compare Runs — compare ${when(head.at)} with`, earlier);
    if (base) await openCompare(base.id, head.id);
  }

  async function compareWithPrevious(runId?: string): Promise<void> {
    const run = typeof runId === 'string' ? ledger.get(runId) : ledger.runs().at(-1);
    if (!run) return;
    const prev = previousRun(ledger.runs(), run);
    if (!prev) {
      void vscode.window.showInformationMessage(`No earlier run of ${run.projectLabel} to compare with.`);
      return;
    }
    await openCompare(prev.id, run.id);
  }

  /** The project of a view over its stored runs: the one given, the only one, or the user's pick. */
  async function pickProject(projectId: string | undefined, title: string): Promise<{ id: string; label: string } | undefined> {
    const runs = ledger.runs();
    const projects = [...new Map(runs.map((r) => [r.projectId, r.projectLabel])).entries()];
    let id = typeof projectId === 'string' ? projectId : projects.length === 1 ? projects[0]![0] : undefined;
    if (!id) {
      if (projects.length === 0) {
        void vscode.window.showInformationMessage('No e2e runs recorded yet. Run tests from VS Code first.');
        return undefined;
      }
      id = (await vscode.window.showQuickPick(projects.map(([pid, label]) => ({ label, pid })), { title }))?.pid;
      if (!id) return undefined;
    }
    return { id, label: projects.find(([pid]) => pid === id)?.[1] ?? deps.registry.get(id)?.info.label ?? id };
  }

  async function showInsights(projectId?: string): Promise<void> {
    const p = await pickProject(projectId, 'e2e: Show Test Insights');
    if (p) await docs.show(`insights:${p.id}`, `e2e insights · ${p.label}`, async () => ({ built: buildInsightsDoc(p.label, runsOf(ledger.runs(), p.id), exists()), imageRoots: [] }));
  }

  /** Models used across the stored runs of a project (VSF-061). */
  async function showModels(projectId?: string): Promise<void> {
    const p = await pickProject(projectId, 'e2e: Show Model Summary');
    if (p) await docs.show(`models:${p.id}`, `e2e models · ${p.label}`, async () => ({ built: buildModelsDoc(p.label, runsOf(ledger.runs(), p.id), exists()), imageRoots: [] }));
  }

  async function clearHistory(): Promise<void> {
    const n = ledger.runs().length;
    if (n === 0) {
      void vscode.window.showInformationMessage('The run history is already empty.');
      return;
    }
    const go = 'Clear History';
    const choice = await vscode.window.showWarningMessage(`Forget ${n} recorded run(s)? Run folders on disk are not touched (use Clean Old Runs for those).`, { modal: true }, go);
    if (choice === go) await ledger.clear();
  }

  /** Trace view (FR-19). `resultsDir` bounds every file the trace may link or show. */
  async function openTraceView(path: string, resultsDir: string, projectRoot: string, title: string): Promise<void> {
    if (!ownedPath(resultsDir, path)) {
      void vscode.window.showWarningMessage('That trace is no longer available.');
      return;
    }
    await docs.show(`trace:${path}`, `e2e trace · ${title}`, async () => {
      const markdown = await readFile(path, 'utf8');
      return { built: buildTraceDoc({ markdown, tracePath: path, testDir: dirname(path), resultsDir, projectRoot, owned: ownedPath }), imageRoots: [resultsDir] };
    });
  }

  async function perform(action: ActionSpec): Promise<void> {
    switch (action.kind) {
      case 'reveal': {
        const item = itemsById(deps.controller).get(action.variantId);
        if (item) await vscode.commands.executeCommand('vscode.revealTestInExplorer', item);
        else void vscode.window.showInformationMessage('That test is no longer in the test tree.');
        return;
      }
      case 'source': {
        const item = itemsById(deps.controller).get(action.variantId);
        if (!item?.uri) {
          void vscode.window.showInformationMessage('No source location for that test.');
          return;
        }
        await vscode.window.showTextDocument(item.uri, item.range ? { selection: item.range } : {});
        return;
      }
      case 'openFile':
        if (!existsSync(action.path)) throw new Error('That file no longer exists.');
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(action.path));
        return;
      case 'openLine': {
        if (!existsSync(action.path)) throw new Error('That file no longer exists.');
        const pos = new vscode.Position(Math.max(0, action.line - 1), 0);
        await vscode.window.showTextDocument(vscode.Uri.file(action.path), { selection: new vscode.Range(pos, pos) });
        return;
      }
      case 'markdown':
        if (!existsSync(action.path)) throw new Error('That file no longer exists.');
        await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(action.path));
        return;
      case 'trace':
        return openTraceView(action.path, action.resultsDir, action.projectRoot, action.title);
      case 'report':
        return openReport(action.runId);
      case 'compare':
        return openCompare(action.baseId, action.headId);
      case 'revealFolder':
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(action.path));
        return;
    }
  }

  return { openReport, openCompare, compareRuns, compareWithPrevious, showInsights, showModels, clearHistory, openTraceView, perform };
}
