// The agent server's listing cache (VSF-023): `e2e list` imports every test file, and an agent loop
// (list → plan → run → rerun) would list three or four times with nothing changed. A listing is reused
// while the source files under the server root are unchanged: the same rule as the extension's file
// watcher (any .ts/.mts/.cts/.js/.mjs/.cjs/.json create, change or delete in the workspace), checked
// by path, mtime and size on every call. The root, not the config's folder, is walked so that helpers
// and package.json files outside a project's folder count too. Folders that project discovery skips
// (EXCLUDED_DIRS) and other dot folders are not walked. No vscode imports.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectId, TestVariant } from '../model/types.ts';
import { EXCLUDED_DIRS } from '../projects/configDiscovery.ts';

const SOURCE = /\.(?:ts|mts|cts|js|mjs|cjs|json)$/i;
const SKIPPED = new Set<string>(EXCLUDED_DIRS);
/** Above this many directory entries the tree is not cached (the walk would cost more than it saves). */
export const MAX_FINGERPRINT_ENTRIES = 50_000;

/**
 * Path, mtime and size of every source file under root, as one string; undefined when the tree is too
 * large or the root cannot be read (then nothing is cached). A file or folder that vanishes or cannot
 * be read during the walk is left out, like an absent one.
 */
export function sourceFingerprint(root: string, limit = MAX_FINGERPRINT_ENTRIES): string | undefined {
  const parts: string[] = [];
  const stack = [''];
  let seen = 0;
  let first = true;
  while (stack.length > 0) {
    const rel = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      // An unreadable root disables the cache (list every time); an unreadable sub-folder is skipped.
      if (first) return undefined;
      continue;
    }
    first = false;
    seen += entries.length;
    if (seen > limit) return undefined;
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIPPED.has(e.name)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) stack.push(path);
      else if (e.isFile() && SOURCE.test(e.name)) {
        try {
          const s = statSync(join(root, path));
          parts.push(`${path}\t${s.mtimeMs}\t${s.size}`);
        } catch {
          // Gone between readdir and stat (an editor's atomic save): treated as absent.
        }
      }
    }
  }
  return parts.sort().join('\n');
}

interface Entry {
  fingerprint: string;
  variants: readonly TestVariant[];
}

export class ListingCache {
  private readonly entries = new Map<ProjectId, Entry>();

  /** A copy of the cached listing, if the files still match. */
  get(id: ProjectId, fingerprint: string | undefined): TestVariant[] | undefined {
    const e = this.entries.get(id);
    if (!e || fingerprint === undefined || e.fingerprint !== fingerprint) return undefined;
    return [...e.variants];
  }

  /** Stores a successful listing taken when the files had this fingerprint. */
  set(id: ProjectId, fingerprint: string | undefined, variants: readonly TestVariant[]): void {
    if (fingerprint === undefined) this.entries.delete(id);
    else this.entries.set(id, { fingerprint, variants: [...variants] });
  }

  drop(id: ProjectId): void {
    this.entries.delete(id);
  }
}
