// Document model for the read-only webviews (FR-16..FR-19: run report, comparison, insights, trace).
// Builders produce a Doc (plain data) plus the actions it may trigger; the webview renders the Doc with
// DOM APIs and textContent only and sends back nothing but an action id. Paths and commands never come
// from the webview, so a crafted message cannot open or run anything that was not offered. No vscode imports.

export type Tone = 'pass' | 'fail' | 'warn' | 'muted';

export interface Span {
  text: string;
  tone?: Tone;
  code?: boolean;
  /** Kept on one line (glyph strips, sparklines); other text wraps. */
  nowrap?: boolean;
  strong?: boolean;
  /** Action id from the same DocBuilder. */
  action?: string;
  /** Accessible label / tooltip. */
  title?: string;
}

export interface ListItem {
  spans: Span[];
  sub?: Span[][];
}

/** Status tones, one accent, and six categorical tones for kinds that are not states (step kinds). */
export type ChartTone = Tone | 'accent' | 'cat1' | 'cat2' | 'cat3' | 'cat4' | 'cat5' | 'cat6';

export interface ChartSeries {
  /** Legend text and Data column header; carries the glyph, so a series is never colour-only (NFR-06). */
  label: string;
  tone: ChartTone;
  /** Drawn lighter with an outline: tells two series of one tone apart (failed / errored). */
  faint?: boolean;
}

export interface ChartPoint {
  /** Full text for the tooltip and the Data table ("4 Dec 2026, 10:00 · Run"). */
  label: string;
  /** Short text for the x axis ("4 Dec"). */
  short: string;
  /** One value per series; undefined = nothing to draw. */
  values: (number | undefined)[];
  /** The same values as text, one per series ("12", "1.2 s", "unknown", "—"). */
  texts: string[];
  /** Extra word after the label ("cancelled"). */
  note?: string;
  /** A value exists but is not known (cost of model calls without a price): drawn as "?", never as 0. */
  unknown?: boolean;
  /** `hbars`: the text at the end of the row ("7 of 20 · 35%"). */
  value?: string;
  /** `timeline`: the row the bar is drawn in (0-based) and the series that colours it. */
  lane?: number;
  series?: number;
  /** Action id from the same DocBuilder (click). */
  action?: string;
}

/**
 * A chart as plain data (VSF-051). The builder computes scale, ticks and every text; the webview only
 * draws. `bars`: one stacked bar per point. `line`: series 0 as a line. `share`: points[0] as one
 * horizontal bar split by series. `hbars`: one labelled row per point (a ranking), its series stacked
 * in one bar or, with `grouped`, one bar under the other. `timeline`: one bar per point from
 * values[0] (start) for values[1] (length) on a time axis, in row `lane`, coloured by `series`; its
 * texts are the hover lines and the Data cells (`dataColumns` names them).
 */
export interface ChartBlock {
  type: 'chart';
  kind: 'bars' | 'line' | 'share' | 'hbars' | 'timeline';
  /** `timeline`: Data column headers, one per text of a point. */
  dataColumns?: string[];
  /** `hbars`: one bar per series in each row (before / after) instead of one stacked bar. */
  grouped?: boolean;
  /** `bars`: label every point on the x axis (few, fixed buckets) instead of the first and last. */
  labelAll?: boolean;
  /** A line under the chart ("… and 12 more"). */
  note?: string;
  caption: string;
  /** Header of the first Data column ("Run"). */
  pointHeader: string;
  series: ChartSeries[];
  points: ChartPoint[];
  /** Top of the value axis (> 0). */
  max: number;
  ticks: { at: number; label: string }[];
}

export type Block =
  | ChartBlock
  | { type: 'heading'; text: string; level: 2 | 3 }
  | { type: 'para'; spans: Span[] }
  | { type: 'stats'; items: { label: string; value: string; tone?: Tone }[] }
  | { type: 'table'; caption: string; columns: string[]; numeric: number[]; rows: Span[][][] }
  | { type: 'code'; text: string }
  /** `path` is absolute and already checked by the builder; the host turns it into a webview URI. */
  | { type: 'image'; path: string; alt: string }
  | { type: 'list'; ordered: boolean; items: ListItem[] }
  | { type: 'actions'; spans: Span[] };

export interface Doc {
  title: string;
  subtitle?: string;
  blocks: Block[];
}

export type ActionSpec =
  | { kind: 'reveal'; variantId: string }
  | { kind: 'source'; variantId: string }
  | { kind: 'openFile'; path: string }
  | { kind: 'openLine'; path: string; line: number }
  | { kind: 'markdown'; path: string }
  | { kind: 'trace'; path: string; resultsDir: string; projectRoot: string; title: string }
  | { kind: 'report'; runId: string }
  | { kind: 'compare'; baseId: string; headId: string }
  | { kind: 'revealFolder'; path: string };

export interface BuiltDoc {
  doc: Doc;
  actions: Map<string, ActionSpec>;
}

export class DocBuilder {
  readonly blocks: Block[] = [];
  readonly actions = new Map<string, ActionSpec>();

  /** Registers an action and returns its id. */
  act(spec: ActionSpec): string {
    const id = `a${this.actions.size + 1}`;
    this.actions.set(id, spec);
    return id;
  }

  link(text: string, spec: ActionSpec, title?: string): Span {
    return { text, action: this.act(spec), ...(title ? { title } : {}) };
  }

  add(...blocks: Block[]): this {
    this.blocks.push(...blocks);
    return this;
  }

  build(title: string, subtitle?: string): BuiltDoc {
    return { doc: { title, ...(subtitle ? { subtitle } : {}), blocks: this.blocks }, actions: this.actions };
  }
}

export const span = (text: string, extra: Omit<Span, 'text'> = {}): Span => ({ text, ...extra });
export const cell = (...spans: Span[]): Span[] => spans;

/** Valid message from a document webview: an action id it was given, or "ready". */
export function parseDocMessage(raw: unknown): { type: 'ready' } | { type: 'action'; id: string } | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  if (m['type'] === 'ready' && Object.keys(m).length === 1) return { type: 'ready' };
  if (m['type'] === 'action' && typeof m['id'] === 'string' && /^a\d{1,6}$/.test(m['id']) && Object.keys(m).length === 2) return { type: 'action', id: m['id'] };
  return undefined;
}

// ---- formatting shared by the builders ----

export const formatMs = (ms: number | undefined): string => {
  if (ms === undefined) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
};

const VERDICT_TONE: Record<string, Tone> = { passed: 'pass', flaky: 'warn', failed: 'fail', 'timed-out': 'fail', errored: 'fail', skipped: 'muted', interrupted: 'muted', unknown: 'warn' };
const VERDICT_GLYPH: Record<string, string> = { passed: '✓', flaky: '~', failed: '✗', 'timed-out': '⏱', errored: '!', skipped: '–', interrupted: '■', unknown: '?' };

/** "✗ failed" with a tone; never colour alone (NFR-06). */
export const verdictSpan = (verdict: string): Span => ({ text: `${VERDICT_GLYPH[verdict] ?? '?'} ${verdict}`, tone: VERDICT_TONE[verdict] ?? 'warn' });
export const verdictGlyph = (verdict: string): string => VERDICT_GLYPH[verdict] ?? '?';
