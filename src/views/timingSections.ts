// Run report: when the attempts ran and where their time went (VSF-055), from the run's own report.json.
// Pure. Exists only while the run folder does. Times are the report's: an attempt's start and duration,
// and the durations of its top-level steps.
import type { LedgerResult } from '../history/ledger.ts';
import type { NormalizedResult, RunInfo } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import { durationAxis, rankChart } from './charts.ts';
import { formatMs, verdictGlyph, type Block, type ChartBlock, type ChartSeries, type ChartTone, type DocBuilder } from './doc.ts';

type Entry = readonly [VariantId, LedgerResult];
type Details = ReadonlyMap<VariantId, NormalizedResult>;
type Exists = (id: VariantId) => boolean;

export interface Interval {
  startMs: number;
  endMs: number;
}

/** Bars drawn at most; a run with more attempts shows its longest ones and says so. */
export const MAX_TIMELINE_BARS = 1500;
/** Rows of the timeline at most; attempts beyond that share the last row. */
export const MAX_LANES = 16;

/**
 * A row for each interval so that intervals in one row never overlap (first row that is free, in
 * start order). The number of rows used is the largest number of intervals running at once, unless
 * `maxLanes` cuts it. Returned in input order.
 */
export function laneLayout(intervals: readonly Interval[], maxLanes = MAX_LANES): number[] {
  maxLanes = Math.max(1, maxLanes);
  const order = intervals.map((_, i) => i).sort((a, b) => intervals[a]!.startMs - intervals[b]!.startMs || intervals[a]!.endMs - intervals[b]!.endMs || a - b);
  const free: number[] = [];
  const lanes = new Array<number>(intervals.length).fill(0);
  for (const i of order) {
    const { startMs, endMs } = intervals[i]!;
    let lane = free.findIndex((end) => end <= startMs);
    if (lane < 0) lane = free.length < maxLanes ? free.length : maxLanes - 1;
    free[lane] = Math.max(free[lane] ?? 0, endMs);
    lanes[i] = lane;
  }
  return lanes;
}

export interface TimingSummary {
  /** First start to last end. */
  spanMs: number;
  /** Time during which at least one attempt ran. */
  busyMs: number;
  /** Largest number of attempts running at once. */
  peak: number;
  /** Sum of the attempts' durations. */
  totalMs: number;
}

/** Span, busy time and peak concurrency of a set of intervals; undefined for none. */
export function summarizeTiming(intervals: readonly Interval[]): TimingSummary | undefined {
  if (intervals.length === 0) return undefined;
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  let busyMs = 0;
  let curStart = sorted[0]!.startMs;
  let curEnd = sorted[0]!.endMs;
  for (const iv of sorted.slice(1)) {
    if (iv.startMs > curEnd) {
      busyMs += curEnd - curStart;
      curStart = iv.startMs;
      curEnd = iv.endMs;
    } else curEnd = Math.max(curEnd, iv.endMs);
  }
  busyMs += curEnd - curStart;
  // The rows an uncapped layout needs: the same rule the timeline is drawn with, so the tile and the
  // chart cannot disagree (an attempt ending as the next starts is not "at once").
  const peak = laneLayout(intervals, Number.POSITIVE_INFINITY).reduce((n, lane) => Math.max(n, lane + 1), 0);
  const first = sorted[0]!.startMs;
  const last = intervals.reduce((n, iv) => Math.max(n, iv.endMs), first);
  return { spanMs: last - first, busyMs, peak, totalMs: intervals.reduce((n, iv) => n + (iv.endMs - iv.startMs), 0) };
}

const ATTEMPT_SERIES: ChartSeries[] = [
  { label: `${verdictGlyph('passed')} passed attempt`, tone: 'pass' },
  { label: `${verdictGlyph('failed')} failed or timed-out attempt`, tone: 'fail' },
  { label: 'other attempt (skipped, interrupted, unknown)', tone: 'muted' },
];
// Attempt statuses in the 0.26 captures: passed, failed, timed-out. Anything else is "other", never a pass.
const attemptSeries = (status: string): number => (status === 'passed' ? 0 : status === 'failed' || status === 'timed-out' ? 1 : 2);

interface Bar extends Interval {
  id: VariantId;
  label: string;
  status: string;
  attempt: number;
  attempts: number;
}

function barsOf(entries: readonly Entry[], details: Details): Bar[] {
  return entries.flatMap(([id, r]) => {
    const timings = details.get(id)?.timings ?? [];
    return timings.map((t, i) => ({ id, label: r.label, status: t.status, attempt: i + 1, attempts: timings.length, startMs: t.startMs, endMs: t.startMs + t.durationMs }));
  });
}

