// e2e: Open HTML Report in Browser — opens `.e2e/index.html` (or `report.html`) of a project in the
// system browser. The report is e2e's own page (`@e2e-dev/html-reporter`), not the extension's
// Open Run Report view.
import * as vscode from 'vscode';
import { withHtmlReports, type HtmlReport } from '../artifacts/htmlReport.ts';
import { lastRunPage } from '../artifacts/rootReport.ts';
import type { LedgerRun } from '../history/ledger.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import { pickProjectRoot, registryRoots } from './pickProjectRoot.ts';
import { E2E_DOCS_URL } from './projectSetup.ts';

/** e2e's HTML report page (checked 2026-12-17: HTTP 200). */
export const HTML_REPORT_DOCS = `${E2E_DOCS_URL}/html-report`;

export interface ReportCommandDeps {
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  /** A recorded run by id (run history). */
  runOf?(runId: string): LedgerRun | undefined;
}

export function createReportCommands(deps: ReportCommandDeps) {
  /** Opens a report page in the system browser, or says why it cannot. */
  async function openInBrowser(path: string): Promise<void> {
    // In a remote window (SSH, WSL, container) the file is on the remote machine, but the browser
    // opens on this one: a file: link would open nothing or another file.
    if (vscode.env.remoteName) {
      deps.output.info(`HTML report (on the remote machine): ${path}`);
      void vscode.window.showInformationMessage(`The HTML report is on the remote machine: ${path}. Open it there; a local browser cannot read it.`);
      return;
    }
    deps.output.info(`opening HTML report ${path}`);
    const opened = await vscode.env.openExternal(vscode.Uri.file(path));
    if (!opened) void vscode.window.showWarningMessage(`Could not open ${path} in the browser.`);
  }

  /** The report is a page with script from the workspace; an untrusted workspace could plant one. */
  function trusted(): boolean {
    if (vscode.workspace.isTrusted) return true;
    void vscode.window.showWarningMessage('Opening the HTML report needs a trusted workspace.');
    return false;
  }

  /** Run history button: e2e's HTML report from the run's own folder. */
  async function openRunHtmlReport(runId: string | undefined): Promise<void> {
    if (!trusted()) return;
    const run = runId === undefined ? undefined : deps.runOf?.(runId);
    if (!run) {
      void vscode.window.showWarningMessage('That run is no longer in the run history.');
      return;
    }
    const root = deps.registry.get(run.projectId)?.info.rootPath;
    if (!root) {
      void vscode.window.showInformationMessage(`${run.projectLabel} is no longer an e2e project in this workspace, so its run folder cannot be found.`);
      return;
    }
    const page = lastRunPage(root, run.folders);
    if (!page) {
      void vscode.window.showInformationMessage('This run has no HTML report: its folder was removed (Clean Old Runs), or the config had no htmlReporter() when it ran.');
      return;
    }
    await openInBrowser(page.path);
  }

  async function openHtmlReport(): Promise<void> {
    if (!trusted()) return;
    const roots = registryRoots(deps.registry);
    if (roots.length === 0) {
      void vscode.window.showInformationMessage('No e2e project found in this workspace.');
      return;
    }
    const withReport = withHtmlReports(roots);
    if (withReport.length === 0) {
      const docs = 'HTML Report Docs';
      const answer = await vscode.window.showInformationMessage(
        'No HTML report in .e2e/ yet. Add htmlReporter() from @e2e-dev/html-reporter to the reporters in your e2e config, then run the tests.',
        docs,
      );
      if (answer === docs) await vscode.env.openExternal(vscode.Uri.parse(HTML_REPORT_DOCS));
      return;
    }
    const pick = await pickProjectRoot(withReport, 'e2e: Open HTML Report in Browser — project', (r) => reportAge(r.report));
    if (!pick) return;
    await openInBrowser(pick.report.path);
  }

  return { openHtmlReport, openRunHtmlReport };
}

function reportAge(report: HtmlReport): string {
  return `Report written ${new Date(report.mtimeMs).toLocaleString()}`;
}
