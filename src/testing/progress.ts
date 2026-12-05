// Hook-free live progress (PRD FR-05, D8; ADR 0001 SPIKE-05). No vscode imports.
// - started: <output>/results/<slug>-<first 16 hex of result id>/ appears when an attempt starts.
// - finished (preview): a `list` reporter line on stderr matches a known variant.
// The final report is authoritative and replaces every preview.
import { readdirSync } from 'node:fs';
import type { TestVariant } from '../model/types.ts';

/** Maps a result directory name to a variant by its 16-hex result-id suffix. */
export function variantForResultDir(name: string, byPrefix: ReadonlyMap<string, TestVariant>): TestVariant | undefined {
  const m = /-([0-9a-f]{16})$/.exec(name);
  return m ? byPrefix.get(m[1]!) : undefined;
}

export function prefixIndex(variants: readonly TestVariant[]): Map<string, TestVariant> {
  return new Map(variants.map((v) => [v.frameworkId.slice(0, 16), v]));
}

const GLYPHS: Record<string, 'passed' | 'failed' | 'skipped'> = { '✓': 'passed', '×': 'failed', '↓': 'skipped' };

/**
 * Matches one stderr line from the `list` reporter against known variants. The target badge is
 * formatted differently per platform/TTY (`  wide  ` vs `|wide|`), and titles may contain " > ",
 * so lines are matched against known labels (longest wins), never parsed freely.
 */
export function matchListLine(rawLine: string, variants: readonly TestVariant[]): { variant: TestVariant; preview: 'passed' | 'failed' | 'skipped' } | undefined {
  // eslint-disable-next-line no-control-regex
  const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
  const preview = GLYPHS[line[0] ?? ''];
  if (!preview) return undefined;
  const rest = line.slice(1).trim();
  let best: { variant: TestVariant; length: number } | undefined;
  for (const v of variants) {
    const label = `${v.file} > ${v.titlePath.join(' > ')}`;
    const badge = rest.startsWith(`|${v.target}|`) ? `|${v.target}|` : rest.startsWith(v.target) ? v.target : undefined;
    if (!badge) continue;
    const afterBadge = rest.slice(badge.length).trimStart();
    if (!afterBadge.startsWith(label)) continue;
    const next = afterBadge.charAt(label.length);
    if (next !== '' && next !== ' ') continue;
    if (!best || label.length > best.length) best = { variant: v, length: label.length };
  }
  return best && { variant: best.variant, preview };
}

/** Splits a stream into complete lines. */
export class LineSplitter {
  private buffer = '';
  push(chunk: string): string[] {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? '';
    return lines;
  }
}

/** Polls the results directory and reports each variant the first time its directory appears. */
export class ResultDirWatcher {
  private readonly seen = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly dir: string;
  private readonly byPrefix: ReadonlyMap<string, TestVariant>;
  private readonly onStarted: (v: TestVariant) => void;

  constructor(dir: string, byPrefix: ReadonlyMap<string, TestVariant>, onStarted: (v: TestVariant) => void) {
    this.dir = dir;
    this.byPrefix = byPrefix;
    this.onStarted = onStarted;
  }

  /** Idempotent: a second start() keeps the existing timer instead of leaking one. */
  start(intervalMs = 150): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), intervalMs);
  }

  poll(): void {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (this.seen.has(name)) continue;
      this.seen.add(name);
      const v = variantForResultDir(name, this.byPrefix);
      if (!v) continue;
      try {
        this.onStarted(v);
      } catch {
        // Progress is best effort; an exception here would escape from the interval timer.
      }
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.poll();
  }
}
