// e2e: Show Test Statistics (PRD FR-13, D14): dry-run listing per project → output channel + files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { ProjectId, TestVariant } from '../model/types.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { computeStats, toMarkdown, toText, type ProjectStats } from '../stats/testStats.ts';
import type { StatsDocInput } from '../views/statsDoc.ts';

export interface StatsDeps {
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  /** Runs a fresh listing (dry run) and returns the project's state afterwards. */
  relist(projectId: ProjectId): Promise<{ variants: readonly TestVariant[]; error?: string; stale: boolean }>;
  /** Shows the statistics as a document view (VSF-052); absent = files and output channel only. */
  showDoc?(input: StatsDocInput): Promise<void>;
}

const stamp = (d: Date): string => d.toISOString().replace(/[-:]/g, '').replace(/\..+/, '');

export function createStatsCommand(deps: StatsDeps) {
  return async function showStats(): Promise<string[]> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Listing e2e tests runs project code (it imports test files). Trust this workspace to compute statistics.');
      return [];
    }
    const projects = deps.registry.all();
    if (projects.length === 0) {
      void vscode.window.showInformationMessage('No e2e config found in this workspace.');
      return [];
    }
    const now = new Date();
    const written: string[] = [];
    // files[i] belongs to all[i]: both are pushed together, once per listed project.
    const files: { markdown: string; json: string }[] = [];
    const failed: string[] = [];
    const all: ProjectStats[] = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'e2e: listing tests for statistics (dry run)…' }, async () => {
      for (const p of projects) {
        const state = await deps.relist(p.info.id);
        if (state.error && state.variants.length === 0) {
          deps.output.error(`statistics: ${p.info.label} could not be listed: ${state.error}`);
          failed.push(p.info.label);
          continue;
        }
        if (state.stale) deps.output.warn(`statistics: ${p.info.label} uses the last successful listing; the latest one failed: ${state.error}`);
        const stats = computeStats(p.info.label, state.variants);
        all.push(stats);
        const dir = join(p.info.rootPath, '.e2e', 'stats');
        mkdirSync(dir, { recursive: true });
        const base = join(dir, `test-stats-${stamp(now)}`);
        writeFileSync(`${base}.json`, JSON.stringify({ generatedAt: now.toISOString(), source: 'e2e list (dry run)', ...stats }, null, 2) + '\n');
        writeFileSync(`${base}.md`, toMarkdown([stats], now.toISOString()) + '\n');
        written.push(`${base}.json`, `${base}.md`);
        files.push({ markdown: `${base}.md`, json: `${base}.json` });
      }
    });
    if (all.length === 0) return written;
    deps.output.info(toText(all));
    for (const f of written) deps.output.info(`statistics written: ${f}`);
    // The view is an extra: the files and the output channel are the record, so a failure here is only logged.
    try {
      await deps.showDoc?.({ stats: all, generatedAt: now.toISOString(), files, failed });
    } catch (e) {
      deps.output.warn(`statistics view could not be shown: ${errorMessage(e)}`);
    }
    const open = 'Open Markdown';
    void vscode.window.showInformationMessage(`e2e: ${all.reduce((n, s) => n + s.tests, 0)} tests in ${all.length} project(s). Statistics written to .e2e/stats/.`, open).then(async (choice) => {
      const md = written.find((f) => f.endsWith('.md'));
      if (choice === open && md) await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(md));
    });
    return written;
  };
}
