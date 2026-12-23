// Model summary view (VSF-061): the models a project's stored runs used, as a Doc. Pure.
// Cost rules (FR-14): unknown is "unknown", never 0.
import type { LedgerRun } from '../history/ledger.ts';
import { modelSummary, type ModelTotals } from '../history/modelSummary.ts';
import { callsText, modelLabel, modelLabels, modelNames } from '../model/modelUsage.ts';
import type { VariantId } from '../model/types.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { rankChart, when } from './charts.ts';
import { DocBuilder, cell, span, verdictSpan, type BuiltDoc } from './doc.ts';

const MAX_TESTS = 100;
const MAX_RUNS = 20;
const num = (x: number): string => x.toLocaleString('en-US');
const pct = (rate: number | undefined): string => (rate === undefined ? '—' : `${Math.round(rate * 100)}%`);

function cost(knownUsd: number, unknownRuns: number, calledRuns: number): string {
  if (calledRuns === 0) return '—';
  if (unknownRuns === calledRuns) return formatUsd(undefined);
  return `${formatUsd(knownUsd)}${unknownRuns ? ` + ${unknownRuns} run(s) unknown` : ''}`;
}

export function buildModelsDoc(projectLabel: string, runs: readonly LedgerRun[], exists: (id: VariantId) => boolean): BuiltDoc {
  const b = new DocBuilder();
  const title = `e2e models — ${projectLabel}`;
  const { models, tests, unnamedRuns } = modelSummary(runs);
  const unnamed = `${unnamedRuns} earlier run(s) made model calls but were stored before models were recorded; they are not counted here.`;
  if (models.length === 0) {
    b.add({ type: 'para', spans: [span(runs.length === 0 ? 'No runs recorded yet. Run tests from VS Code; each run is added here.' : `None of the ${runs.length} stored run(s) names a model.`)] });
    if (unnamedRuns) b.add({ type: 'para', spans: [span(unnamed, { tone: 'muted' })] });
    return b.build(title);
  }
  const sum = (f: (m: ModelTotals) => number): number => models.reduce((n, m) => n + f(m), 0);
  const withModels = runs.filter((r) => r.usage?.models?.length);
  const called = withModels.filter((r) => r.usage!.models!.some((m) => m.calls > 0));
  const unknown = called.filter((r) => r.usage!.models!.some((m) => m.calls > 0 && m.costUsd === undefined)).length;
  const bound = (m: ModelTotals): string => (m.upperBound ? '≤' : '');
  b.add({
    type: 'stats',
    items: [
      { label: 'Models', value: String(models.length) },
      { label: 'Runs with models', value: `${withModels.length} / ${runs.length}` },
      { label: 'Model calls', value: num(sum((m) => m.calls)) },
      { label: 'Tokens', value: `${models.some((m) => m.upperBound) ? '≤' : ''}${num(sum((m) => m.inputTokens + m.outputTokens))}` },
      { label: 'Known model cost', value: cost(sum((m) => m.knownUsd), unknown, called.length) },
    ],
  });
  b.add({ type: 'para', spans: [span(`From the last ${runs.length} stored run(s) of ${projectLabel} (${when(runs[0]!.at)} – ${when(runs.at(-1)!.at)}).${unnamedRuns ? ` ${unnamed}` : ''}`, { tone: 'muted' })] });

  const calls = rankChart({
    caption: 'Model calls',
    pointHeader: 'Model',
    series: [{ label: 'Calls', tone: 'accent' }],
    rows: models.filter((m) => m.calls > 0).map((m) => ({ label: modelLabel(m), values: [m.calls], texts: [m.acp ? callsText(m) : num(m.calls)] })),
  });
  if (calls && models.length > 1) b.add(calls);
  b.add({
    type: 'table',
    caption: 'Models, most calls first; replayed steps come from a recording the model made earlier, without a call',
    columns: ['Model', 'Runs', 'Calls', 'Input tokens', 'Output tokens', 'Cost', 'Replayed steps', 'Tests', 'Pass rate', 'Last used'],
    numeric: [1, 2, 3, 4, 5, 6, 7, 8],
    rows: models.map((m) => [
      cell(span(modelLabel(m), { code: true })),
      cell(span(String(m.runs))),
      cell(span(m.acp ? callsText(m) : num(m.calls))),
      cell(span(m.calls === 0 ? '—' : `${bound(m)}${num(m.inputTokens)}`)),
      cell(span(m.calls === 0 ? '—' : `${bound(m)}${num(m.outputTokens)}`)),
      cell(span(cost(m.knownUsd, m.unknownCostRuns, m.runs))),
      cell(span(num(m.replayedSteps))),
      cell(span(String(m.tests))),
      cell(span(pct(m.passRate))),
      cell(span(when(m.lastAt))),
    ]),
  });

  if (models.some((m) => m.acp)) b.add({ type: 'para', spans: [span('ACP: a coding agent such as Claude Code or Codex. It reports prompt turns, not the model requests inside them, so do not compare its turns with the calls of other models; compare tokens.', { tone: 'muted' })] });

  if (tests.length) {
    const label = modelLabels([models]);
    b.add({ type: 'heading', text: 'Tests by model', level: 2 });
    b.add({ type: 'para', spans: [span('A test that used several models in one run counts under each of them.', { tone: 'muted' })] });
    b.add({
      type: 'table',
      caption: 'Results of each test per model',
      columns: ['Test', 'Model', 'Results', 'Pass rate', 'Last'],
      numeric: [2, 3],
      rows: tests.slice(0, MAX_TESTS).map((t) => [
        cell(exists(t.variantId) ? b.link(t.label, { kind: 'reveal', variantId: t.variantId }, 'Reveal in Test Explorer') : span(t.label)),
        cell(span(label(t.model), { code: true })),
        cell(span(String(t.results))),
        cell(span(pct(t.passRate))),
        cell(verdictSpan(t.last)),
      ]),
    });
    if (tests.length > MAX_TESTS) b.add({ type: 'para', spans: [span(`… and ${tests.length - MAX_TESTS} more rows`, { tone: 'muted' })] });
  }

  b.add({ type: 'heading', text: 'Models per run', level: 2 });
  b.add({
    type: 'table',
    caption: 'Runs that used a model, newest first',
    columns: ['Run', 'Profile', 'Models', 'Calls', 'Cost'],
    numeric: [3, 4],
    rows: [...withModels]
      .reverse()
      .slice(0, MAX_RUNS)
      .map((r) => [
        cell(b.link(when(r.at), { kind: 'report', runId: r.id }, 'Open the run report')),
        cell(span(r.profileLabel)),
        cell(span(modelNames(r.usage!.models!), { code: true })),
        cell(span(num(r.usage!.modelCalls))),
        cell(span(r.usage!.modelCalls === 0 ? '—' : formatUsd(r.usage!.costUsd))),
      ]),
  });
  if (withModels.length > MAX_RUNS) b.add({ type: 'para', spans: [span(`… and ${withModels.length - MAX_RUNS} earlier run(s)`, { tone: 'muted' })] });
  return b.build(title);
}
