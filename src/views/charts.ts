// Chart blocks for the run report and the insights view (VSF-051). Pure: every number, tick and text is
// computed here, so the webview only draws. Counting and pass rate come from the ledger's own rules
// (summarize, passRate via runTrend). Cost rules (FR-14): unknown is "unknown", never 0.
import { runTrend, type ComparedTest, type CostSeries, type FailingTest, type GroupStat, type RunComparison, type RunTrendPoint } from '../history/insights.ts';
import type { LedgerRun, OutcomeKey, RunSummary } from '../history/ledger.ts';
import type { VariantId } from '../model/types.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { formatMs, verdictGlyph, type ChartBlock, type ChartPoint, type ChartSeries, type DocBuilder } from './doc.ts';

export const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

const shortDay = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** Runs needed before a trend says anything. */
export const TREND_MIN_RUNS = 2;

/**
 * A value axis from 0 to a round number at or above `max`, in at most 5 steps of 1, 2 or 5 × 10ⁿ.
 * `integer` keeps the step at 1 or more (counts).
 */
export function niceScale(max: number, integer = false): { max: number; ticks: number[] } {
  // Clamped so a denormal or overflowing input still gives a finite step.
  const top = Number.isFinite(max) && max > 0 ? Math.min(1e15, Math.max(1e-9, max)) : 1;
  let step = 10 ** Math.floor(Math.log10(top / 4));
  for (const m of [1, 2, 5, 10]) {
    if (top / (step * m) <= 4) {
      step *= m;
      break;
    }
  }
  if (integer) step = Math.max(1, Math.round(step));
  const round = (x: number): number => Number(x.toPrecision(12));
  const count = Math.ceil(round(top / step));
  return { max: round(count * step), ticks: Array.from({ length: count + 1 }, (_, i) => round(i * step)) };
}

/** Outcome series in stacking order (bottom first); the same buckets as `summarize`. */
export const OUTCOMES: readonly { key: OutcomeKey; verdict: string; series: Omit<ChartSeries, 'label'> }[] = [
  { key: 'passed', verdict: 'passed', series: { tone: 'pass' } },
  { key: 'flaky', verdict: 'flaky', series: { tone: 'warn' } },
  { key: 'failed', verdict: 'failed', series: { tone: 'fail' } },
  { key: 'errored', verdict: 'errored', series: { tone: 'fail', faint: true } },
  { key: 'skipped', verdict: 'skipped', series: { tone: 'muted' } },
];

/** One horizontal bar with the share of each outcome of a run; undefined for a run with no results. */
export function outcomeShare(s: RunSummary): ChartBlock | undefined {
  if (s.total === 0) return undefined;
  const present = OUTCOMES.filter((o) => s[o.key] > 0);
  const pct = (n: number): string => `${Math.round((n / s.total) * 100)}%`;
  return {
    type: 'chart',
    kind: 'share',
    caption: 'Outcomes of this run',
    pointHeader: 'Run',
    series: present.map((o) => ({ ...o.series, label: `${verdictGlyph(o.verdict)} ${s[o.key]} ${o.key} · ${pct(s[o.key])}` })),
    points: [{ label: 'This run', short: '', values: present.map((o) => s[o.key]), texts: present.map((o) => `${s[o.key]} of ${s.total} (${pct(s[o.key])})`) }],
    max: s.total,
    ticks: [],
  };
}

// ---- rankings (VSF-052, VSF-053) ----

export interface RankRow {
  label: string;
  /** One value per series. */
  values: number[];
  texts: string[];
  /** Text at the end of the row; defaults to the texts joined. */
  value?: string;
  action?: string;
}

/**
 * A ranking as horizontal bars, rows in the order given. The scale is the largest row (stacked: its
 * sum; grouped: its largest value). Undefined without rows or with nothing above 0.
 */
export function rankChart(o: { caption: string; pointHeader: string; series: ChartSeries[]; rows: readonly RankRow[]; grouped?: boolean; note?: string }): ChartBlock | undefined {
  const size = (r: RankRow): number => (o.grouped ? Math.max(0, ...r.values) : r.values.reduce((a, v) => a + Math.max(0, v), 0));
  const max = Math.max(0, ...o.rows.map(size));
  if (o.rows.length === 0 || max <= 0) return undefined;
  // A stacked chart names only the series that have a bar: a legend entry without one is noise.
  const used = o.series.map((_, i) => o.grouped === true || o.rows.some((r) => (r.values[i] ?? 0) > 0));
  const keep = <T>(list: readonly T[]): T[] => list.filter((_, i) => used[i]);
  return {
    type: 'chart',
    kind: 'hbars',
    caption: o.caption,
    pointHeader: o.pointHeader,
    series: keep(o.series),
    points: o.rows.map((r) => ({ label: r.label, short: '', values: keep(r.values), texts: keep(r.texts), value: r.value ?? r.texts.join(' · '), ...(r.action ? { action: r.action } : {}) })),
    max,
    ticks: [],
    ...(o.grouped ? { grouped: true } : {}),
    ...(o.note ? { note: o.note } : {}),
  };
}

