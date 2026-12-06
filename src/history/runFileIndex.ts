// A cached view of a project's run files (VSF-045): each `run.json` is parsed once and reused while its
// mtime and size are unchanged; new, changed and deleted run folders are picked up on the next call.
// The result equals readRunFiles (same runs, same order). Used by the agent server, whose history tools
// would otherwise parse every run file on every call. No vscode imports.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { RUN_ID, runsRoot } from '../artifacts/runPaths.ts';
import type { ProjectId } from '../model/types.ts';
import type { LedgerRun } from './ledger.ts';
import { readRunFile, runFilePath } from './runFiles.ts';

type Reader = (projectRoot: string, runId: string, projectId: ProjectId) => LedgerRun | undefined;

interface Entry {
  mtimeMs: number;
  size: number;
  /** A copy that keeps mtime and size (cp -p, restored backup) still gets a new inode. */
  ino: number;
  run: LedgerRun;
}

/**
 * The cached runs are shared by every caller; freezing them turns an accidental mutation (an in-place
 * sort, a deleted field) into an error in the tests instead of a corrupted cache.
 */
function freeze(run: LedgerRun): LedgerRun {
  for (const r of Object.values(run.results)) Object.freeze(r);
  Object.freeze(run.results);
  Object.freeze(run.folders);
  if (run.usage) Object.freeze(run.usage);
  return Object.freeze(run);
}

export class RunFileIndex {
  private readonly byProject = new Map<string, Map<string, Entry>>();
  private readonly read: Reader;

  /** @param read the parser (tests count calls through it); default readRunFile. */
  constructor(read: Reader = readRunFile) {
    this.read = read;
  }

  /** Every valid run file of the project, oldest first (as readRunFiles). */
  runs(projectRoot: string, projectId: ProjectId): LedgerRun[] {
    const key = `${projectRoot}\u0000${projectId}`;
    const root = runsRoot(projectRoot);
    if (!existsSync(root)) {
      // No runs folder (cleaned, or the project is gone): nothing to keep for it.
      this.byProject.delete(key);
      return [];
    }
    const cache = this.byProject.get(key) ?? new Map<string, Entry>();
    this.byProject.set(key, cache);
    const seen = new Set<string>();
    const out: LedgerRun[] = [];
    for (const name of readdirSync(root)) {
      if (!RUN_ID.test(name)) continue;
      let st;
      try {
        st = statSync(runFilePath(projectRoot, name));
      } catch {
        continue; // a run folder without run.json (an alias folder of a multi-invocation run)
      }
      seen.add(name);
      const e = cache.get(name);
      if (e && e.mtimeMs === st.mtimeMs && e.size === st.size && e.ino === st.ino) {
        out.push(e.run);
        continue;
      }
      const run = this.read(projectRoot, name, projectId);
      // Not cached when unreadable or invalid: a file locked for a moment (antivirus, backup) is read
      // again on the next call instead of staying hidden until it changes.
      if (!run) {
        cache.delete(name);
        continue;
      }
      cache.set(name, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, run: freeze(run) });
      out.push(run);
    }
    for (const name of cache.keys()) if (!seen.has(name)) cache.delete(name);
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }
}
