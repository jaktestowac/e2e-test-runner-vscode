// Path containment. Pure and lexical (no symlink resolution; callers that delete files resolve first).
import { isAbsolute, relative, sep } from 'node:path';

/** Folder of a project-relative POSIX file path; "." for a file in the project root. */
export const folderOf = (file: string): string => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.');

/**
 * True when `path` is strictly inside `dir`. `..` is only a parent step as a whole segment, so a
 * child named `..cache` is inside; a different drive (Windows) is outside.
 */
export function isStrictlyInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