const moreNote = (shown: number, total: number, noun: string): { note?: string } => (total > shown ? { note: `… and ${total - shown} more ${noun}` } : {});
export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
const compact = (n: number): string => (n >= 1e6 ? `${Number((n / 1e6).toPrecision(3))}M` : n >= 1000 ? `${Number((n / 1000).toPrecision(3))}k` : String(n));
const pctOf = (n: number, of: number): string => `${Math.round((n / of) * 100)}%`;
type Exists = (id: VariantId) => boolean;
const reveal = (b: DocBuilder, exists: Exists, id: VariantId): { action?: string } => (exists(id) ? { action: b.act({ kind: 'reveal', variantId: id }) } : {});

/** Tests by number of failing results (the order `mostFailing` gives). */
export function failingChart(b: DocBuilder, tests: readonly FailingTest[], exists: Exists): ChartBlock | undefined {
  return rankChart({
    caption: 'Most-failing tests (failed, timed out or errored, over the stored runs)',
    pointHeader: 'Test',
    series: [{ label: `${verdictGlyph('failed')} failing results`, tone: 'fail' }],
    rows: tests.map((t) => ({ label: t.label, values: [t.failed], texts: [`${t.failed} of ${t.decided}`], value: `${t.failed} of ${t.decided} · ${pctOf(t.failed, t.decided)}`, ...reveal(b, exists, t.variantId) })),
  });
}

/** Tests per duration bucket; undefined when no test has a duration. */
export function histogramChart(buckets: readonly { label: string; tests: number }[]): ChartBlock | undefined {
  if (!buckets.some((x) => x.tests > 0)) return undefined;
  const scale = niceScale(Math.max(...buckets.map((x) => x.tests)), true);
  return {
    type: 'chart',
    kind: 'bars',
    labelAll: true,
    caption: 'Tests by latest duration',
    pointHeader: 'Duration',
    series: [{ label: 'Tests', tone: 'accent' }],
    points: buckets.map((x) => ({ label: x.label, short: x.label, values: [x.tests], texts: [String(x.tests)] })),
    max: scale.max,
    ticks: scale.ticks.map((at) => ({ at, label: String(at) })),
  };
}

/** Failing and flaky results per file or folder: the groups that have any, in the order given. */
export function groupChart(noun: 'file' | 'folder', stats: readonly GroupStat[], top = 10): ChartBlock | undefined {
  const rows = stats.filter((g) => g.failed + g.flaky > 0);
  return rankChart({
    caption: `Failing and flaky results by ${noun}`,
    pointHeader: noun === 'file' ? 'File' : 'Folder',
    series: [
      { label: `${verdictGlyph('failed')} failing`, tone: 'fail' },
      { label: `${verdictGlyph('flaky')} flaky`, tone: 'warn' },
    ],
    rows: rows.slice(0, top).map((g) => ({ label: g.key, values: [g.failed, g.flaky], texts: [String(g.failed), String(g.flaky)], value: `${g.failed} failing · ${g.flaky} flaky of ${g.decided}` })),
    ...moreNote(Math.min(top, rows.length), rows.length, `${noun}s`),
  });
}

/** Tests by known model cost over the stored runs (the order `costSeries` gives). */
export function expensiveChart(b: DocBuilder, costs: readonly CostSeries[], exists: Exists, top = 10): ChartBlock | undefined {
  const sum = (t: CostSeries, key: 'tokens' | 'modelCalls'): number => t.points.reduce((n, p) => n + p[key], 0);
  return rankChart({
    caption: 'Most expensive tests (known model cost; calls and tokens of every stored run)',
    pointHeader: 'Test',
    series: [{ label: 'Known cost', tone: 'accent' }],
    rows: costs
      .filter((t) => t.knownUsd > 0)
      .slice(0, top)
      .map((t) => ({
        label: t.label,
        values: [t.knownUsd],
        texts: [formatUsd(t.knownUsd)],
        // Short, so the bars keep their room; runs with unknown cost are in the table below.
        value: `${formatUsd(t.knownUsd)} · ${plural(sum(t, 'modelCalls'), 'call')} · ${compact(sum(t, 'tokens'))} tokens`,
        ...reveal(b, exists, t.variantId),
      })),
  });
}

