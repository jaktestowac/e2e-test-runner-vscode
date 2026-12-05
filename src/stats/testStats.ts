// Test statistics from a listing (PRD FR-13, D14). No vscode imports.
// A "test" is a unique file + title path; a "variant" is a test × target × agent (what e2e lists).
// Feature breakdowns count tests (not variants): tags, top-level describe, files, folders.
import type { TestVariant } from '../model/types.ts';

export interface Breakdown {
  [key: string]: { tests: number; variants: number };
}

export interface ProjectStats {
  project: string;
  tests: number;
  variants: { total: number; test: number; setup: number; run: number; skipped: number; filtered: number };
  serialGroups: number;
  sessions: string[];
  targets: Record<string, number>;
  agents: Record<string, number>;
  byTag: Breakdown;
  byTopLevelDescribe: Breakdown;
  byFile: Breakdown;
  byFolder: Breakdown;
}

const NONE = '(none)';
const sorted = <T>(obj: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));

function breakdown(variants: readonly TestVariant[], keysOf: (v: TestVariant) => string[]): Breakdown {
  const tests = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const v of variants) {
    const test = JSON.stringify([v.file, v.titlePath]);
    for (const key of keysOf(v)) {
      tests.set(key, (tests.get(key) ?? new Set()).add(test));
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const out: Breakdown = {};
  for (const [key, set] of tests) out[key] = { tests: set.size, variants: counts.get(key)! };
  return sorted(out);
}

const folderOf = (file: string): string => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.');

export function computeStats(project: string, all: readonly TestVariant[]): ProjectStats {
  const tests = all.filter((v) => v.kind === 'test');
  const count = (pred: (v: TestVariant) => boolean): number => all.filter(pred).length;
  const tally = (key: (v: TestVariant) => string): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const v of all) out[key(v)] = (out[key(v)] ?? 0) + 1;
    return sorted(out);
  };
  return {
    project,
    tests: new Set(tests.map((v) => JSON.stringify([v.file, v.titlePath]))).size,
    variants: {
      total: all.length,
      test: tests.length,
      setup: count((v) => v.kind === 'setup'),
      run: count((v) => v.disposition === 'run'),
      skipped: count((v) => v.disposition === 'skip'),
      filtered: count((v) => v.disposition === 'filtered'),
    },
    serialGroups: new Set(all.filter((v) => v.serialId).map((v) => v.serialId)).size,
    sessions: [...new Set(all.flatMap((v) => [...v.sessions, ...(v.session ? [v.session] : [])]))].sort(),
    targets: tally((v) => v.target),
    agents: tally((v) => v.agent),
    byTag: breakdown(tests, (v) => (v.tags.length ? [...v.tags] : [NONE])),
    byTopLevelDescribe: breakdown(tests, (v) => [v.titlePath.length > 1 ? v.titlePath[0]! : NONE]),
    byFile: breakdown(tests, (v) => [v.file]),
    byFolder: breakdown(tests, (v) => [folderOf(v.file)]),
  };
}

export function totals(stats: readonly ProjectStats[]): { projects: number; tests: number; variants: number; skipped: number } {
  return {
    projects: stats.length,
    tests: stats.reduce((n, s) => n + s.tests, 0),
    variants: stats.reduce((n, s) => n + s.variants.total, 0),
    skipped: stats.reduce((n, s) => n + s.variants.skipped, 0),
  };
}

function table(title: string, b: Breakdown, top = 50): string[] {
  const rows = Object.entries(b).sort(([, x], [, y]) => y.tests - x.tests);
  const lines = [`### ${title}`, '', '| | tests | variants |', '| --- | ---: | ---: |'];
  for (const [k, v] of rows.slice(0, top)) lines.push(`| ${k.replaceAll('|', '\\|')} | ${v.tests} | ${v.variants} |`);
  if (rows.length > top) lines.push(`| … ${rows.length - top} more | | |`);
  return [...lines, ''];
}

export function toMarkdown(stats: readonly ProjectStats[], generatedAt: string): string {
  const t = totals(stats);
  const out = [`# e2e test statistics`, '', `Generated ${generatedAt} from \`e2e list\` (dry run: nothing executed).`, '', `**${t.tests} tests, ${t.variants} variants in ${t.projects} project(s); ${t.skipped} variant(s) skipped.**`, ''];
  for (const s of stats) {
    out.push(`## ${s.project}`, '');
    out.push(`- Tests: **${s.tests}** · variants: ${s.variants.total} (${s.variants.test} test, ${s.variants.setup} setup) · run: ${s.variants.run} · skipped: ${s.variants.skipped} · filtered: ${s.variants.filtered}`);
    out.push(`- Targets: ${Object.entries(s.targets).map(([k, v]) => `${k} (${v})`).join(', ')} · agents: ${Object.entries(s.agents).map(([k, v]) => `${k} (${v})`).join(', ')}`);
    out.push(`- Serial groups: ${s.serialGroups} · sessions: ${s.sessions.join(', ') || 'none'}`, '');
    out.push(...table('By tag', s.byTag), ...table('By top-level describe', s.byTopLevelDescribe), ...table('By folder', s.byFolder), ...table('By file', s.byFile));
  }
  return out.join('\n');
}

/** Compact text for the output channel. */
export function toText(stats: readonly ProjectStats[]): string {
  const t = totals(stats);
  const lines = [`e2e test statistics (dry run): ${t.tests} tests, ${t.variants} variants in ${t.projects} project(s), ${t.skipped} skipped`];
  const top = (b: Breakdown, n = 10): string =>
    Object.entries(b)
      .sort(([, x], [, y]) => y.tests - x.tests)
      .slice(0, n)
      .map(([k, v]) => `${k} ${v.tests}`)
      .join(' · ');
  for (const s of stats) {
    lines.push(`── ${s.project}: ${s.tests} tests, ${s.variants.total} variants (${s.variants.setup} setup, ${s.variants.skipped} skipped), targets ${Object.keys(s.targets).join(', ')}`);
    lines.push(`   tags: ${top(s.byTag)}`);
    lines.push(`   describes: ${top(s.byTopLevelDescribe)}`);
    lines.push(`   folders: ${top(s.byFolder)}`);
    lines.push(`   files: ${Object.keys(s.byFile).length}`);
  }
  return lines.join('\n');
}
