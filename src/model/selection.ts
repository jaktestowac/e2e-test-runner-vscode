// CLI selection for e2e 0.26 (ADR 0001, SPIKE-02): positionals (file or file:line), repeatable
// --grep (any-of, matched against describe titles + test title joined by one space), --target.

export interface Selection {
  /** Project-relative POSIX paths, optionally with ":<1-based line>". Empty = whole project. */
  files: string[];
  /** Regex sources; any-of. Empty = no title filter. */
  greps: string[];
  /** Target names. Undefined = all targets. */
  targets?: string[];
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Anchored, escaped title filter for one test. Starts with '^', so e2e never reads it as /pattern/flags. */
export function exactTitleGrep(titlePath: readonly string[]): string {
  return `^${escapeRegex(titlePath.join(' '))}$`;
}

export function selectionArgs(s: Selection): string[] {
  const args = [...s.files];
  for (const g of s.greps) args.push('--grep', g);
  if (s.targets && s.targets.length > 0) args.push('--target', s.targets.join(','));
  return args;
}

/**
 * False when a value would be read as an option: positional files and the --target value are passed
 * as separate arguments, so one that starts with "-" (a file named "-x.e2e.ts") changes the command.
 * Greps are safe: exactTitleGrep always starts with "^".
 */
export function isSafeSelection(s: Selection): boolean {
  return !s.files.some((f) => f.startsWith('-')) && !(s.targets ?? []).some((t) => t.startsWith('-'));
}

/** Rough command-line cost; Windows caps a command line at 32,767 characters. */
export function selectionLength(s: Selection): number {
  return selectionArgs(s).reduce((n, a) => n + a.length + 3, 0);
}
