// Run report sections built from the run's own report.json (VSF-054): where the run happened, why tests
// failed, how targets, agents and tags did, and why tests were skipped. Pure. They exist only while the
// run folder does; the ledger gives the verdicts (one rule: `outcomeOf`), the report gives the grouping.
import { outcomeOf, type LedgerResult, type OutcomeKey } from '../history/ledger.ts';
import { callsText, modelLabel } from '../model/modelUsage.ts';
import type { ModelUsage, NormalizedResult, RunInfo } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { OUTCOMES, plural, rankChart, when } from './charts.ts';
import { cell, formatMs, span, verdictGlyph, type Block, type ChartBlock, type Span } from './doc.ts';

type Entry = readonly [VariantId, LedgerResult];
type Details = ReadonlyMap<VariantId, NormalizedResult>;

const NONE = '(none)';
const distinct = (values: readonly (string | undefined)[]): string[] => [...new Set(values.filter((v): v is string => v !== undefined && v !== ''))];

/**
 * Wall time of the run: its invocations run one after another, so their durations add up. Undefined
 * unless every one of the run's `invocations` reported a duration: a partial sum would read as the whole run.
 */
export function wallTimeMs(infos: readonly RunInfo[], invocations: number): number | undefined {
  const known = infos.map((i) => i.durationMs).filter((d): d is number => d !== undefined);
  return known.length > 0 && known.length === infos.length && infos.length === invocations ? known.reduce((a, b) => a + b, 0) : undefined;
}

/** "Property | Value" rows about the run; a run of several invocations lists each distinct value once. */
export function runDetailsTable(infos: readonly RunInfo[]): Block | undefined {
  const rows: [string, string][] = [];
  const add = (name: string, values: readonly (string | undefined)[]): void => {
    const v = distinct(values);
    if (v.length) rows.push([name, v.join(', ')]);
  };
  add(
    'Started',
    infos.map((i) => (i.startedAt ? when(i.startedAt) : undefined)),
  );
  add(
    'e2e',
    infos.map((i) => i.runnerVersion),
  );
  add(
    'System',
    infos.map((i) => [i.os, i.arch, i.runtime, i.ci === true ? 'CI' : undefined].filter(Boolean).join(' · ')),
  );
  add(
    'Browser',
    infos.flatMap((i) => i.browsers),
  );
  add(
    'Git',
    infos.map((i) => {
      const at = [i.branch, i.commit ? i.commit.slice(0, 8) : undefined].filter(Boolean).join(' @ ');
      return [at, i.dirty ? 'uncommitted changes' : undefined].filter(Boolean).join(' · ');
    }),
  );
  add(
    'Targets',
    infos.flatMap((i) => i.targets.map((t) => `${t.id}${t.platform || t.engine ? ` (${[t.platform, t.engine ? `engine ${t.engine}` : undefined].filter(Boolean).join(', ')})` : ''}`)),
  );
  if (rows.length === 0) return undefined;
  return { type: 'table', caption: 'Run details from the report', columns: ['Run details', 'Value'], numeric: [], rows: rows.map(([k, v]) => [cell(span(k, { tone: 'muted' })), cell(span(v))]) };
}

/** One row per model of the run (VSF-061); undefined when none is known. */
export function modelsTable(models: readonly ModelUsage[]): Block | undefined {
  if (models.length === 0) return undefined;
  const tokens = (m: ModelUsage, x: number): string => (m.calls === 0 ? '—' : `${m.upperBound ? '≤' : ''}${x.toLocaleString('en-US')}`);
  return {
    type: 'table',
    caption: 'Models used in this run; replayed steps come from a recording the model made earlier, without a call',
    columns: ['Model', 'Calls', 'Input tokens', 'Output tokens', 'Replayed steps', 'Cost'],
    numeric: [1, 2, 3, 4, 5],
    rows: models.map((m) => [
      cell(span(modelLabel(m), { code: true })),
      cell(span(m.acp ? callsText(m) : m.calls.toLocaleString('en-US'))),
      cell(span(tokens(m, m.inputTokens))),
      cell(span(tokens(m, m.outputTokens))),
      cell(span(m.replayedSteps.toLocaleString('en-US'))),
      cell(span(m.calls === 0 ? '—' : formatUsd(m.costUsd))),
    ]),
  };
}

