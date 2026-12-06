// Failure location for get_failure (VSF-040): where the failing step is (the report's step source), else
// where the test is declared, whether that place is in the test's own file, and optionally the source
// lines around it. e2e 0.26 gives no stack frames, so a helper's call site in the test is not known.
// Paths stay project-relative and inside the project root; source is read only from there.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { ownedPath } from '../artifacts/evidence.ts';
import { isStrictlyInside } from '../model/paths.ts';
import type { NormalizedResult, SourceRef } from '../model/results.ts';
import { clip } from './core.ts';

export interface FailureLocation {
  file: string;
  line: number;
  column?: number;
  /** In the test's own file (false: a helper or page object). */
  inTest: boolean;
  /** step: the failing step's source; declaration: e2e gave none, so the test's declaration. */
  from: 'step' | 'declaration';
}

export interface SourceLine {
  n: number;
  text: string;
  /** The location's line. */
  at?: true;
}

export interface LocationView {
  location?: FailureLocation;
  declaration?: { file: string; line: number };
  sourceLines?: SourceLine[];
  notes: string[];
}

export const MAX_SOURCE_LINES = 30;
const SOURCE_CAP = 1_000_000;

/** A report place as a project-relative path inside the root, or undefined. */
function inside(root: string, ref: SourceRef | undefined): SourceRef | undefined {
  if (!ref || isAbsolute(ref.file) || /^[A-Za-z]:/.test(ref.file)) return undefined;
  return isStrictlyInside(resolve(root), resolve(root, ref.file)) ? ref : undefined;
}

/** Source code only: a report path naming `.env` or `.git/config` is never read back to the client. */
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/i;

function readSource(path: string): string | undefined {
  let fd: number | undefined;
  try {
    // O_NONBLOCK: a FIFO named by the report must not block the server; then only regular files.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile()) return undefined;
    const size = st.size;
    if (size > SOURCE_CAP) return undefined;
    const buf = Buffer.alloc(size);
    let n = 0;
    for (let got = 1; got > 0 && n < size; n += got) got = readSync(fd, buf, n, size - n, n);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The location of a non-passing result. `testFile` is the variant's file (ledger), used when the report
 * has no declaration. `sourceLines` (1..30) adds that many lines centred on the location's line.
 */
export function failureLocation(root: string, reported: NormalizedResult, testFile: string | undefined, sourceLines?: number): LocationView {
  const notes: string[] = [];
  const declared = inside(root, reported.declaredAt);
  const view: LocationView = { notes, ...(declared ? { declaration: { file: declared.file, line: declared.line } } : {}) };
  if (reported.verdict === 'passed' || reported.verdict === 'skipped') return view;
  const step = inside(root, reported.failedAt);
  const place = step ?? declared;
  if (!place) {
    notes.push('the report gives no place for this failure (no step source and no declaration inside the project)');
    return view;
  }
  if (!step)
    notes.push(
      reported.failedAt
        ? "the failing step points outside the project, so the location is the test's declaration"
        : "the report has no source for the failing step (e.g. a timeout outside a step, or e2e 0.26 on Windows, which reports \"unknown\"), so the location is the test's declaration",
    );
  const posix = (f: string): string => f.replace(/\\/g, '/');
  const ownFile = declared?.file ?? testFile;
  view.location = { file: place.file, line: place.line, ...(place.column !== undefined ? { column: place.column } : {}), inTest: ownFile === undefined || posix(place.file) === posix(ownFile), from: step ? 'step' : 'declaration' };
  if (!view.location.inTest) notes.push('the failing step is in a helper file; e2e 0.26 gives no stack, so the call site in the test is not known');

  if (sourceLines !== undefined) {
    const count = Math.max(1, Math.min(MAX_SOURCE_LINES, Math.floor(sourceLines)));
    const abs = resolve(root, place.file);
    const text = SOURCE_FILE.test(place.file) && ownedPath(root, abs) ? readSource(abs) : undefined;
    if (text === undefined) notes.push(`${place.file} was not read (only .js/.ts source files inside the project, under 1 MB, not links)`);
    else {
      const lines = text.split(/\r\n|\r|\n/);
      if (place.line > lines.length) notes.push(`${place.file} has ${lines.length} lines now; it changed since the run`);
      const start = Math.max(1, Math.min(place.line - Math.floor((count - 1) / 2), lines.length - count + 1));
      view.sourceLines = lines.slice(start - 1, start - 1 + count).map((t, i) => ({ n: start + i, text: clip(t, 500), ...(start + i === place.line ? { at: true as const } : {}) }));
    }
  }
  return view;
}