// ---- run comparison (VSF-052) ----

/** How the tests of two runs divide by outcome change; undefined when the runs share no test and have none. */
export function compareShare(c: RunComparison, tests: number): ChartBlock | undefined {
  if (tests === 0) return undefined;
  const same = tests - c.newFailures.length - c.fixed.length - c.stillFailing.length - c.added.length - c.removed.length;
  const every: { n: number; text: string; series: Omit<ChartSeries, 'label'> }[] = [
    { n: c.newFailures.length, text: `${verdictGlyph('failed')} ${c.newFailures.length} new failure(s)`, series: { tone: 'fail' } },
    { n: c.stillFailing.length, text: `${verdictGlyph('errored')} ${c.stillFailing.length} still failing`, series: { tone: 'fail', faint: true } },
    { n: c.fixed.length, text: `${verdictGlyph('passed')} ${c.fixed.length} fixed`, series: { tone: 'pass' } },
    // Everything that is not one of the other parts: also failed → skipped or interrupted, which is no fix.
    { n: same, text: `= ${same} no pass/fail change`, series: { tone: 'muted', faint: true } },
    { n: c.added.length, text: `+ ${c.added.length} added`, series: { tone: 'accent' } },
    { n: c.removed.length, text: `− ${c.removed.length} removed`, series: { tone: 'muted' } },
  ];
  const parts = every.filter((p) => p.n > 0);
  return {
    type: 'chart',
    kind: 'share',
    caption: 'What changed between the runs',
    pointHeader: 'Runs',
    series: parts.map((p) => ({ ...p.series, label: `${p.text} · ${pctOf(p.n, tests)}` })),
    points: [{ label: 'Tests of both runs', short: '', values: parts.map((p) => p.n), texts: parts.map((p) => `${p.n} of ${tests} (${pctOf(p.n, tests)})`) }],
    max: tests,
    ticks: [],
  };
}

/** Before and after durations of the tests that got slower or faster, largest change first. */
export function durationChangeChart(b: DocBuilder, c: RunComparison, exists: Exists, top = 10): ChartBlock | undefined {
  const delta = (t: ComparedTest): number => (t.head?.durationMs ?? 0) - (t.base?.durationMs ?? 0);
  const all = [...c.slower, ...c.faster].sort((x, y) => Math.abs(delta(y)) - Math.abs(delta(x)) || x.label.localeCompare(y.label));
  return rankChart({
    caption: 'Largest duration changes',
    pointHeader: 'Test',
    grouped: true,
    series: [
      { label: 'Before', tone: 'muted' },
      { label: 'After', tone: 'accent' },
    ],
    rows: all.slice(0, top).map((t) => {
      const d = delta(t);
      return {
        label: t.label,
        values: [t.base?.durationMs ?? 0, t.head?.durationMs ?? 0],
        texts: [formatMs(t.base?.durationMs), formatMs(t.head?.durationMs)],
        value: `${d > 0 ? '+' : '−'}${formatMs(Math.abs(d))}`,
        ...reveal(b, exists, t.variantId),
      };
    }),
    ...moreNote(Math.min(top, all.length), all.length, 'tests'),
  });
}

/** Tests per key of a statistics breakdown, largest first (ties by name). */
export function breakdownChart(caption: string, pointHeader: string, counts: Readonly<Record<string, number>>, unit: string, top = 15): ChartBlock | undefined {
  const rows = Object.entries(counts).sort(([a, x], [c, y]) => y - x || a.localeCompare(c));
  return rankChart({
    caption,
    pointHeader,
    series: [{ label: unit, tone: 'accent' }],
    rows: rows.slice(0, top).map(([key, n]) => ({ label: key, values: [n], texts: [String(n)] })),
    ...moreNote(Math.min(top, rows.length), rows.length, 'rows (all in the Markdown file)'),
  });
}

/** A time axis in ms, s or min with round ticks, from 0 to at least `maxMs`. */
export const durationAxis = (maxMs: number): { max: number; ticks: { at: number; label: string }[] } => {
  const [unit, name] = maxMs < 1000 ? [1, 'ms'] : maxMs < 120_000 ? [1000, 's'] : [60_000, 'min'];
  const scale = niceScale(maxMs / unit);
  return { max: scale.max * unit, ticks: scale.ticks.map((t) => ({ at: t * unit, label: `${t} ${name}` })) };
};

/**
 * The trend charts of the insights view, oldest run first: outcomes, pass rate, test time and (when a
 * run made model calls) model cost. Empty with fewer than TREND_MIN_RUNS runs.
 */