/**
 * Failing results by error code and phase, most frequent first. Counts results the ledger files under
 * failed or errored that the report gives a code for; the rest are "no error code".
 */
export function failureCauses(entries: readonly Entry[], details: Details): ChartBlock | undefined {
  const causes = new Map<string, { label: string; count: number; category?: string }>();
  for (const [id, r] of entries) {
    const outcome = outcomeOf(r.verdict);
    if (outcome !== 'failed' && outcome !== 'errored') continue;
    const d = details.get(id);
    const label = d?.errorCode ? `${d.errorCode}${d.errorPhase ? ` · ${d.errorPhase}` : ''}` : 'no error code';
    const c = causes.get(label) ?? { label, count: 0, ...(d?.errorCategory ? { category: d.errorCategory } : {}) };
    c.count++;
    causes.set(label, c);
  }
  const rows = [...causes.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return rankChart({
    caption: 'Failures by error code and phase',
    pointHeader: 'Cause',
    series: [{ label: `${verdictGlyph('failed')} failing results`, tone: 'fail' }],
    rows: rows.map((c) => ({ label: c.label, values: [c.count], texts: [String(c.count)], value: `${plural(c.count, 'test')}${c.category ? ` · ${c.category}` : ''}` })),
  });
}

/**
 * Outcomes per target, agent or tag: one stacked row per key, largest group first. A result with
 * several tags counts under each; one without counts under "(none)". Undefined when the report names
 * fewer than `minKeys` keys (one target or one agent is no breakdown).
 */
export function groupOutcomes(entries: readonly Entry[], details: Details, by: 'target' | 'agent' | 'tag', minKeys = 2): ChartBlock | undefined {
  const groups = new Map<string, Record<OutcomeKey, number> & { ms: number }>();
  for (const [id, r] of entries) {
    const d = details.get(id);
    if (!d) continue;
    const keys = by === 'tag' ? (d.tags?.length ? d.tags : [NONE]) : [d[by] ?? NONE];
    for (const key of new Set(keys)) {
      const g = groups.get(key) ?? { passed: 0, flaky: 0, failed: 0, errored: 0, skipped: 0, ms: 0 };
      g[outcomeOf(r.verdict)]++;
      g.ms += r.durationMs ?? 0;
      groups.set(key, g);
    }
  }
  if (groups.size < minKeys || (by === 'tag' && [...groups.keys()].every((k) => k === NONE))) return undefined;
  const total = (g: Record<OutcomeKey, number>): number => OUTCOMES.reduce((n, o) => n + g[o.key], 0);
  const rows = [...groups.entries()].sort(([a, x], [b, y]) => total(y) - total(x) || a.localeCompare(b));
  const noun = by === 'target' ? 'Target' : by === 'agent' ? 'Agent' : 'Tag';
  return rankChart({
    caption: `Outcomes by ${by}`,
    pointHeader: noun,
    series: OUTCOMES.map((o) => ({ ...o.series, label: `${verdictGlyph(o.verdict)} ${o.key}` })),
    rows: rows.slice(0, 15).map(([key, g]) => ({
      label: key,
      values: OUTCOMES.map((o) => g[o.key]),
      texts: OUTCOMES.map((o) => String(g[o.key])),
      // Flaky tests passed in the end (the pass-rate rule); the words say so when there are any.
      value: `${g.passed + g.flaky} of ${total(g)} passed${g.flaky ? ' or flaky' : ''} · ${formatMs(g.ms)}`,
    })),
    ...(rows.length > 15 ? { note: `… and ${rows.length - 15} more ${by}s` } : {}),
  });
}

/** Skipped tests with e2e's cause and reason; undefined when the report explains none. */
export function skippedTable(entries: readonly Entry[], details: Details, name: (id: VariantId, label: string) => Span): Block | undefined {
  const rows = entries.flatMap(([id, r]) => {
    const d = details.get(id);
    if (r.verdict !== 'skipped' || !d || (!d.skipCause && !d.skipReason)) return [];
    return [[cell(name(id, r.label)), cell(span(d.skipCause ?? '—')), cell(span(d.skipReason ?? '—'))]];
  });
  if (rows.length === 0) return undefined;
  return { type: 'table', caption: 'Skipped tests with the cause and reason e2e reported', columns: ['Test', 'Cause', 'Reason'], numeric: [], rows };
}