// Loops, not Math.min(...list): a spread of a very large run would exceed the argument limit.
const firstStart = (bars: readonly Interval[]): number => bars.reduce((n, x) => Math.min(n, x.startMs), Number.POSITIVE_INFINITY);
const lastEnd = (bars: readonly Interval[]): number => bars.reduce((n, x) => Math.max(n, x.endMs), Number.NEGATIVE_INFINITY);

/** Earliest run start the report gives, when it is not after the first attempt (else it is another clock's). */
function originOf(bars: readonly Bar[], infos: readonly RunInfo[]): number {
  const first = firstStart(bars);
  const starts = infos.map((i) => Date.parse(i.startedAt ?? '')).filter((t) => Number.isFinite(t) && t <= first);
  return starts.length ? Math.min(...starts) : first;
}

/**
 * The run's attempts on a time axis that starts when e2e started: one bar per attempt, in rows that only
 * keep overlapping bars apart (they are not workers; the report names none). Plus tiles: startup before
 * the first attempt, peak and average concurrency, idle time between attempts.
 */
export function timelineBlocks(b: DocBuilder, entries: readonly Entry[], details: Details, infos: readonly RunInfo[], exists: Exists, invocations = 1): Block[] {
  const all = barsOf(entries, details);
  if (all.length === 0) return [];
  const origin = originOf(all, infos);
  const summary = summarizeTiming(all)!;
  const first = firstStart(all);
  // The axis ends where the run does (no empty stretch after the last attempt); ticks stay on round values.
  const span = Math.max(1, lastEnd(all) - origin);
  const axis = { max: span, ticks: durationAxis(span).ticks.filter((t) => t.at <= span) };
  // Too many to draw: keep the longest, which are the ones a timeline is read for.
  const drawn = all.length > MAX_TIMELINE_BARS ? [...all].sort((x, y) => y.endMs - y.startMs - (x.endMs - x.startMs)).slice(0, MAX_TIMELINE_BARS) : all;
  drawn.sort((x, y) => x.startMs - y.startMs || x.label.localeCompare(y.label) || x.attempt - y.attempt);
  const lanes = laneLayout(drawn);
  const actions = new Map<VariantId, string>();
  const reveal = (id: VariantId): { action?: string } => {
    if (!exists(id)) return {};
    if (!actions.has(id)) actions.set(id, b.act({ kind: 'reveal', variantId: id }));
    return { action: actions.get(id)! };
  };
  const chart: ChartBlock = {
    type: 'chart',
    kind: 'timeline',
    caption: 'Timeline: one bar per attempt, from the start of the run (hover for the test, click to reveal it)',
    pointHeader: 'Attempt',
    series: ATTEMPT_SERIES,
    points: drawn.map((x, i) => ({
      label: x.attempts > 1 ? `${x.label} · attempt ${x.attempt} of ${x.attempts}` : x.label,
      short: '',
      values: [x.startMs - origin, x.endMs - x.startMs],
      texts: [`+${formatMs(x.startMs - origin)}`, formatMs(x.endMs - x.startMs), x.status],
      lane: lanes[i]!,
      series: attemptSeries(x.status),
      ...reveal(x.id),
    })),
    max: axis.max,
    ticks: axis.ticks,
    dataColumns: ['Started', 'Took', 'Status'],
    note:
      'Rows only keep overlapping attempts apart; they are not workers.' +
      (summary.peak > MAX_LANES ? ` More than ${MAX_LANES} attempts ran at once: the rest share the last row.` : '') +
      (all.length > drawn.length ? ` Showing the ${drawn.length} longest of ${all.length} attempts.` : ''),
  };
  const idle = summary.spanMs - summary.busyMs;
  // A run of several invocations (one e2e process after another) also waits between them: that pause is
  // in this number and is not the tests' doing, so it is named and never flagged.
  const several = invocations > 1;
  const tiles: Block = {
    type: 'stats',
    items: [
      { label: 'Attempts', value: String(all.length) },
      ...(first > origin ? [{ label: 'Before the first test', value: formatMs(first - origin) }] : []),
      { label: 'Running at once (peak)', value: String(summary.peak) },
      ...(summary.busyMs > 0 ? [{ label: 'Running at once (average while busy)', value: (summary.totalMs / summary.busyMs).toFixed(1) }] : []),
      { label: several ? `Idle between tests and ${invocations} invocations` : 'Idle between tests', value: formatMs(idle), ...(!several && idle > 0.2 * summary.spanMs && idle >= 1000 ? { tone: 'warn' as const } : {}) },
    ],
  };
  return [chart, tiles];
}

// ---- step time ----

