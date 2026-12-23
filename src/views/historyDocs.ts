// Run report (F2 / FR-16), run comparison (FR-16) and insights (FR-17) as Docs. Pure: data from the run
// ledger plus, for the report, the run's own report.json results when its folder still exists.
// Cost rules (FR-14): unknown is "unknown", never 0.
import { mergeModels, modelLabels, modelNames } from '../model/modelUsage.ts';
import type { NormalizedResult, RunInfo } from '../model/results.ts';
import type { VariantId } from '../model/types.ts';
import { compareRuns, costSeries, durationHistogram, durationRegressions, flakyTests, groupStats, mostFailing, slowestTests, sparkline, type ComparedTest } from '../history/insights.ts';
import { FAILING, summarize, type LedgerResult, type LedgerRun } from '../history/ledger.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { TREND_MIN_RUNS, compareShare, durationChangeChart, expensiveChart, failingChart, groupChart, histogramChart, outcomeShare, trendCharts, when } from './charts.ts';
import { failureCauses, groupOutcomes, modelsTable, runDetailsTable, skippedTable, wallTimeMs } from './reportSections.ts';
import { slowestStepsChart, stepTypeChart, timelineBlocks } from './timingSections.ts';
import { DocBuilder, cell, formatMs, span, verdictGlyph, verdictSpan, type BuiltDoc, type Span } from './doc.ts';

const costOf = (r: LedgerResult): string => (r.costUsd !== undefined ? formatUsd(r.costUsd) : (r.modelCalls ?? 0) > 0 ? 'unknown' : '—');

export interface ReportInput {
  run: LedgerRun;
  previous?: LedgerRun;
  /** Results from the run's report.json files, when the folders still exist. */
  details?: ReadonlyMap<VariantId, NormalizedResult>;
  /** Where and on what the run happened: one entry per run folder whose report was read (VSF-054). */
  info?: readonly RunInfo[];
  /** Why details are missing or partial. */
  detailsNote?: string;
  /** trace.md per variant (already located and checked by the caller). */
  traces: ReadonlyMap<VariantId, { path: string; resultsDir: string; projectRoot: string }>;
  /** Run folders that still exist (absolute). */
  runDirs: readonly string[];
  /** e2e's output.log files of those folders that exist (absolute; VSF-024). */
  outputLogs?: readonly string[];
  /** Variants that still exist in the test tree (reveal / go to source). */
  exists(variantId: VariantId): boolean;
}

