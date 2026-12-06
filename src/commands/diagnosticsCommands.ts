// e2e: Check Project Environment (doctor), Copy Diagnostics, Copy Equivalent CLI Command (PRD FR-10, §6.4).
import { homedir, arch, platform, release } from 'node:os';
import { relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { errorMessage } from '../model/errorMessage.ts';
import { setting } from '../settings.ts';
import type { ProjectId, TestVariant } from '../model/types.ts';
import { describeDiagnostic } from '../projects/diagnostics.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import type { ItemIndex } from '../testing/intent.ts';
import type { RunProfileProvider } from '../testing/profiles.ts';
import { selectionArgs } from '../model/selection.ts';
import { planRun } from '../testing/selectionPlanner.ts';
import { equivalentCommand } from '../runner/cliText.ts';
import { buildDiagnostics, type ProjectDiagnosticsInput } from './diagnosticsReport.ts';

export interface DiagnosticsDeps {
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  extensionVersion: string;
  index(): ItemIndex;
  variantsOf(projectId: ProjectId): readonly TestVariant[];
  projectState(projectId: ProjectId): { listed: number; stale: boolean; error?: string };
  lastStrategy(projectId: ProjectId): string | undefined;
}

const MARK: Record<string, string> = { pass: '✓', warn: '!', fail: '✗', skip: '–', unknown: '?' };

export function createDiagnosticsCommands(deps: DiagnosticsDeps) {
  async function doctor(): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('e2e doctor loads the project config, which runs project code. Trust this workspace first.');
      return;
    }
    const projects = deps.registry.all();
    if (projects.length === 0) {
      void vscode.window.showInformationMessage('No e2e config found in this workspace.');
      return;
    }
    deps.registry.resetNode();
    let problems = 0;
    const { output } = deps;
    output.show(true);
    for (const p of projects) {
      output.info(`── e2e doctor: ${p.info.label}`);
      const node = await deps.registry.resolvedNode();
      output.info(node ? `✓ pass · extension: Node ${node.version} at ${node.executable} (${node.source})` : '✗ fail · extension: no Node.js found');
      const resolution = await deps.registry.resolve(p.info.id);
      if (!resolution?.ok) {
        problems++;
        for (const d of resolution?.diagnostics ?? []) output.error(`✗ fail · extension: ${describeDiagnostic(d, ' → ')}`);
        continue;
      }
      const { context, adapter, diagnostics } = resolution.project;
      output.info(`✓ pass · extension: e2e ${context.e2eVersion} (adapter ${adapter.supports}) at ${context.cliEntry}`);
      for (const d of diagnostics) output.warn(`! warn · extension: ${d.message}`);
      try {
        const report = await adapter.doctor(context, new AbortController().signal, setting('discoveryTimeoutMs'));
        for (const c of report.checks) {
          const where = c.target ? ` [${c.target}]` : c.agent ? ` [${c.agent}]` : '';
          // Status as a word too, not only a symbol (NFR-06: screen readers, no symbol-only status).
          const line = `${MARK[c.status] ?? '?'} ${c.status} · ${c.id}${where}: ${c.code ? `${c.code}: ` : ''}${c.message}`;
          if (c.status === 'fail') output.error(line);
          else if (c.status === 'warn' || c.status === 'unknown') output.warn(line);
          else output.info(line);
        }
        if (!report.ok) problems++;
      } catch (e) {
        problems++;
        output.error(`✗ fail · e2e doctor could not run: ${errorMessage(e)}`);
      }
    }
    const show = 'Show Output';
    const choice = await (problems === 0
      ? vscode.window.showInformationMessage('e2e doctor: every project can run. Details in the e2e output.', show)
      : vscode.window.showWarningMessage(`e2e doctor: ${problems} project(s) have problems. See the e2e output for next steps.`, show));
    if (choice === show) output.show();
  }

  async function copyDiagnostics(): Promise<void> {
    const trusted = vscode.workspace.isTrusted;
    const node = trusted ? await deps.registry.resolvedNode() : undefined;
    const projects: ProjectDiagnosticsInput[] = [];
    for (const p of deps.registry.all()) {
      const state = deps.projectState(p.info.id);
      const entry: ProjectDiagnosticsInput = { label: p.info.label, listed: state.listed, stale: state.stale };
      if (state.error) entry.error = state.error;
      const strategy = deps.lastStrategy(p.info.id);
      if (strategy) entry.lastStrategy = strategy;
      if (node) entry.node = { version: node.version, source: node.source, executable: node.executable };
      if (trusted) {
        const r = await deps.registry.resolve(p.info.id);
        if (r?.ok) {
          entry.e2eVersion = r.project.context.e2eVersion;
          entry.adapter = r.project.adapter.supports;
        }
      }
      projects.push(entry);
    }
    const text = buildDiagnostics(
      {
        extensionVersion: deps.extensionVersion,
        vscodeVersion: vscode.version,
        platform: platform(),
        osRelease: release(),
        arch: arch(),
        trusted,
        concurrency: setting('concurrency'),
        projects,
      },
      homedir(),
      (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    );
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showInformationMessage('e2e diagnostics copied to the clipboard (paths redacted). Nothing was sent anywhere.');
  }

  async function copyCommand(item?: vscode.TestItem, profile?: RunProfileProvider): Promise<void> {
    if (!item) {
      void vscode.window.showInformationMessage('In the Testing view, select a test, file or project, open its context menu (right-click or Shift+F10) and choose "Copy Equivalent CLI Command".');
      return;
    }
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Working out the exact command runs e2e list, which loads project code. Trust this workspace first.');
      return;
    }
    const entry = deps.index().get(item.id);
    const project = entry && deps.registry.get(entry.projectId);
    const resolution = project && (await deps.registry.resolve(project.info.id));
    if (!entry || !project || !resolution?.ok) {
      void vscode.window.showWarningMessage('This project cannot be resolved; run "e2e: Check Project Environment".');
      return;
    }
    const { context, adapter } = resolution.project;
    const plan = await planRun({
      variants: deps.variantsOf(project.info.id),
      intent: { include: [...entry.variantIds], exclude: [] },
      preflight: (s) => adapter.preflight(context, s, new AbortController().signal, setting('discoveryTimeoutMs')),
    });
    if (plan.kind === 'empty' || plan.kind === 'blocked') {
      void vscode.window.showWarningMessage(plan.reason);
      return;
    }
    const note =
      plan.kind === 'widened'
        ? `e2e cannot select exactly this; this also runs ${plan.extra.length} other test(s)`
        : plan.invocations.length > 1
          ? `runs as ${plan.invocations.length} separate invocations`
          : undefined;
    const projectDir = relative(project.folder.uri.fsPath, context.rootPath).split(sep).join('/');
    const text = equivalentCommand({
      projectDir,
      config: relative(context.rootPath, context.configPath).split(sep).join('/'),
      invocations: plan.invocations.map((i) => selectionArgs(i.selection)),
      profileFlags: profile?.flags ?? [],
      platform: process.platform,
      ...(note ? { note } : {}),
    });
    await vscode.env.clipboard.writeText(text);
    deps.output.info(`copied CLI command:\n${text}`);
    void vscode.window.showInformationMessage(`Copied: ${text.split('\n').at(-1)}`);
  }

  return { doctor, copyDiagnostics, copyCommand };
}
