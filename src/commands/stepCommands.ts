// e2e: Step Through Test (FR-11 step mode; SPIKE-08 command mode). One session at a time: e2e allows
// one stepped run per directory. vscode glue over the adapter's optional step support and the report mapper.
// Not registered at the moment (see extension.ts): kept until step mode works end to end.
import { join } from 'node:path';
import * as vscode from 'vscode';
import { newRunId, runOutputDir } from '../artifacts/runPaths.ts';
import { STEP_COMMANDS } from '../identity.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { variantId } from '../model/ids.ts';
import type { StepCommand, StepState } from '../model/step.ts';
import type { ProjectContext, TestVariant } from '../model/types.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import type { E2eAdapter, StepSupport } from '../runner/e2eAdapter.ts';
import type { ItemIndex } from '../testing/intent.ts';
import { mapRun, type MappedResult } from '../testing/resultMapper.ts';
import { planRun } from '../testing/selectionPlanner.ts';
import { findItemById } from '../testing/testItems.ts';
import { formatTestUsage } from '../stats/usageFormat.ts';

export interface StepDeps {
  controller: vscode.TestController;
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  index(): ItemIndex;
  variantsOf(projectId: string): readonly TestVariant[];
  /** Observer for tests (same as the run handler's). */
  onResult?(variantId: string, state: MappedResult['state']): void;
}

interface Session {
  item: vscode.TestItem;
  variant: TestVariant;
  context: ProjectContext;
  adapter: E2eAdapter;
  step: StepSupport;
  run: vscode.TestRun;
  outputDir: string;
  busy: boolean;
  state?: StepState;
}

const crlf = (s: string): string => s.replace(/\r?\n/g, '\r\n');

