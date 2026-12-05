// Continuous run (FR-12, extension-driven, owner decision): only the plain Run profile supports it.
// After the first run, a rerun follows each successful re-listing of an included project (so new or
// renamed tests are known first). Stopping continuous run (the token) also cancels a rerun in progress.
import * as vscode from 'vscode';
import { errorMessage } from '../model/errorMessage.ts';
import type { ProjectId } from '../model/types.ts';
import { ContinuousTrigger } from './continuous.ts';
import type { ItemIndex } from './intent.ts';

export type RunHandler = (request: vscode.TestRunRequest, token: vscode.CancellationToken) => Promise<void>;

export interface ContinuousRunDeps {
  output: vscode.LogOutputChannel;
  index(): ItemIndex;
  /** Fires with a project id after that project was listed successfully. */
  relisted: vscode.Event<ProjectId>;
  projectLabel(projectId: ProjectId): string;
}

export class ContinuousRuns implements vscode.Disposable {
  private readonly deps: ContinuousRunDeps;
  private readonly active = new Set<ContinuousTrigger>();
  private noticeShown = false;

  constructor(deps: ContinuousRunDeps) {
    this.deps = deps;
  }

  /** Runs the request once, then reruns it after each relevant re-listing until the token is cancelled. */
  async run(request: vscode.TestRunRequest, token: vscode.CancellationToken, profile: vscode.TestRunProfile, handler: RunHandler): Promise<void> {
    const { output } = this.deps;
    if (!this.noticeShown) {
      this.noticeShown = true;
      void vscode.window.showInformationMessage('e2e continuous run: the selected tests rerun after each relevant save. Tests that use agents may call a model when the replay cache misses.');
    }
    const include = request.include ? [...request.include] : undefined;
    const exclude = request.exclude ? [...request.exclude] : [];
    const index = this.deps.index();
    const projectsOf = new Set((include ?? []).map((i) => index.get(i.id)?.projectId).filter((p): p is string => !!p));
    const watches = (projectId: ProjectId): boolean => include === undefined || projectsOf.has(projectId);
    const once = (): Promise<void> => handler(new vscode.TestRunRequest(include, exclude, profile, false), token);
    await once();
    const trigger = new ContinuousTrigger(once, (e) => output.error(`continuous run failed: ${errorMessage(e)}`));
    const sub = this.deps.relisted((projectId) => {
      if (!watches(projectId)) return;
      output.info(`continuous run: ${this.deps.projectLabel(projectId)} changed, rerunning`);
      trigger.trigger();
    });
    this.active.add(trigger);
    try {
      await new Promise<void>((resolve) => {
        if (token.isCancellationRequested) return resolve();
        const cancelSub = token.onCancellationRequested(() => {
          cancelSub.dispose();
          resolve();
        });
      });
    } finally {
      sub.dispose();
      trigger.stop();
      this.active.delete(trigger);
    }
    output.info(`continuous run stopped after ${trigger.reruns} rerun(s)`);
  }

  dispose(): void {
    for (const t of this.active) t.stop();
    this.active.clear();
  }
}
