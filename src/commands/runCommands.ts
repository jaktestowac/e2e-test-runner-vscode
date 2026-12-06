// Commands around runs: Rerun Last, Rerun Failed, Open Test Trace, Clean Old Runs, and the one-time
// .gitignore notice (PRD FR-07, FR-08). vscode glue over runHistory / evidence / cleanup.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { runProcess } from '../runner/processSupervisor.ts';
import { setting } from '../settings.ts';
import type { VariantId } from '../model/types.ts';
import { folderSize, removeOwnedRun } from '../artifacts/cleanup.ts';
import { hasEvidence, locateEvidenceItems, ownedPath, type Evidence } from '../artifacts/evidence.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { evidencePicks, type EvidenceItem, type EvidenceOpenHost, type EvidencePick } from '../artifacts/evidenceHandlers/registry.ts';
import type { HistoryStore } from '../testing/historyStore.ts';
import type { ItemIndex } from '../testing/intent.ts';
import { failedSelection, lastSelection, planCleanup, type OwnedRun, type RerunSelection } from '../testing/runHistory.ts';
import type { RunQueue } from '../testing/runQueue.ts';
import { itemsById } from '../testing/testItems.ts';

export interface RunCommandDeps {
  controller: vscode.TestController;
  output: vscode.LogOutputChannel;
  history: HistoryStore;
  profiles: ReadonlyMap<string, vscode.TestRunProfile>;
  index(): ItemIndex;
  queue: RunQueue;
  /** Trace view (FR-19); without it the trace opens in Markdown preview. */
  openTraceView?(path: string, resultsDir: string, projectRoot: string, title: string): Promise<void>;
}


