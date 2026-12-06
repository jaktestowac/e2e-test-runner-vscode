// File ledger (ADR 0002, decision 6): every run writes `run.json` (a LedgerRun) into its first run
// folder, so a run made by the agent server reaches the extension's history, and the agent server can
// read runs made in VS Code. The extension's workspace-state ledger stays its index. No vscode imports.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_ID, runDir, runsRoot } from '../artifacts/runPaths.ts';
import type { ProjectId } from '../model/types.ts';
import { readLedgerRun, type LedgerRun } from './ledger.ts';

export const RUN_FILE = 'run.json';

export const runFilePath = (projectRoot: string, runId: string): string => join(runDir(projectRoot, runId), RUN_FILE);

/** Writes the run's file (replace via rename, so a reader never sees half a file). */
export function writeRunFile(projectRoot: string, run: LedgerRun): void {
  // A run cancelled before e2e created its output folder still gets its run.json.
  mkdirSync(runDir(projectRoot, run.id), { recursive: true });
  const path = runFilePath(projectRoot, run.id);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(run, null, 2) + '\n');
  renameSync(tmp, path);
}

/** One run file, validated; undefined when missing, malformed or of another project. */
export function readRunFile(projectRoot: string, runId: string, projectId: ProjectId): LedgerRun | undefined {
  try {
    const run = readLedgerRun(JSON.parse(readFileSync(runFilePath(projectRoot, runId), 'utf8')));
    if (!run || run.projectId !== projectId || run.id !== runId) return undefined;
    // Project data: folder ids are later joined to paths, so they must be run ids of this run.
    if (!run.folders.every((f) => RUN_ID.test(f)) || !Object.values(run.results).every((r) => run.folders.includes(r.folder))) return undefined;
    return run;
  } catch {
    return undefined;
  }
}

/** Every valid run file of a project, oldest first. Folders not named like a run id are ignored. */
export function readRunFiles(projectRoot: string, projectId: ProjectId): LedgerRun[] {
  const root = runsRoot(projectRoot);
  if (!existsSync(root)) return [];
  const runs: LedgerRun[] = [];
  for (const name of readdirSync(root)) {
    if (!RUN_ID.test(name)) continue;
    const run = readRunFile(projectRoot, name, projectId);
    if (run) runs.push(run);
  }
  return runs.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/**
 * The newest valid run file of a project, parsing only as many files as needed: run ids start with
 * their start time, so the folders are tried newest name first (VSF-027, resources/list).
 */
export function latestRunFile(projectRoot: string, projectId: ProjectId): LedgerRun | undefined {
  const root = runsRoot(projectRoot);
  if (!existsSync(root)) return undefined;
  const names = readdirSync(root)
    .filter((n) => RUN_ID.test(n))
    .sort()
    .reverse();
  for (const name of names) {
    const run = readRunFile(projectRoot, name, projectId);
    if (run) return run;
  }
  return undefined;
}

/**
 * Runs the extension should add to its ledger: agent runs it does not have, newer than the
 * project's last "clear history" (so cleared history does not come back from the files).
 */
export function importableRuns(known: readonly LedgerRun[], files: readonly LedgerRun[], clearedAt: string | undefined): LedgerRun[] {
  const ids = new Set(known.map((r) => r.id));
  return files.filter((r) => r.source === 'agent' && !ids.has(r.id) && (clearedAt === undefined || r.at > clearedAt));
}
