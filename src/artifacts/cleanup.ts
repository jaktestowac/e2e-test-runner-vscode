// Deletes one extension-owned run folder, and nothing else (PRD FR-07; user decision: never
// automatically, only from "e2e: Clean Old Runs" after confirmation). No vscode imports.
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { RUN_ID, runsRoot } from './runPaths.ts';

/** Why a folder must not be deleted, or undefined when it is safe. */
export function refuseReason(projectRoot: string, dir: string): string | undefined {
  const root = resolve(projectRoot);
  const target = resolve(dir);
  if (dirname(target) !== runsRoot(root)) return 'not directly inside .e2e/vscode-runs';
  if (!RUN_ID.test(basename(target))) return 'not a run id the extension creates';
  if (!existsSync(target)) return 'already gone';
  const st = lstatSync(target);
  if (st.isSymbolicLink()) return 'is a symlink';
  if (!st.isDirectory()) return 'not a directory';
  return undefined;
}

export function removeOwnedRun(projectRoot: string, dir: string): { removed: boolean; reason?: string } {
  const reason = refuseReason(projectRoot, dir);
  if (reason) return { removed: false, reason };
  rmSync(resolve(dir), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  return { removed: true };
}

/** Size in bytes, not following symlinks. */
export function folderSize(path: string): number {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return statSync(path).size;
    return readdirSync(path).reduce((n, name) => n + folderSize(join(path, name)), 0);
  } catch {
    return 0;
  }
}
