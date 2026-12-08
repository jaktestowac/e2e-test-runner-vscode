// Test statistics as a Doc (FR-13, VSF-052): the numbers `computeStats` gives, as tiles and rankings.
// Pure; the files named here were written by the statistics command.
import { totals, type Breakdown, type ProjectStats } from '../stats/testStats.ts';
import { breakdownChart, rankChart, when } from './charts.ts';
import { DocBuilder, span, type BuiltDoc, type Span } from './doc.ts';

export interface StatsDocInput {
  stats: readonly ProjectStats[];
  /** ISO time of the listing. */
  generatedAt: string;
  /** The Markdown and JSON files written for stats[i] (absolute); by position, since two projects can share a label. */
  files: readonly ({ markdown: string; json: string } | undefined)[];
  /** Labels of projects that could not be listed and are missing here. */
  failed?: readonly string[];
}

const testsOf = (b: Breakdown): Record<string, number> => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.tests]));

export function buildStatsDoc(input: StatsDocInput): BuiltDoc {
  const b = new DocBuilder();
  const t = totals(input.stats);
  if (input.stats.length > 1) {
    b.add({
      type: 'stats',
      items: [
        { label: 'Projects', value: String(t.projects) },
        { label: 'Tests', value: String(t.tests) },
        { label: 'Variants', value: String(t.variants) },
        { label: 'Skipped variants', value: String(t.skipped) },
      ],
    });
    // Rows, not a record keyed by label: two workspace folders can hold projects with the same label.
    const perProject = rankChart({
      caption: 'Tests per project',
      pointHeader: 'Project',
      series: [{ label: 'Tests', tone: 'accent' }],
      rows: input.stats.map((s) => ({ label: s.project, values: [s.tests], texts: [String(s.tests)] })).sort((x, y) => y.values[0]! - x.values[0]! || x.label.localeCompare(y.label)),
    });
    if (perProject) b.add(perProject);
  }
  if (input.failed?.length) b.add({ type: 'para', spans: [span(`Not listed (see the e2e output): ${input.failed.join(', ')}`, { tone: 'warn' })] });
  for (const [i, s] of input.stats.entries()) {
    if (input.stats.length > 1) b.add({ type: 'heading', text: s.project, level: 2 });
    b.add({
      type: 'stats',
      items: [
        { label: 'Tests', value: String(s.tests) },
        { label: 'Variants', value: String(s.variants.total) },
        { label: 'Setups', value: String(s.variants.setup) },
        { label: 'Will run', value: String(s.variants.run) },
        { label: 'Skipped', value: String(s.variants.skipped) },
        { label: 'Filtered out', value: String(s.variants.filtered) },
        { label: 'Serial groups', value: String(s.serialGroups) },
        { label: 'Sessions', value: String(s.sessions.length) },
      ],
    });
    if (s.sessions.length) b.add({ type: 'para', spans: [span('Sessions: ', { tone: 'muted' }), span(s.sessions.join(', '))] });
    const f = input.files[i];
    if (f) {
      const links: Span[] = [b.link('Open as Markdown', { kind: 'markdown', path: f.markdown }, 'The full statistics, every row'), b.link('Open JSON', { kind: 'openFile', path: f.json })];
      b.add({ type: 'actions', spans: links });
    }
    const charts = [
      breakdownChart('Variants by target', 'Target', s.targets, 'Variants'),
      breakdownChart('Variants by agent', 'Agent', s.agents, 'Variants'),
      breakdownChart('Tests by tag', 'Tag', testsOf(s.byTag), 'Tests'),
      breakdownChart('Tests by top-level describe', 'Describe', testsOf(s.byTopLevelDescribe), 'Tests'),
      breakdownChart('Tests by folder', 'Folder', testsOf(s.byFolder), 'Tests'),
      breakdownChart('Tests by file', 'File', testsOf(s.byFile), 'Tests'),
    ];
    for (const c of charts) if (c) b.add(c);
  }
  return b.build('e2e test statistics', `From e2e list (dry run: nothing executed) · ${when(input.generatedAt)}`);
}