export function createStepCommands(deps: StepDeps) {
  let session: Session | undefined;
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = STEP_COMMANDS.stepMenu;
  const highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.findMatchForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });

  const setActive = (active: boolean): Thenable<unknown> => vscode.commands.executeCommand('setContext', 'e2eRunner.stepActive', active);

  async function pickVariant(item: vscode.TestItem): Promise<TestVariant | undefined> {
    const entry = deps.index().get(item.id);
    if (!entry || entry.kind === 'project' || entry.kind === 'file' || entry.kind === 'suite') {
      void vscode.window.showInformationMessage('Step mode runs one test: choose a test (or one of its targets), not a file or folder.');
      return undefined;
    }
    const variants = deps.variantsOf(entry.projectId).filter((v) => entry.variantIds.includes(v.id));
    if (variants.length <= 1) return variants[0];
    const pick = await vscode.window.showQuickPick(
      variants.map((v) => ({ label: v.target, description: v.agent === 'default' ? '' : v.agent, v })),
      { title: `e2e: Step Through "${variants[0]!.titlePath.at(-1)}" — which target?` },
    );
    return pick?.v;
  }

  async function show(s: Session, state: Extract<StepState, { kind: 'paused' }>): Promise<void> {
    const where = s.variant.file;
    const line = state.step?.line ?? (s.variant.source ? s.variant.source.line + 1 : undefined);
    const header = `Paused before step ${state.stepNumber} of "${state.testTitle}" [${state.target}]${state.step ? `: ${state.step.api} "${state.step.label}"` : ''}`;
    s.run.appendOutput(crlf(`${state.log.join('\n')}\n${header}\nScreen:\n  ${state.screen.join('\n  ')}\n`), undefined, s.item);
    deps.output.info(`${header}\n  screen: ${state.screen.join(' | ')}`);
    status.text = `$(debug-pause) e2e step ${state.stepNumber}: ${state.step?.api ?? 'paused'}`;
    status.tooltip = `${header}\nClick for Next / Run Rest / Stop`;
    status.show();
    if (line) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(join(s.context.rootPath, state.step?.file ?? where)));
      const editor = await vscode.window.showTextDocument(doc, { preserveFocus: true, preview: true });
      const range = new vscode.Range(line - 1, 0, line - 1, 0);
      editor.setDecorations(highlight, [range]);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    const next = 'Next';
    const rest = 'Run Rest';
    const stop = 'Stop';
    void vscode.window.showInformationMessage(`e2e: ${header}`, next, rest, stop).then((choice) => {
      if (session !== s || s.state !== state) return; // stale notification
      if (choice === next) void control('next');
      else if (choice === rest) void control('rest');
      else if (choice === stop) void control('stop');
    });
  }

  async function finish(s: Session, reason: string): Promise<void> {
    const outcome = await s.adapter.readReport(s.context, s.outputDir, false, null);
    const mapped = mapRun({
      planned: [s.variant.id],
      toVariant: (fid) => variantId(s.variant.projectId, fid),
      ...(outcome.report ? { report: outcome.report } : {}),
      ...(outcome.reportError ? { reportError: outcome.reportError } : {}),
      cancelled: false,
    });
    const r = mapped.byVariant.get(s.variant.id)!;
    for (const m of mapped.runMessages) s.run.appendOutput(crlf(`${m}\n`));
    if (r.note) s.run.appendOutput(crlf(`${s.item.label}: ${r.note}\n`), undefined, s.item);
    const usage = outcome.report?.results.find((x) => x.frameworkId === s.variant.frameworkId)?.usage;
    if (usage) s.run.appendOutput(crlf(`${s.item.label}: ${formatTestUsage(usage)}\n`), undefined, s.item);
    deps.onResult?.(s.item.id, r.state);
    if (r.state === 'passed') s.run.passed(s.item, r.durationMs);
    else if (r.state === 'failed') s.run.failed(s.item, r.expected !== undefined && r.actual !== undefined ? vscode.TestMessage.diff(r.message ?? 'Test failed', r.expected, r.actual) : new vscode.TestMessage(r.message ?? 'Test failed'), r.durationMs);
    else if (r.state === 'skipped') s.run.skipped(s.item);
    else s.run.errored(s.item, new vscode.TestMessage(r.message ?? 'The test could not run'), r.durationMs);
    s.run.end();
    deps.output.info(`step session ended (${reason}): ${r.state}`);
    end();
  }

  function end(): void {
    session = undefined;
    status.hide();
    for (const e of vscode.window.visibleTextEditors) e.setDecorations(highlight, []);
    void setActive(false);
  }

  async function apply(s: Session, state: StepState): Promise<void> {
    s.state = state;
    if (state.kind === 'paused') return show(s, state);
    if (state.kind === 'ended' || state.kind === 'no-run') {
      if (state.kind === 'ended') s.run.appendOutput(crlf(`${state.log.join('\n')}\n`), undefined, s.item);
      return finish(s, state.kind);
    }
    s.run.appendOutput(crlf(`${state.message}\n`));
    deps.onResult?.(s.item.id, 'errored');
    s.run.errored(s.item, new vscode.TestMessage(`Step mode failed: ${state.message}`));
    s.run.end();
    end();
  }

  async function start(item?: vscode.TestItem): Promise<void> {
    if (session) {
      void vscode.window.showWarningMessage('A step session is already active. Use e2e: Step Next / Run Rest / Stop first.');
      return;
    }
    if (!item) {
      void vscode.window.showInformationMessage('In the Testing view, open a test\'s context menu (right-click or Shift+F10) and choose "Step Through Test".');
      return;
    }
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Step mode runs project code. Trust this workspace first.');
      return;
    }
    const variant = await pickVariant(item);
    if (!variant) return;
    const resolution = await deps.registry.resolve(variant.projectId);
    if (!resolution?.ok) {
      void vscode.window.showWarningMessage('This project cannot be resolved; run "e2e: Check Project Environment".');
      return;
    }
    const { context, adapter } = resolution.project;
    const step = adapter.step;
    if (!step) {
      void vscode.window.showWarningMessage(`Step mode is not available for e2e ${context.e2eVersion}.`);
      return;
    }
    const signal = new AbortController().signal;
    const plan = await planRun({ variants: deps.variantsOf(variant.projectId), intent: { include: [variant.id], exclude: [] }, preflight: (s) => adapter.preflight(context, s, signal, 60_000) });
    if (plan.kind !== 'exact' || plan.invocations.length !== 1) {
      void vscode.window.showWarningMessage(plan.kind === 'empty' || plan.kind === 'blocked' ? plan.reason : 'e2e cannot select exactly this test for step mode.');
      return;
    }
    const leaf = itemFor(variant.id) ?? item;
    const run = deps.controller.createTestRun(new vscode.TestRunRequest([leaf]), 'e2e: Step Through Test', true);
    run.started(leaf);
    const s: Session = { item: leaf, variant, context, adapter, step, run, outputDir: runOutputDir(newRunId()), busy: true };
    session = s;
    void setActive(true);
    run.token.onCancellationRequested(() => void control('stop'));
    run.appendOutput(crlf(`Step mode: ${variant.file} › ${variant.titlePath.join(' › ')} [${variant.target}]${plan.dependencies.length ? ` (+${plan.dependencies.length} dependency)` : ''}\n`));
    try {
      const state = await step.start(context, plan.invocations[0]!.selection, s.outputDir, [], signal);
      s.busy = false;
      await apply(s, state);
    } catch (e) {
      s.busy = false;
      await apply(s, { kind: 'error', message: errorMessage(e), log: [] });
    }
  }

  async function control(command: StepCommand): Promise<void> {
    const s = session;
    if (!s) {
      void vscode.window.showInformationMessage('No active e2e step session.');
      return;
    }
    if (s.busy && command !== 'stop') return;
    s.busy = true;
    status.text = `$(loading~spin) e2e step: ${command}…`;
    try {
      const state = await s.step.control(s.context, command, new AbortController().signal);
      s.busy = false;
      if (session === s) await apply(s, state);
    } catch (e) {
      s.busy = false;
      if (session === s) await apply(s, { kind: 'error', message: errorMessage(e), log: [] });
    }
  }

  async function menu(): Promise<void> {
    if (!session) return;
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(debug-step-over) Next', description: 'run the held step', c: 'next' as const },
        { label: '$(debug-continue) Run Rest', description: 'run the rest without holding', c: 'rest' as const },
        { label: '$(debug-stop) Stop', description: 'interrupt the test', c: 'stop' as const },
      ],
      { title: 'e2e step session' },
    );
    if (pick) await control(pick.c);
  }

  const itemFor = (id: string): vscode.TestItem | undefined => findItemById(deps.controller, id);

  return {
    start,
    next: () => control('next'),
    rest: () => control('rest'),
    stop: () => control('stop'),
    menu,
    active: () => session !== undefined && session.state?.kind === 'paused' && !session.busy,
    dispose: () => {
      if (session) void control('stop');
      status.dispose();
      highlight.dispose();
    },
  };
}