/** Step kinds in legend order; any other kind goes under "other". Colours are categories, not states. */
const KINDS: readonly { kind: string; tone: ChartTone }[] = [
  { kind: 'app', tone: 'cat1' },
  { kind: 'locator', tone: 'cat2' },
  { kind: 'assertion', tone: 'cat3' },
  { kind: 'session', tone: 'cat4' },
  { kind: 'agent', tone: 'cat5' },
  { kind: 'other', tone: 'cat6' },
];
const OUTSIDE = KINDS.length;
const KIND_SERIES: ChartSeries[] = [...KINDS.map((k) => ({ label: `${k.kind} steps`, tone: k.tone })), { label: 'outside steps (hooks, browser start, waiting)', tone: 'muted' }];
const kindIndex = (kind: string): number => {
  const i = KINDS.findIndex((k) => k.kind === kind);
  return i >= 0 ? i : KINDS.length - 1;
};
const row = (index: number, ms: number): number[] => KIND_SERIES.map((_, i) => (i === index ? ms : 0));

/** Attempt time of a result as the report gives it (all attempts); undefined without timings. */
const attemptMs = (d: NormalizedResult | undefined): number | undefined => (d?.timings?.length ? d.timings.reduce((n, t) => n + t.durationMs, 0) : undefined);
const stepMs = (d: NormalizedResult | undefined): number => (d?.stepTimes ?? []).reduce((n, s) => n + s.ms, 0);

/**
 * Where the run's test time went: step time per api over all results, longest first, and one row for the
 * time attempts spent outside any step. Undefined when the report has no step.
 */
export function stepTypeChart(entries: readonly Entry[], details: Details, top = 12): ChartBlock | undefined {
  const byApi = new Map<string, { api: string; kind: number; count: number; ms: number }>();
  let outside = 0;
  for (const [id] of entries) {
    const d = details.get(id);
    for (const s of d?.stepTimes ?? []) {
      // Keyed by kind and api: one api name under two kinds stays two rows, each in its kind's colour.
      const key = `${kindIndex(s.kind)}\u0000${s.api}`;
      const g = byApi.get(key) ?? { api: s.api, kind: kindIndex(s.kind), count: 0, ms: 0 };
      g.count += s.count;
      g.ms += s.ms;
      byApi.set(key, g);
    }
    const total = attemptMs(d);
    if (total !== undefined) outside += Math.max(0, total - stepMs(d));
  }
  if (byApi.size === 0) return undefined;
  const apis = [...byApi.values()].sort((x, y) => y.ms - x.ms || x.api.localeCompare(y.api));
  const rows = apis.slice(0, top).map((g) => ({ label: g.api, values: row(g.kind, g.ms), texts: row(g.kind, g.ms).map((v) => (v ? formatMs(v) : '—')), value: `${formatMs(g.ms)} · ${g.count} step${g.count === 1 ? '' : 's'}` }));
  if (outside > 0) rows.push({ label: 'outside steps', values: row(OUTSIDE, outside), texts: row(OUTSIDE, outside).map((v) => (v ? formatMs(v) : '—')), value: formatMs(outside) });
  rows.sort((x, y) => y.values.reduce((a, v) => a + v, 0) - x.values.reduce((a, v) => a + v, 0));
  return rankChart({ caption: 'Where the time went: step time by API, all tests of the run', pointHeader: 'Step', series: KIND_SERIES, rows, ...(apis.length > top ? { note: `… and ${apis.length - top} more step APIs` } : {}) });
}

/**
 * The slowest tests of the run with their time split by step kind (and outside steps), longest first;
 * the row text names the API that took longest. Undefined when no result has timings.
 */
export function slowestStepsChart(b: DocBuilder, entries: readonly Entry[], details: Details, exists: Exists, top = 12): ChartBlock | undefined {
  const timed = entries.flatMap(([id, r]) => {
    const d = details.get(id);
    const total = attemptMs(d);
    return total === undefined || !d ? [] : [{ id, label: r.label, d, total }];
  });
  timed.sort((x, y) => y.total - x.total || x.label.localeCompare(y.label));
  return rankChart({
    caption: 'Slowest tests: share of each test’s time by step kind (all attempts)',
    pointHeader: 'Test',
    series: KIND_SERIES,
    rows: timed.slice(0, top).map(({ id, label, d, total }) => {
      const ms = KIND_SERIES.map(() => 0);
      for (const s of d.stepTimes ?? []) ms[kindIndex(s.kind)]! += s.ms;
      ms[OUTSIDE] = Math.max(0, total - stepMs(d));
      const longest = d.stepTimes?.[0];
      // Bars are shares of the test's own time, so one very slow test does not flatten the others; the
      // row text and the hover give the times.
      const sum = ms.reduce((a, v) => a + v, 0);
      return {
        label,
        values: ms.map((v) => (sum > 0 ? (v / sum) * 100 : 0)),
        texts: ms.map((v) => (v ? formatMs(v) : '—')),
        value: `${formatMs(total)}${longest ? ` · ${longest.api} ${formatMs(longest.ms)}` : ''}`,
        ...(exists(id) ? { action: b.act({ kind: 'reveal', variantId: id }) } : {}),
      };
    }),
    ...(timed.length > top ? { note: `… and ${timed.length - top} more tests` } : {}),
  });
}
