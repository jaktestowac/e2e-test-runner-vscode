// Where extension-owned run folders live and how they are named (PRD FR-07). No vscode imports.
//   <project root>/.e2e/vscode-runs/<YYYYMMDDTHHMMSS>-<6 hex>
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const RUNS_SEGMENTS = ['.e2e', 'vscode-runs'] as const;

/** A run id the extension creates (and the only kind Clean Old Runs deletes). */
export const RUN_ID = /^\d{8}T\d{6}-[0-9a-f]{6}$/;

export function newRunId(now: Date = new Date()): string {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '')}-${randomBytes(3).toString('hex')}`;
}

/** e2e's own output folder of a project (`.e2e`), where a command-line run writes its report. */
export const e2eRoot = (projectRoot: string): string => join(projectRoot, RUNS_SEGMENTS[0]);

/** Absolute folder that holds every run of a project. */
export const runsRoot = (projectRoot: string): string => join(projectRoot, ...RUNS_SEGMENTS);

/** Absolute folder of one run. */
export const runDir = (projectRoot: string, runId: string): string => join(runsRoot(projectRoot), runId);

/** Project-relative POSIX path of one run, as passed to `e2e run --output`. */
export const runOutputDir = (runId: string): string => [...RUNS_SEGMENTS, runId].join('/');
