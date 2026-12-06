// Reading one evidence image for an agent (VSF-025, ADR 0002 decision 7 exception), as a pure
// filesystem helper: inside the run folder only, never through a symlink, one file handle for size and
// bytes (no follow where the OS supports it), never more than cap + 1 bytes. No vscode imports.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { extname } from 'node:path';
import { errorMessage } from '../model/errorMessage.ts';
import { ownedPath } from './evidence.ts';

/** Images above this are not sent inline. */
export const IMAGE_CAP_BYTES = 1_048_576;
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

export type ImageRead =
  | { kind: 'outside' }
  | { kind: 'error'; message: string }
  | { kind: 'path-only'; sizeBytes: number; reason: string }
  | { kind: 'image'; sizeBytes: number; data: string; mimeType: string };

/** The image at `path` (inside `dir`) as base64, or why it is not sent inline. */
export function readImage(dir: string, path: string, cap = IMAGE_CAP_BYTES): ImageRead {
  if (!ownedPath(dir, path)) return { kind: 'outside' };
  const mimeType = IMAGE_TYPES[extname(path).toLowerCase()];
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile()) return { kind: 'error', message: 'not a file' };
    if (!mimeType) return { kind: 'path-only', sizeBytes: st.size, reason: 'not a PNG, JPEG, WebP or GIF file; open it with your own tools' };
    const tooLarge = `larger than ${cap} bytes; open the path with your own tools`;
    if (st.size > cap) return { kind: 'path-only', sizeBytes: st.size, reason: tooLarge };
    const buf = Buffer.alloc(cap + 1);
    let n = 0;
    for (let got = 1; got > 0 && n < buf.length; n += got) got = readSync(fd, buf, n, buf.length - n, n);
    // The file grew after fstat: report its size from fstat, as before the read.
    if (n > cap) return { kind: 'path-only', sizeBytes: Math.max(st.size, n), reason: tooLarge };
    return { kind: 'image', sizeBytes: n, data: buf.subarray(0, n).toString('base64'), mimeType };
  } catch (e) {
    return { kind: 'error', message: errorMessage(e) };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