export function buildReportDoc(input: ReportInput): BuiltDoc {
  const { run } = input;
  const b = new DocBuilder();
  const s = summarize(run);
  const infos = input.info ?? [];
  const wall = wallTimeMs(infos, run.folders.length);
  b.add({
    type: 'stats',
    items: [
      { label: 'Tests', value: String(s.total) },
      { label: 'Passed', value: String(s.passed), tone: 'pass' },
      { label: 'Failed', value: String(s.failed), ...(s.failed ? { tone: 'fail' as const } : {}) },
      { label: 'Flaky', value: String(s.flaky), ...(s.flaky ? { tone: 'warn' as const } : {}) },
      { label: 'Skipped', value: String(s.skipped) },
      { label: 'Errored', value: String(s.errored), ...(s.errored ? { tone: 'fail' as const } : {}) },
      { label: 'Test time', value: formatMs(s.durationMs) },
      ...(wall !== undefined ? [{ label: 'Wall time', value: formatMs(wall) }] : []),
      { label: 'Model cost', value: run.usage ? (run.usage.modelCalls === 0 && run.usage.costUsd === undefined ? 'no model calls' : formatUsd(run.usage.costUsd)) : '—' },
    ],
  });
  const share = outcomeShare(s);
  if (share) b.add(share);
  const meta: Span[] = [span(`${run.profileLabel} · ${run.projectLabel} · ${when(run.at)} · ${run.folders.length} invocation(s)`)];
  if (run.cancelled) meta.push(span(' · cancelled: unfinished tests are shown as interrupted', { tone: 'warn' }));
  b.add({ type: 'para', spans: meta });
  if (input.detailsNote) b.add({ type: 'para', spans: [span(input.detailsNote, { tone: 'muted' })] });
  const actions: Span[] = [];
  if (input.previous) actions.push(b.link('Compare with previous run', { kind: 'compare', baseId: input.previous.id, headId: run.id }));
  for (const dir of input.runDirs) actions.push(b.link(`Reveal ${dir.split(/[\\/]/).pop()}`, { kind: 'revealFolder', path: dir }));
  const logs = input.outputLogs ?? [];
  for (const log of logs) {
    const folder = log.split(/[\\/]/).at(-2);
    actions.push(b.link(logs.length > 1 ? `Open output.log (${folder})` : 'Open output.log', { kind: 'openFile', path: log }, 'e2e output of this run'));
  }
  if (actions.length) b.add({ type: 'actions', spans: actions });

  const runDetails = runDetailsTable(infos);
  if (runDetails) b.add(runDetails);
  // Runs stored before VSF-061 name no models; their report does, while the folder exists.
  const models = run.usage?.models ?? mergeModels([...(input.details?.values() ?? [])].map((d) => d.usage?.models ?? []));
  const modelRows = modelsTable(models);
  if (modelRows) b.add(modelRows);

  const entries = Object.entries(run.results).sort(([, a], [, c]) => a.label.localeCompare(c.label));
  const problems = entries.filter(([, r]) => FAILING.has(r.verdict) || r.verdict === 'errored' || r.verdict === 'flaky' || r.verdict === 'unknown');
  if (problems.length) {
    b.add({ type: 'heading', text: `Failures and flaky tests (${problems.length})`, level: 2 });
    for (const [id, r] of problems) {
      b.add({ type: 'heading', text: r.label, level: 3 });
      const d = input.details?.get(id);
      const info: Span[] = [verdictSpan(r.verdict), span(` · ${formatMs(r.durationMs)}`)];
      if (r.attempts > 1) info.push(span(` · ${r.attempts} attempts${d ? ` (${d.attempts.map((a) => a.status).join(' → ')})` : ''}`));
      if (r.file) info.push(span(' · '), span(r.file, { code: true }));
      b.add({ type: 'para', spans: info });
      const message = d && (d.errorCode && d.message ? `${d.errorCode}: ${d.message}` : (d.message ?? d.errorCode));
      if (message) b.add({ type: 'code', text: message });
      if (d?.expected !== undefined && d.actual !== undefined) b.add({ type: 'code', text: `expected: ${d.expected}\nactual:   ${d.actual}` });
      const acts: Span[] = [];
      if (input.exists(id)) acts.push(b.link('Reveal in Test Explorer', { kind: 'reveal', variantId: id }), b.link('Go to source', { kind: 'source', variantId: id }));
      const trace = input.traces.get(id);
      if (trace) acts.push(b.link('Open trace', { kind: 'trace', path: trace.path, resultsDir: trace.resultsDir, projectRoot: trace.projectRoot, title: r.label }));
      if (acts.length) b.add({ type: 'actions', spans: acts });
    }
  }

  // From the run's own report: only while its folder exists (the note above says when it does not).
  if (input.details?.size) {
    const details = input.details;
    const link = (id: VariantId, label: string): Span => (input.exists(id) ? b.link(label, { kind: 'reveal', variantId: id }, 'Reveal in Test Explorer') : span(label));
    const timing = [...timelineBlocks(b, entries, details, infos, input.exists, run.folders.length), stepTypeChart(entries, details), slowestStepsChart(b, entries, details, input.exists)].filter((c) => c !== undefined);
    if (timing.length) b.add({ type: 'heading', text: 'Timing', level: 2 }, ...timing);
    const breakdown = [failureCauses(entries, details), groupOutcomes(entries, details, 'target'), groupOutcomes(entries, details, 'agent'), groupOutcomes(entries, details, 'tag')].filter((c) => c !== undefined);
    if (breakdown.length) {
      b.add({ type: 'heading', text: 'Breakdown', level: 2 });
      // The tiles count every stored result; the target, agent and tag rows only what the report lists.
      const unlisted = entries.filter(([id]) => !details.has(id)).length;
      if (unlisted) b.add({ type: 'para', spans: [span(`${unlisted} result(s) of this run are not in the report that is still on disk; they are left out of the target, agent and tag rows.`, { tone: 'muted' })] });
      b.add(...breakdown);
    }
    const skipped = skippedTable(entries, details, link);
    if (skipped) b.add({ type: 'heading', text: 'Skipped tests', level: 2 }, skipped);
  }

  const label = modelLabels([models]);
  const modelsOf = (id: VariantId, r: LedgerResult): string => (r.models ?? input.details?.get(id)?.usage?.models.map((m) => m.name) ?? []).map(label).join(', ');
  const withModels = entries.some(([id, r]) => modelsOf(id, r) !== '');
  b.add({ type: 'heading', text: 'All results', level: 2 });
  b.add({
    type: 'table',
    caption: 'All results of this run',
    columns: ['Status', 'Test', 'File', 'Duration', 'Attempts', 'Cost', ...(withModels ? ['Models'] : [])],
    numeric: [3, 4, 5],
    rows: entries.map(([id, r]) => [
      cell(verdictSpan(r.verdict)),
      cell(input.exists(id) ? b.link(r.label, { kind: 'reveal', variantId: id }, 'Reveal in Test Explorer') : span(r.label)),
      cell(span(r.file ?? '', { code: true })),
      cell(span(formatMs(r.durationMs))),
      cell(span(String(r.attempts))),
      cell(span(costOf(r))),
      ...(withModels ? [cell(span(modelsOf(id, r) || '—', { code: modelsOf(id, r) !== '' }))] : []),
    ]),
  });
  if (run.usage && (run.usage.modelCalls > 0 || run.usage.costUsd !== undefined)) {
    const bound = run.usage.upperBound ? '≤' : '';
    b.add({ type: 'para', spans: [span(`Model usage: ${run.usage.modelCalls} call(s) · ${bound}${run.usage.tokens.toLocaleString('en-US')} tokens · estimated cost ${formatUsd(run.usage.costUsd)}`)] });
  }
  return b.build(`e2e run report — ${run.projectLabel}`, `${run.profileLabel} · ${when(run.at)}`);
}