export function trendCharts(b: DocBuilder, runs: readonly LedgerRun[]): ChartBlock[] {
  if (runs.length < TREND_MIN_RUNS) return [];
  const trend = runTrend(runs);
  const base = (t: RunTrendPoint): Pick<ChartPoint, 'label' | 'short' | 'note'> => ({
    label: `${when(t.run.at)} · ${t.run.profileLabel}`,
    short: shortDay(t.run.at),
    ...(t.run.cancelled ? { note: 'cancelled' } : {}),
  });
  const out: ChartBlock[] = [];

  const counts = niceScale(Math.max(...trend.map((t) => t.summary.total)), true);
  out.push({
    type: 'chart',
    kind: 'bars',
    caption: 'Outcomes per run (click a bar to open its report)',
    pointHeader: 'Run',
    series: OUTCOMES.map((o) => ({ ...o.series, label: `${verdictGlyph(o.verdict)} ${o.key}` })),
    points: trend.map((t) => ({
      ...base(t),
      values: OUTCOMES.map((o) => t.summary[o.key]),
      texts: OUTCOMES.map((o) => String(t.summary[o.key])),
      action: b.act({ kind: 'report', runId: t.run.id }),
    })),
    max: counts.max,
    ticks: counts.ticks.map((at) => ({ at, label: String(at) })),
  });

  out.push({
    type: 'chart',
    kind: 'line',
    caption: 'Pass rate per run (passed and flaky, of the tests that passed, failed, timed out or errored; skipped and unknown results are left out)',
    pointHeader: 'Run',
    series: [{ label: 'Pass rate', tone: 'accent' }],
    points: trend.map((t) => ({
      ...base(t),
      values: [t.passRate === undefined ? undefined : t.passRate * 100],
      texts: [t.passRate === undefined ? '—' : `${Math.round(t.passRate * 100)}%`],
    })),
    max: 100,
    ticks: [0, 50, 100].map((at) => ({ at, label: `${at}%` })),
  });

  const time = durationAxis(Math.max(...trend.map((t) => t.summary.durationMs)));
  out.push({
    type: 'chart',
    kind: 'bars',
    caption: 'Test time per run (sum of test durations)',
    pointHeader: 'Run',
    series: [{ label: 'Test time', tone: 'accent' }],
    points: trend.map((t) => ({ ...base(t), values: [t.summary.durationMs], texts: [formatMs(t.summary.durationMs)] })),
    max: time.max,
    ticks: time.ticks,
  });

  if (trend.some((t) => t.cost === 'unknown' || (typeof t.cost === 'number' && t.cost > 0))) {
    // formatUsd shows 4 decimals: a lower top would give ticks that all read "$0.0000".
    const usd = niceScale(Math.max(0.0004, ...trend.map((t) => (typeof t.cost === 'number' ? t.cost : 0))));
    out.push({
      type: 'chart',
      kind: 'bars',
      caption: 'Model cost per run (? = cost unknown)',
      pointHeader: 'Run',
      series: [{ label: 'Model cost', tone: 'accent' }],
      points: trend.map((t) => ({
        ...base(t),
        values: [typeof t.cost === 'number' ? t.cost : undefined],
        // Same words as the run report's "Model cost" tile.
        texts: [t.cost === 'none' ? '—' : t.cost === 'unknown' ? 'unknown' : t.cost === 0 && t.run.usage?.modelCalls === 0 ? 'no model calls' : formatUsd(t.cost)],
        ...(t.cost === 'unknown' ? { unknown: true } : {}),
      })),
      max: usd.max,
      ticks: usd.ticks.map((at) => ({ at, label: at === 0 ? '$0' : formatUsd(at) })),
    });
  }

  if (trend.some((t) => (t.run.usage?.tokens ?? 0) > 0)) {
    const scale = niceScale(Math.max(...trend.map((t) => t.run.usage?.tokens ?? 0)), true);
    out.push({
      type: 'chart',
      kind: 'bars',
      caption: 'Tokens per run (input and output; ≤ = upper bound)',
      pointHeader: 'Run',
      series: [{ label: 'Tokens', tone: 'accent' }],
      points: trend.map((t) => {
        const u = t.run.usage;
        return { ...base(t), values: [u?.tokens], texts: [u ? `${u.upperBound ? '≤' : ''}${u.tokens.toLocaleString('en-US')} in ${u.modelCalls} call(s)` : '—'] };
      }),
      max: scale.max,
      ticks: scale.ticks.map((at) => ({ at, label: compact(at) })),
    });
  }
  return out;
}
