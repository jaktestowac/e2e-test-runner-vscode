// A small cache of values loaded from one file each, reused while the file's mtime, size and inode are
// unchanged (the rule RunFileIndex uses for run.json). Successes only; concurrent loads of the same
// unchanged file share one promise; least recently used entries go first. Used for parsed run reports,
// which several tools read again and again (triage per cluster, trace diff per earlier run, trace pages).
import { statSync } from 'node:fs';

interface Entry<T> {
  stamp: string;
  value: Promise<T>;
}

export class StatCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  /** The value for `path`: cached while the file is unchanged, else `load()` (not cached when it fails). */
  get(path: string, load: () => Promise<T>): Promise<T> {
    let stamp: string;
    try {
      const st = statSync(path);
      stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      this.entries.delete(path);
      return load(); // missing file: the loader says why; nothing to key on
    }
    const hit = this.entries.get(path);
    if (hit && hit.stamp === stamp) {
      this.entries.delete(path); // most recently used last
      this.entries.set(path, hit);
      return hit.value;
    }
    const value = load();
    this.entries.set(path, { stamp, value });
    value.catch(() => {
      if (this.entries.get(path)?.value === value) this.entries.delete(path);
    });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }

  get size(): number {
    return this.entries.size;
  }
}