// ---- comparison ----

export function buildCompareDoc(base: LedgerRun, head: LedgerRun, exists: (id: VariantId) => boolean): BuiltDoc {
  const b = new DocBuilder();
  const c = compareRuns(base, head);
  b.add({
    type: 'stats',
    items: [
      { label: 'New failures', value: String(c.newFailures.length), ...(c.newFailures.length ? { tone: 'fail' as const } : {}) },
      { label: 'Fixed', value: String(c.fixed.length), ...(c.fixed.length ? { tone: 'pass' as const } : {}) },
      { label: 'Still failing', value: String(c.stillFailing.length) },
      { label: 'Added', value: String(c.added.length) },
      { label: 'Removed', value: String(c.removed.length) },
      { label: 'Slower', value: String(c.slower.length), ...(c.slower.length ? { tone: 'warn' as const } : {}) },
      { label: 'Faster', value: String(c.faster.length) },
      { label: 'Unchanged', value: String(c.unchanged) },
    ],
  });
  b.add({
    type: 'actions',
    spans: [b.link(`Base: ${base.profileLabel} · ${when(base.at)}`, { kind: 'report', runId: base.id }, 'Open the base run report'), b.link(`Compared: ${head.profileLabel} · ${when(head.at)}`, { kind: 'report', runId: head.id }, 'Open the compared run report')],
  });
  const changes = compareShare(c, new Set([...Object.keys(base.results), ...Object.keys(head.results)]).size);
  if (changes) b.add(changes);
  const durations = durationChangeChart(b, c, exists);
  if (durations) b.add(durations);
  // Another model can explain a changed outcome, duration or cost. Said only when both runs recorded theirs.
  const [before, after] = [base.usage?.models, head.usage?.models];
  if (before && after && (before.length || after.length)) {
    const [from, to] = [modelNames(before) || 'none', modelNames(after) || 'none'];
    // Called in one run and replayed in the other is the same model: said, but no warning.
    const changed = before.map((m) => m.name).join() !== after.map((m) => m.name).join();
    b.add({ type: 'para', spans: [from === to ? span(`Models: ${to} (same in both runs)`) : span(`Models: ${from} → ${to}`, changed ? { tone: 'warn' } : {})] });
  }
  if (base.projectId !== head.projectId) b.add({ type: 'para', spans: [span('These runs belong to different projects; few tests will match.', { tone: 'warn' })] });
  const name = (t: ComparedTest): Span => (exists(t.variantId) ? b.link(t.label, { kind: 'reveal', variantId: t.variantId }, 'Reveal in Test Explorer') : span(t.label));
  const v = (r: LedgerResult | undefined): Span => (r ? verdictSpan(r.verdict) : span('—', { tone: 'muted' }));
  const section = (title: string, list: ComparedTest[], kind: 'verdict' | 'duration' | 'cost'): void => {
    if (!list.length) return;
    b.add({ type: 'heading', text: `${title} (${list.length})`, level: 2 });
    const rows = list.map((t) => {
      if (kind === 'verdict') return [cell(name(t)), cell(v(t.base)), cell(v(t.head))];
      if (kind === 'duration') {
        const d = (t.head?.durationMs ?? 0) - (t.base?.durationMs ?? 0);
        return [cell(name(t)), cell(span(formatMs(t.base?.durationMs))), cell(span(formatMs(t.head?.durationMs))), cell(span(`${d > 0 ? '+' : '−'}${formatMs(Math.abs(d))}`, { tone: d > 0 ? 'warn' : 'pass' }))];
      }
      return [cell(name(t)), cell(span(formatUsd(t.base?.costUsd))), cell(span(formatUsd(t.head?.costUsd)))];
    });
    const columns = kind === 'verdict' ? ['Test', 'Before', 'After'] : kind === 'duration' ? ['Test', 'Before', 'After', 'Change'] : ['Test', 'Cost before', 'Cost after'];
    b.add({ type: 'table', caption: title, columns, numeric: kind === 'verdict' ? [] : kind === 'duration' ? [1, 2, 3] : [1, 2], rows });
  };
  section('New failures', c.newFailures, 'verdict');
  section('Fixed', c.fixed, 'verdict');
  section('Still failing', c.stillFailing, 'verdict');
  section('Slower', c.slower, 'duration');
  section('Faster', c.faster, 'duration');
  section('Cost changed', c.costChanged, 'cost');
  section('Added', c.added, 'verdict');
  section('Removed', c.removed, 'verdict');
  if (c.newFailures.length + c.fixed.length + c.stillFailing.length + c.slower.length + c.faster.length + c.costChanged.length + c.added.length + c.removed.length === 0) {
    b.add({ type: 'para', spans: [span('No differences: same tests, same outcomes, similar durations.')] });
  }
  return b.build(`e2e run comparison — ${head.projectLabel}`, `${when(base.at)} → ${when(head.at)}`);
}

