// Live progress of agent runs for the Test Explorer (VSF-050). The agent server appends one JSON line per
// event to `.e2e/vscode-runs/.agent/<key>.jsonl`; the extension reads new lines as the file grows and
// mirrors them into a TestRun. Kept outside each run's e2e output folder (e2e owns that one), in a dot
// folder that run-folder code skips (the RUN_ID pattern). Pure except for the small file helpers; no vscode.
import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceRef } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import { runsRoot } from '../artifacts/runPaths.ts';
import type { MappedResult, NativeState } from './resultMapper.ts';

export const PROGRESS_DIR = '.agent';
/** A writer stops appending past this size (a run with thousands of long failure messages). */
export const PROGRESS_CAP = 2_000_000;
/** Progress files older than this are removed when the next agent run starts. */
export const PROGRESS_KEEP_MS = 24 * 3600_000;

export type ProgressEvent =
  | { t: 'plan'; ids: VariantId[]; label: string; pid: number }
  | { t: 'started'; id: VariantId }
  | { t: 'result'; id: VariantId; r: Omit<MappedResult, 'artifacts'> }
  /** `truncated`: the writer hit its cap, so some results are missing (not skipped). */
  | { t: 'end'; cancelled: boolean; truncated?: true };

const STATES: ReadonlySet<string> = new Set<NativeState>(['passed', 'failed', 'errored', 'skipped']);
/** Longest message, expected or actual text taken from a progress line. */
const TEXT_CAP = 20_000;
/** A line longer than this is never completed (a planted or broken file): it is dropped. */
const LINE_CAP = 1_000_000;
/** Bytes read per step, and the most read from one file (the cap plus the end line, with room). */
const CHUNK = 256 * 1024;
const READ_LIMIT = 2 * PROGRESS_CAP;

export const progressDir = (projectRoot: string): string => join(runsRoot(projectRoot), PROGRESS_DIR);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/** A failing place, rebuilt from plain values; whether it is inside the project is checked where it is used. */
function failedAt(v: unknown): { failedAt?: SourceRef } {
  if (!isRecord(v) || !isStr(v['file']) || !v['file'] || v['file'].length > 1000) return {};
  const int = (n: unknown, min: number): n is number => Number.isInteger(n) && (n as number) >= min;
  if (!int(v['line'], 1)) return {};
  return { failedAt: { file: v['file'], line: v['line'], ...(int(v['column'], 0) ? { column: v['column'] } : {}) } };
}

/** One line, or undefined when it is not a known event (a newer writer, a torn line). */
export function parseEvent(line: string): ProgressEvent | undefined {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(v)) return undefined;
  switch (v['t']) {
    case 'plan':
      return Array.isArray(v['ids']) && v['ids'].every(isStr) && isStr(v['label']) && typeof v['pid'] === 'number' ? { t: 'plan', ids: v['ids'] as VariantId[], label: v['label'], pid: v['pid'] } : undefined;
    case 'started':
      return isStr(v['id']) ? { t: 'started', id: v['id'] } : undefined;
    case 'result': {
      // Rebuilt field by field: the file is data from another process (or planted), and these values
      // reach VS Code TestMessages; only plain strings and numbers pass.
      const r = v['r'];
      if (!isStr(v['id']) || !isRecord(r) || !STATES.has(r['state'] as string)) return undefined;
      const text = (k: string): { [key: string]: string } => (isStr(r[k]) ? { [k]: (r[k] as string).slice(0, TEXT_CAP) } : {});
      const ms = typeof r['durationMs'] === 'number' && Number.isFinite(r['durationMs']) && r['durationMs'] >= 0 ? { durationMs: r['durationMs'] } : {};
      return { t: 'result', id: v['id'], r: { state: r['state'] as NativeState, ...text('message'), ...text('expected'), ...text('actual'), ...text('note'), ...ms, ...failedAt(r['failedAt']) } };
    }
    case 'end':
      return { t: 'end', cancelled: v['cancelled'] === true, ...(v['truncated'] === true ? { truncated: true } : {}) };
    default:
      return undefined;
  }
}

/** Appends events for one agent run. Never throws: progress is a view, the run must not fail for it. */
export class ProgressWriter {
  readonly path: string;
  private size = 0;
  private broken = false;
  private truncated = false;
  private planned = false;

  constructor(projectRoot: string, key: string, now = Date.now()) {
    const dir = progressDir(projectRoot);
    this.path = join(dir, `${key}.jsonl`);
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return; // shows up as a failed append
    }
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      // pruning is best effort
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      try {
        const p = join(dir, name);
        const st = lstatSync(p); // a link is judged (and removed) as itself
        if ((st.isFile() || st.isSymbolicLink()) && now - st.mtimeMs > PROGRESS_KEEP_MS) rmSync(p, { force: true });
      } catch {
        // gone meanwhile (another server pruned it), or not ours to remove: next file
      }
    }
  }

  write(e: ProgressEvent): void {
    // Nothing before the plan: a run refused while planning (widening, live, budget, lock) leaves no file.
    if (this.broken || (!this.planned && e.t !== 'plan')) return;
    if (e.t === 'plan') this.planned = true;
    const event = e.t === 'end' && this.truncated ? { ...e, truncated: true as const } : e;
    const line = `${JSON.stringify(event)}\n`;
    const bytes = Buffer.byteLength(line);
    if (this.size + bytes > PROGRESS_CAP && e.t !== 'end') {
      this.truncated = true;
      return;
    }
    try {
      appendFileSync(this.path, line);
      this.size += bytes;
    } catch {
      this.broken = true;
    }
  }
}

/** Reads a growing file from where it stopped; a line still being written waits for its newline. */
export class ProgressTail {
  readonly path: string;
  private offset = 0;
  /** Bytes after the last newline (a line still being written; may end inside a UTF-8 character). */
  private rest: Buffer = Buffer.alloc(0);

  constructor(path: string) {
    this.path = path;
  }

  /** New complete events since the last call, read to the end of the file (none when it is gone or unchanged). */
  read(): ProgressEvent[] {
    let fd: number | undefined;
    const chunks: Buffer[] = [];
    try {
      fd = openSync(this.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const st = fstatSync(fd);
      if (!st.isFile()) return [];
      if (st.size < this.offset) {
        // Replaced (a new file with the same name): start over.
        this.offset = 0;
        this.rest = Buffer.alloc(0);
      }
      // To the end (an `end` line past the first chunk must not wait for another change event), but never
      // beyond what a writer can produce: a bigger file was not written by the agent server.
      const until = Math.min(st.size, READ_LIMIT);
      while (this.offset < until) {
        const buf = Buffer.alloc(Math.min(CHUNK, until - this.offset));
        const got = readSync(fd, buf, 0, buf.length, this.offset);
        if (got <= 0) break;
        this.offset += got;
        chunks.push(buf.subarray(0, got));
      }
    } catch {
      return [];
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    if (chunks.length === 0) return [];
    const all = Buffer.concat([this.rest, ...chunks]);
    const cut = all.lastIndexOf(0x0a);
    if (cut < 0) {
      this.rest = all.length > LINE_CAP ? Buffer.alloc(0) : all;
      return [];
    }
    this.rest = all.subarray(cut + 1);
    return all.subarray(0, cut).toString('utf8').split('\n').flatMap((l) => {
      const e = l.trim() ? parseEvent(l) : undefined;
      return e ? [e] : [];
    });
  }
}
