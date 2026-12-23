// VSF-061: the models of a run at the top of e2e's HTML report. The page (`@e2e-dev/html-reporter` 0.0.4)
// names a model only inside an expanded step, so after a run the extension adds a small block to the
// page in that run's folder (which it owns: `--output .e2e/vscode-runs/<runId>`). The root `.e2e` copy
// (rootReport.ts) is made from that page and carries the block along. The page's own data is not changed.
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { callsText, modelLabel } from '../model/modelUsage.ts';
import type { ModelUsage, RunUsage } from '../model/results.ts';
import { formatUsd } from '../stats/usageFormat.ts';
import { MAX_COPY_BYTES, lastRunPage, replacePage } from './rootReport.ts';

/** Where the page's app mounts; the block goes in front of it, so the app never touches it. */
const MOUNT = '<div id="root">';
const BLOCK_ID = 'e2e-runner-models';

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (x: number): string => x.toLocaleString('en-US');

function modelRow(m: ModelUsage): string {
  const bound = m.upperBound ? '≤' : '';
  const parts: string[] = [];
  if (m.calls > 0) parts.push(callsText(m), `${bound}${n(m.inputTokens)} in / ${bound}${n(m.outputTokens)} out tokens`, m.costUsd === undefined ? 'cost unknown' : `estimated ${formatUsd(m.costUsd)}`);
  if (m.replayedSteps > 0) parts.push(`${n(m.replayedSteps)} recorded ${m.replayedSteps === 1 ? 'step' : 'steps'} replayed`);
  return `<li><code>${escapeHtml(modelLabel(m))}</code> <span>${parts.join(' · ')}</span></li>`;
}

/** The page with the models block, or undefined when it already has one or is not a page we know. */
export function withModelsBlock(html: string, usage: Pick<RunUsage, 'models'>): string | undefined {
  const at = html.indexOf(MOUNT);
  if (usage.models.length === 0 || at < 0 || html.indexOf(MOUNT, at + MOUNT.length) >= 0 || html.includes(`id="${BLOCK_ID}"`)) return undefined;
  // `currentColor` and the page's own fonts: the block follows the page's light/dark switch.
  const css =
    `#${BLOCK_ID}{max-width:90rem;margin:0 auto;padding:1rem 1.5rem 0;font:.875rem/1.5 var(--font-sans,system-ui,sans-serif)}` +
    `#${BLOCK_ID} h2{margin:0;font-size:.875rem;font-weight:600}` +
    `#${BLOCK_ID} ul{margin:.25rem 0 0;padding:0;list-style:none}` +
    `#${BLOCK_ID} code{font-family:var(--font-code,monospace);overflow-wrap:anywhere}` +
    `#${BLOCK_ID} span{opacity:.75}`;
  const rows = usage.models.map(modelRow).join('');
  const block = `<section id="${BLOCK_ID}" aria-label="Models used in this run" title="Added by e2e Test Runner for VS Code"><style>${css}</style><h2>Models used in this run</h2><ul>${rows}</ul></section>\n    `;
  return html.slice(0, at) + block + html.slice(at);
}

/** Adds the models to the HTML report in one run folder. False when there is no page or nothing to add. */
export async function addModelsToReport(projectRoot: string, runId: string, usage: Pick<RunUsage, 'models'>): Promise<boolean> {
  if (usage.models.length === 0) return false;
  const page = lastRunPage(projectRoot, [runId]);
  if (!page || page.size > MAX_COPY_BYTES) return false;
  const html = withModelsBlock(await readFile(page.path, 'utf8'), usage);
  if (html === undefined) return false;
  await replacePage(dirname(page.path), page.path, html);
  return true;
}