// ---- insights ----

export function buildInsightsDoc(projectLabel: string, runs: readonly LedgerRun[], exists: (id: VariantId) => boolean): BuiltDoc {
  const b = new DocBuilder();
  const name = (id: VariantId, label: string): Span => (exists(id) ? b.link(label, { kind: 'reveal', variantId: id }, 'Reveal in Test Explorer') : span(label));
  if (runs.length === 0) {
    b.add({ type: 'para', spans: [span('No runs recorded yet. Run tests from VS Code; each run is added here.')] });
    return b.build(`e2e insights — ${projectLabel}`);
  }
  const flaky = flakyTests(runs);
  const regressions = durationRegressions(runs);
  const slowest = slowestTests(runs);
  const costs = costSeries(runs);
  const knownTotal = runs.reduce((n, r) => n + (r.usage?.costUsd ?? 0), 0);
  const unknownRuns = runs.filter((r) => r.usage && r.usage.modelCalls > 0 && r.usage.costUsd === undefined).length;
  b.add({
    type: 'stats',
    items: [
      { label: 'Runs stored', value: String(runs.length) },
      { label: 'Flaky tests', value: String(flaky.length), ...(flaky.length ? { tone: 'warn' as const } : {}) },
      { label: 'Slower than usual', value: String(regressions.length), ...(regressions.length ? { tone: 'warn' as const } : {}) },
      { label: 'Known model cost', value: `${formatUsd(knownTotal)}${unknownRuns ? ` + ${unknownRuns} run(s) unknown` : ''}` },
    ],
  });
  b.add({ type: 'para', spans: [span(`From the last ${runs.length} run(s) of ${projectLabel} started in VS Code (${when(runs[0]!.at)} – ${when(runs.at(-1)!.at)}).`, { tone: 'muted' })] });

  b.add({ type: 'heading', text: 'Trends', level: 2 });
  if (runs.length < TREND_MIN_RUNS) b.add({ type: 'para', spans: [span(`Trends appear once ${TREND_MIN_RUNS} runs of this project are stored.`, { tone: 'muted' })] });
  else b.add(...trendCharts(b, runs));

  b.add({ type: 'heading', text: 'Most-failing tests', level: 2 });
  const failing = mostFailing(runs);
  const failingBars = failingChart(b, failing, exists);
  if (!failingBars) b.add({ type: 'para', spans: [span('None: no test failed, timed out or errored in the stored runs.')] });
  else
    b.add(failingBars, {
      type: 'table',
      caption: 'Most-failing tests (last 10 results, oldest first)',
      columns: ['Test', 'History', 'Failing / results', 'Fail rate', 'Last failed'],
      numeric: [2, 3],
      rows: failing.map((t) => [
        cell(name(t.variantId, t.label)),
        cell(span(t.history.map(verdictGlyph).join(' '), { code: true, nowrap: true, title: t.history.join(', ') })),
        cell(span(`${t.failed} / ${t.decided}`)),
        cell(span(`${Math.round((t.failed / t.decided) * 100)}%`)),
        cell(span(when(t.lastFailedAt))),
      ]),
    });

  b.add({ type: 'heading', text: 'Flaky tests', level: 2 });
  if (flaky.length === 0) b.add({ type: 'para', spans: [span('None: no test was reported flaky or flipped between pass and fail more than once in its last 10 runs.')] });
  else
    b.add({
      type: 'table',
      caption: 'Flaky tests (last 10 results, oldest first)',
      columns: ['Test', 'History', 'Flaky', 'Pass↔fail flips', 'Failed / runs'],
      numeric: [2, 3, 4],
      rows: flaky.map((t) => [cell(name(t.variantId, t.label)), cell(span(t.history.map(verdictGlyph).join(' '), { code: true, nowrap: true, title: t.history.join(', ') })), cell(span(String(t.flaky))), cell(span(String(t.flips))), cell(span(`${t.failed} / ${t.runs}`))]),
    });

  b.add({ type: 'heading', text: 'Slower than usual', level: 2 });
  if (regressions.length === 0) b.add({ type: 'para', spans: [span('None: no test ran at least 1.5× (and 1 s) slower than its median of earlier runs. Needs 3 earlier runs per test.')] });
  else
    b.add({
      type: 'table',
      caption: 'Duration regressions',
      columns: ['Test', 'Median before', 'Latest', 'Change'],
      numeric: [1, 2, 3],
      rows: regressions.map((t) => [cell(name(t.variantId, t.label)), cell(span(formatMs(t.medianMs))), cell(span(formatMs(t.latestMs), { tone: 'warn' })), cell(span(`×${(t.latestMs / t.medianMs!).toFixed(1)}`))]),
    });

  b.add({ type: 'heading', text: 'Slowest tests', level: 2 });
  b.add({
    type: 'table',
    caption: 'Slowest tests by latest duration; median (p50) and 95th percentile (p95) over the last 10 results',
    columns: ['Test', 'Latest', 'Median before', 'p50', 'p95', 'Samples'],
    numeric: [1, 2, 3, 4, 5],
    rows: slowest.map((t) => [cell(name(t.variantId, t.label)), cell(span(formatMs(t.latestMs))), cell(span(formatMs(t.medianMs))), cell(span(formatMs(t.p50Ms))), cell(span(formatMs(t.p95Ms))), cell(span(String(t.samples)))]),
  });
  const histogram = histogramChart(durationHistogram(runs));
  if (histogram) b.add(histogram);

  b.add({ type: 'heading', text: 'Files and folders', level: 2 });
  const files = groupStats(runs, 'file');
  const folders = groupStats(runs, 'folder');
  if (files.length === 0) b.add({ type: 'para', spans: [span('No stored result names its test file.')] });
  else {
    const groupTable = (noun: 'File' | 'Folder', list: typeof files, top: number): void => {
      b.add({
        type: 'table',
        caption: `${noun}s by failing results, then flaky results, then test time (latest duration of each test)`,
        columns: [noun, 'Tests', 'Failing', 'Flaky', 'Results', 'Test time'],
        numeric: [1, 2, 3, 4, 5],
        rows: list
          .slice(0, top)
          .map((g) => [cell(span(g.key, { code: true })), cell(span(String(g.tests))), cell(span(String(g.failed), g.failed ? { tone: 'fail' } : {})), cell(span(String(g.flaky), g.flaky ? { tone: 'warn' } : {})), cell(span(String(g.decided))), cell(span(formatMs(g.latestMs)))]),
      });
      if (list.length > top) b.add({ type: 'para', spans: [span(`… and ${list.length - top} more ${noun.toLowerCase()}s`, { tone: 'muted' })] });
    };
    const fileBars = groupChart('file', files);
    if (fileBars) b.add(fileBars);
    groupTable('File', files, 15);
    if (folders.length > 1) {
      const folderBars = groupChart('folder', folders);
      if (folderBars) b.add(folderBars);
      groupTable('Folder', folders, 15);
    }
  }

  b.add({ type: 'heading', text: 'Model cost per test over time', level: 2 });
  if (costs.length === 0) b.add({ type: 'para', spans: [span('No test used a model in the stored runs.')] });
  else {
    const expensive = expensiveChart(b, costs, exists);
    if (expensive) b.add(expensive);
    const named = costs.some((t) => t.models.length > 0);
    const label = modelLabels(runs.map((r) => r.usage?.models ?? []));
    b.add({
      type: 'table',
      caption: 'Model cost per test, oldest run first; ? = cost unknown',
      columns: ['Test', 'Trend', 'Runs', 'Known total', 'Last', 'Unknown', 'Calls', 'Tokens', ...(named ? ['Models'] : [])],
      numeric: [2, 3, 4, 5, 6, 7],
      rows: costs.map((t) => [
        cell(name(t.variantId, t.label)),
        cell(span(sparkline(t.points.map((p) => p.costUsd)), { code: true, nowrap: true, title: t.points.map((p) => formatUsd(p.costUsd)).join(', ') })),
        cell(span(String(t.points.length))),
        // No run with a known cost: "unknown", not a total of $0 (FR-14: unknown is never 0).
        cell(span(t.unknownPoints === t.points.length ? formatUsd(undefined) : formatUsd(t.knownUsd))),
        cell(span(formatUsd(t.points.at(-1)!.costUsd))),
        cell(span(String(t.unknownPoints))),
        cell(span(String(t.points.reduce((n, p) => n + p.modelCalls, 0)))),
        cell(span(t.points.reduce((n, p) => n + p.tokens, 0).toLocaleString('en-US'))),
        ...(named ? [cell(span(t.models.map(label).join(', ') || '—', { code: t.models.length > 0 }))] : []),
      ]),
    });
  }
  return b.build(`e2e insights — ${projectLabel}`);
}
