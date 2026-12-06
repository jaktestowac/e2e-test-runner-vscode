// get_run_output (VSF-039): e2e's console output of a stored run (output.log, VSF-024), paged or filtered,
// so an agent can read past the 40-line tail and remote clients need no file access. The file is read
// only inside the run folder (no symlinks) and only its last READ_CAP bytes; it was redacted when written.
// Read-only; no vscode imports.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { ownedPath } from '../artifacts/evidence.ts';
import { OUTPUT_LOG } from '../artifacts/outputLog.ts';
import { runDir, runsRoot } from '../artifacts/runPaths.ts';
import { clip, type AgentCore } from './core.ts';
import { AgentError } from './types.ts';

export interface RunOutputInput {
  runId: string;
  /** Invocation folder of the run (default: the last one with an output.log). */
  folder?: string;
  /** The last N lines (default 100 when neither fromLine nor grep is given). */
  tailLines?: number;
  /** Case-insensitive text; returns matching lines with 2 lines of context. */
  grep?: string;
  /** 1-based first line (paging); with grep, where the search starts. */
  fromLine?: number;
  /** Most lines returned (default 100, max 1000). */
  maxLines?: number;
}

export interface OutputLine {
  n: number;
  text: string;
  /** With grep: this line matched (the others are context). */
  match?: true;
}

export interface RunOutputResult {
  runId: string;
  folder: string;
  /** Absolute path of the log read; absent when the folder has none. */
  path?: string;
  /** Folders of this run that have an output.log. */
  foldersWithOutput: string[];
  totalLines: number;
  lines: OutputLine[];
  /** Pass as fromLine for the next page (or the next matches). */
  nextLine?: number;
  notes: string[];
}

/** Bytes read from the end of a log: the writer keeps 1,000,000 characters, up to 4 bytes each in UTF-8. */
export const READ_CAP = 4_000_000;
const MAX_LINES = 1000;
const LINE_CHARS = 2000;
const CONTEXT = 2;

function readTail(path: string): { text: string; cut: boolean } {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, READ_CAP);
    const buf = Buffer.alloc(length);
    let n = 0;
    for (let got = 1; got > 0 && n < length; n += got) got = readSync(fd, buf, n, length - n, size - length + n);
    // A file that shrank while read (the next invocation rewrites it) gives only the bytes read.
    return { text: buf.subarray(0, n).toString('utf8'), cut: size > length };
  } finally {
    closeSync(fd);
  }
}

const line = (n: number, text: string, match = false): OutputLine => ({ n, text: clip(text, LINE_CHARS), ...(match ? { match: true as const } : {}) });

/** Matching lines (1-based numbers, from `from`) with context, merged, at most `max` lines out. */
export function grepLines(all: readonly string[], needle: string, from: number, max: number): { lines: OutputLine[]; nextLine?: number } {
  const q = needle.toLowerCase();
  const hit = (i: number): boolean => all[i]!.toLowerCase().includes(q);
  const out: OutputLine[] = [];
  let next = from - 1; // first index not yet shown
  // Start CONTEXT lines early: a page that ended inside a block resumes with that match's after-context.
  for (let m = Math.max(0, next - CONTEXT); m < all.length; m++) {
    if (!hit(m)) continue;
    // One block: context before, the match, and context after every match that falls inside the block.
    const start = Math.max(m - CONTEXT, next);
    let end = Math.min(m + CONTEXT, all.length - 1);
    for (let j = m + 1; j <= end; j++) if (hit(j)) end = Math.min(j + CONTEXT, all.length - 1);
    for (let j = start; j <= end; j++) {
      // Full page: continue from the next match not shown (or this line, inside a long block).
      if (out.length === max) return { lines: out, nextLine: j + 1 };
      out.push(line(j + 1, all[j]!, hit(j)));
    }
    next = Math.max(next, end + 1);
    m = Math.max(m, end);
  }
  return { lines: out };
}

export async function getRunOutput(core: AgentCore, input: RunOutputInput): Promise<RunOutputResult> {
  if (input.tailLines !== undefined && (input.fromLine !== undefined || input.grep !== undefined)) throw new AgentError('BAD_INPUT', 'tailLines cannot be combined with fromLine or grep');
  if (input.grep !== undefined && input.grep.length === 0) throw new AgentError('BAD_INPUT', 'grep must not be empty');
  const { info, run } = await core.findRun(input.runId, undefined);
  const logOf = (folder: string): string | undefined => {
    const dir = runDir(info.rootPath, folder);
    const path = join(dir, OUTPUT_LOG);
    // Also inside the runs root: a run folder that is itself a junction or symlink is not followed out.
    return ownedPath(dir, path) && ownedPath(runsRoot(info.rootPath), path) ? path : undefined;
  };
  const withOutput = run.folders.filter((f) => logOf(f) !== undefined);
  if (input.folder !== undefined && !run.folders.includes(input.folder)) throw new AgentError('BAD_INPUT', `run ${run.id} has no folder ${input.folder}; its folders: ${run.folders.join(', ')}`, { folder: input.folder });
  const folder = input.folder ?? withOutput.at(-1) ?? run.folders.at(-1) ?? run.id;
  const base = { runId: run.id, folder, foldersWithOutput: withOutput };
  const path = logOf(folder);
  if (!path)
    return {
      ...base,
      totalLines: 0,
      lines: [],
      notes: [`no ${OUTPUT_LOG} in ${folder}: Debug runs and older runs (before the extension kept e2e's output) have none; it is also missing when e2e never started or printed nothing, when writing it failed, and until that invocation ends`],
    };

  const notes: string[] = [];
  const { text, cut } = readTail(path);
  const all = text.split(/\r?\n/);
  if (all.at(-1) === '') all.pop();
  if (cut) {
    all.shift(); // the first line read is partial
    notes.push(`the log is over ${READ_CAP} bytes; only its end was read, and line numbers count from there`);
  }
  if (all.length === 0) notes.push(`${OUTPUT_LOG} is empty`);
  const max = Math.max(1, Math.min(MAX_LINES, input.maxLines ?? 100));
  const from = Math.max(1, input.fromLine ?? 1);
  let lines: OutputLine[];
  let nextLine: number | undefined;
  if (input.grep !== undefined) {
    ({ lines, nextLine } = grepLines(all, input.grep, from, max));
    if (lines.length === 0 && all.length > 0) notes.push(`no line${from > 1 ? ` from line ${from} on` : ''} contains "${input.grep}"`);
  } else if (input.fromLine !== undefined) {
    lines = all.slice(from - 1, from - 1 + max).map((t, i) => line(from + i, t));
    if (from - 1 + max < all.length) nextLine = from + max;
  } else {
    const count = Math.max(1, Math.min(MAX_LINES, input.tailLines ?? 100));
    const start = Math.max(0, all.length - count);
    lines = all.slice(start).map((t, i) => line(start + i + 1, t));
  }
  return { ...base, path, totalLines: all.length, lines, ...(nextLine !== undefined ? { nextLine } : {}), notes };
}
