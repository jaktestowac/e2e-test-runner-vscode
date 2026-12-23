// Reads a project source file named by a report or listing. Such names are outside data, so the whole guard
// set applies: code files only, inside the project, no links, regular files, under a size cap.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { ownedPath } from './evidence.ts';

const SOURCE_CAP = 1_000_000;
/** Source code only: a report path naming `.env` or `.git/config` is never read back to the client. */
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/i;

/** Text of a project-relative source file, or undefined when it may not or cannot be read. */
export function readSource(root: string, file: string): string | undefined {
  const path = resolve(root, file);
  if (!SOURCE_FILE.test(file) || !ownedPath(root, path)) return undefined;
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
