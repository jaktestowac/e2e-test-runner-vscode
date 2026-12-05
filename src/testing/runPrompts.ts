// Modal confirmations a run may need (FR-04, FR-09, D4, D5). Each returns true to go ahead.
import { relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { isStrictlyInside } from '../model/paths.ts';
import { settingKey } from '../identity.ts';
import { setting } from '../settings.ts';
import type { CostEstimate } from '../history/insights.ts';
import { formatUsd } from '../stats/usageFormat.ts';

/** True when `path` is inside `root` and not under node_modules. */
export const insideProject = (root: string, path: string): boolean => isStrictlyInside(root, path) && !relative(root, path).split(sep).includes('node_modules');

/** FR-04: dirty files under the selected projects, per e2eRunner.saveBeforeRun. Returns false to cancel. */
export async function handleDirtyFiles(roots: readonly string[]): Promise<boolean> {
  const dirty = vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === 'file' && roots.some((r) => insideProject(r, d.uri.fsPath)));
  if (dirty.length === 0) return true;
  const mode = setting('saveBeforeRun');
  if (mode === 'never') return true;
  if (mode === 'always') {
    await Promise.all(dirty.map((d) => d.save()));
    return true;
  }
  const save = 'Save and Run';
  const saved = 'Run Saved Version';
  const always = 'Always Save';
  const names = dirty.slice(0, 5).map((d) => vscode.workspace.asRelativePath(d.uri)).join(', ');
  const choice = await vscode.window.showWarningMessage(
    `${dirty.length} unsaved file(s) affect this run: ${names}${dirty.length > 5 ? ', …' : ''}. e2e runs the files on disk.`,
    { modal: true },
    save,
    saved,
    always,
  );
  if (choice === always) await vscode.workspace.getConfiguration().update(settingKey('saveBeforeRun'), 'always', vscode.ConfigurationTarget.Global);
  if (choice === save || choice === always) {
    await Promise.all(dirty.map((d) => d.save()));
    return true;
  }
  return choice === saved;
}

/** FR-09: an explicitly clicked leaf on a disabled target; never switch targets silently. */
export async function confirmDisabledTargets(targets: readonly string[]): Promise<boolean> {
  const run = 'Run Anyway';
  const choice = await vscode.window.showInformationMessage(`Target "${targets.join(', ')}" is turned off in e2e: Select Targets.`, { modal: true }, run);
  return choice === run;
}

/** At most `max` lines, then a count of the rest. */
export function truncatedDetail(lines: readonly string[], max = 15): string {
  return lines.slice(0, max).join('\n') + (lines.length > max ? `\n… and ${lines.length - max} more` : '');
}

/** D4 tier 4: the selection can only run together with `lines.length` extra variants. */
export async function confirmWidening(lines: readonly string[]): Promise<boolean> {
  const go = `Run ${lines.length} Extra`;
  const choice = await vscode.window.showWarningMessage('e2e cannot run exactly this selection. Running it would also run:', { modal: true, detail: truncatedDetail(lines) }, go);
  return choice === go;
}

/** FR-18 budget guard: the estimate (highest known cost per test) is above e2eRunner.costBudgetPerRun. */
export async function confirmOverBudget(est: CostEstimate, budgetUsd: number, profileLabel: string): Promise<boolean> {
  const go = 'Run Anyway';
  const lines = [
    `${est.priced} test(s) cost up to ${formatUsd(est.knownUsd)} together in earlier runs (the highest cost of each).`,
    ...(est.unknown ? [`${est.unknown} test(s) called a model but e2e reported no cost: unknown, not counted.`] : []),
    ...(est.unseen ? [`${est.unseen} test(s) have no model usage on record.`] : []),
    `Budget: ${formatUsd(budgetUsd)} per run (e2eRunner.costBudgetPerRun).`,
  ];
  const choice = await vscode.window.showWarningMessage(`"${profileLabel}" may cost more than your budget.`, { modal: true, detail: lines.join('\n') }, go);
  return choice === go;
}

/** D5: a live (no replay cache) run of `count` tests above the confirmation threshold. */
export async function confirmLiveRun(count: number): Promise<boolean> {
  const go = 'Run Live';
  const choice = await vscode.window.showWarningMessage(
    `This will run ${count} tests with no replay cache. Tests that use agents may call a model, and calls may be billed.`,
    { modal: true },
    go,
  );
  return choice === go;
}