export function createRunCommands(deps: RunCommandDeps) {
  async function rerun(kind: 'last' | 'failed'): Promise<void> {
    const record = deps.history.lastRun();
    if (!record) {
      void vscode.window.showInformationMessage('No e2e run yet in this workspace.');
      return;
    }
    const items = itemsById(deps.controller);
    const exists = (id: VariantId): boolean => items.has(id);
    const sel: RerunSelection = kind === 'last' ? lastSelection(record, exists) : failedSelection(record, exists);
    const ids = [...sel.byProject.values()].flat();
    if (kind === 'failed' && ids.length === 0 && sel.unresolved.length === 0) {
      const errored = sel.errored.length ? ` ${sel.errored.length} test(s) could not run (errors); run them explicitly.` : '';
      void vscode.window.showInformationMessage(`No failed tests in the last run.${errored}`);
      return;
    }
    if (sel.unresolved.length > 0) {
      if (ids.length === 0) {
        void vscode.window.showWarningMessage(`The ${sel.unresolved.length} test(s) from the last run no longer exist (renamed, deleted or the config changed).`);
        return;
      }
      const go = 'Run the Rest';
      const choice = await vscode.window.showWarningMessage(`${sel.unresolved.length} test(s) from the last run no longer exist (renamed, deleted or the config changed). Run the other ${ids.length}?`, { modal: true }, go);
      if (choice !== go) return;
    }
    const profile = deps.profiles.get(record.profileId) ?? deps.profiles.get('run')!;
    const include = ids.map((id) => items.get(id)).filter((i): i is vscode.TestItem => !!i);
    const exclude =
      kind === 'last'
        ? Object.values(record.projects)
            .flatMap((p) => p.exclude)
            .map((id) => items.get(id))
            .filter((i): i is vscode.TestItem => !!i)
        : [];
    deps.output.info(`rerun ${kind}: ${include.length} test(s) with profile "${profile.label}"`);
    const cts = new vscode.CancellationTokenSource();
    try {
      await profile.runHandler(new vscode.TestRunRequest(include, exclude, profile), cts.token);
    } finally {
      cts.dispose();
    }
  }

  async function openTrace(item?: vscode.TestItem): Promise<void> {
    const index = deps.index();
    const record = deps.history.lastRun();
    const variantIds = item ? [...(index.get(item.id)?.variantIds ?? [])] : Object.entries(record?.results ?? {}).filter(([, s]) => s !== 'passed').map(([id]) => id);
    const found: { id: VariantId; evidence: Evidence; items: EvidenceItem[]; outputDir: string }[] = [];
    for (const id of variantIds) {
      const rec = deps.history.evidence(id);
      if (!rec) continue;
      const { evidence, items } = locateEvidenceItems(rec.runId, rec.outputDir, rec.frameworkId, rec.artifacts, { log: (m) => deps.output.info(m) });
      if (hasEvidence(evidence)) found.push({ id, evidence, items, outputDir: rec.outputDir });
    }
    if (found.length === 0) {
      const anyRecord = variantIds.some((id) => deps.history.evidence(id));
      void vscode.window.showInformationMessage(
        anyRecord
          ? 'The evidence for this test is gone (its run folder was deleted or cleaned).'
          : 'No evidence yet: run the test from VS Code first. e2e keeps a trace for failed tests by default (trace: retain-on-failure).',
      );
      return;
    }
    const items = itemsById(deps.controller);
    const label = (id: VariantId): string => {
      const i = items.get(id);
      return i ? `${i.parent?.label ? `${i.parent.label} › ` : ''}${i.label}` : id;
    };
    // Labels, order and opening come from the EvidenceHandler registry (PRD §9.6).
    const picks: (vscode.QuickPickItem & EvidencePick & { outputDir: string; title: string })[] = [];
    for (const { id, evidence, items: evItems, outputDir } of found) {
      for (const p of evidencePicks(evItems, label(id), evidence.runId)) picks.push({ ...p, outputDir, title: label(id) });
    }
    if (picks.length === 0) {
      void vscode.window.showInformationMessage('This test has no evidence that VS Code can open (only files no evidence handler recognises).');
      return;
    }
    const pick = picks.length === 1 || (picks[0]?.handler.bucket === 'trace' && found.length === 1 && item) ? picks[0] : await vscode.window.showQuickPick(picks, { title: 'e2e: Open Test Evidence' });
    if (!pick) return;
    if (!existsSync(pick.path)) {
      void vscode.window.showWarningMessage('That file no longer exists.');
      return;
    }
    // Checked again at open time: the file may have been swapped while the quick pick was open.
    if (!ownedPath(join(pick.outputDir, 'results'), pick.path)) {
      void vscode.window.showWarningMessage('That file is no longer inside the run folder; not opened.');
      return;
    }
    const host: EvidenceOpenHost = {
      openFile: async (path) => void (await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path))),
      openTrace: async (path) => {
        // Run folder = <project>/.e2e/vscode-runs/<runId> (runPaths.ts).
        if (deps.openTraceView) await deps.openTraceView(path, join(pick.outputDir, 'results'), join(pick.outputDir, '..', '..', '..'), pick.title);
        else await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(path));
      },
    };
    try {
      await pick.handler.open(pick.path, host);
    } catch (e) {
      deps.output.info(`evidence handler "${pick.handler.id}" could not open ${pick.path}: ${errorMessage(e)}`);
      void vscode.window.showWarningMessage(`Could not open the ${pick.handler.pick?.noun.toLowerCase() ?? 'file'}: ${errorMessage(e)}`);
    }
  }

  async function cleanOldRuns(): Promise<void> {
    if (deps.queue.size > 0) {
      void vscode.window.showInformationMessage('A run is in progress; clean old runs after it finishes.');
      return;
    }
    const keep = setting('artifactRetentionRuns');
    const owned = deps.history.ownedRuns().filter((r) => existsSync(r.dir));
    const gone = deps.history.ownedRuns().filter((r) => !existsSync(r.dir));
    if (gone.length) await deps.history.forgetOwnedRuns(new Set(gone.map((r) => r.runId)));
    const plan: OwnedRun[] = planCleanup(owned, keep, new Set());
    if (plan.length === 0) {
      void vscode.window.showInformationMessage(`Nothing to clean: each project has at most ${keep} run folder(s) created by this extension.`);
      return;
    }
    const mb = (plan.reduce((n, r) => n + folderSize(r.dir), 0) / 1024 / 1024).toFixed(1);
    const go = `Delete ${plan.length} Folder(s)`;
    const detail = plan
      .slice(0, 12)
      .map((r) => vscode.workspace.asRelativePath(r.dir))
      .join('\n');
    const choice = await vscode.window.showWarningMessage(
      `Delete ${plan.length} old run folder(s) (${mb} MB) created by this extension? The newest ${keep} per project are kept.`,
      { modal: true, detail: detail + (plan.length > 12 ? `\n… and ${plan.length - 12} more` : '') },
      go,
    );
    if (choice !== go) return;
    const removed = new Set<string>();
    for (const r of plan) {
      const res = removeOwnedRun(r.projectRoot, r.dir);
      if (res.removed) removed.add(r.runId);
      else deps.output.warn(`kept ${r.dir}: ${res.reason}`);
    }
    await deps.history.forgetOwnedRuns(removed);
    deps.output.info(`cleaned ${removed.size} run folder(s)`);
  }

  /** One-time per project: tell the user if run output is not ignored by git. Never edits .gitignore. */
  async function gitignoreNotice(run: OwnedRun): Promise<void> {
    if (deps.history.ignoreNoticeShown(run.projectRoot)) return;
    // Asynchronous with a timeout: a slow or hung git never blocks the extension host.
    const r = await runProcess({ executable: 'git', args: ['check-ignore', '-q', '.e2e/vscode-runs/x'], cwd: run.projectRoot, env: process.env }, { timeoutMs: 5_000 })
      .then((p) => ({ status: p.timedOut ? null : p.exitCode }))
      .catch(() => ({ status: null }));
    if (r.status !== 1) {
      // 0 = ignored, 128 = not a git repo, null = git missing: nothing to say.
      if (r.status === 0) await deps.history.markIgnoreNoticeShown(run.projectRoot);
      return;
    }
    await deps.history.markIgnoreNoticeShown(run.projectRoot);
    const copy = 'Copy Ignore Line';
    const choice = await vscode.window.showInformationMessage('e2e run output in .e2e/ is not ignored by git. Add ".e2e/" to your .gitignore to keep it out of commits.', copy);
    if (choice === copy) await vscode.env.clipboard.writeText('.e2e/\n');
  }

  return { rerunLast: () => rerun('last'), rerunFailed: () => rerun('failed'), openTrace, cleanOldRuns, gitignoreNotice };
}
