// VSF-056: after a run started from the extension, the project's root `.e2e/` HTML report shows that
// run, as it does after a CLI run. The extension passes `--output .e2e/vscode-runs/<runId>`, so the
// HTML reporter (`@e2e-dev/html-reporter` 0.0.4, `reporter.js` renderReport) writes the page into the
// run folder. The page is one file with a JSON payload in `<script id="e2e-report">`; screenshots and
// videos are linked as `payload.media.base` + artifact path, relative to the page. Copying the page
// to `.e2e/` therefore only needs `media.base` re-pointed at the run folder. `resultsDir` and
// `traces` are relative to the project root and stay valid. Facts: ADR 0001 §VSF-056.
import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { ownedPath } from './evidence.ts';
import { findHtmlPage, realDir, type HtmlReport } from './htmlReport.ts';
import { e2eRoot, runsRoot } from './runPaths.ts';

const OPEN = '<script id="e2e-report" type="application/json">';
const CLOSE = '</script>';

/**
 * Pages above this are not copied: parsing them would hold the extension host for seconds. A page with
 * linked media is the template (~0.5 MB) plus the report, so only embedded media gets near it.
 */
export const MAX_COPY_BYTES = 64 * 1024 * 1024;

const toPosix = (p: string): string => p.split(sep).join('/');

/**
 * The page with its payload's `media.base` re-pointed from `fromDir` to `toDir`, or undefined when the
 * page holds no readable payload (then it is not copied: a copy with broken links helps nobody).
 * Pages with embedded or no media are returned unchanged.
 */
export function rebaseReportPage(html: string, fromDir: string, toDir: string): string | undefined {
  const start = html.indexOf(OPEN);
  if (start < 0 || html.indexOf(OPEN, start + OPEN.length) >= 0) return undefined;
  const from = start + OPEN.length;
  // `<` is escaped inside the payload, so the first `</script>` after it closes it.
  const end = html.indexOf(CLOSE, from);
  if (end < 0) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(html.slice(from, end));
  } catch {
    return undefined;
  }
  if (typeof payload !== 'object' || payload === null) return undefined;
  const media = (payload as { media?: unknown }).media;
  if (typeof media !== 'object' || media === null) return undefined;
  const m = media as { mode?: unknown; base?: unknown };
  if (m.mode !== 'link') return html;
  if (typeof m.base !== 'string') return undefined;
  const target = resolve(fromDir, ...m.base.split('/'));
  const base = toPosix(relative(toDir, target)) || '.';
  const next = { ...(payload as object), media: { ...m, base } };
  return html.slice(0, from) + JSON.stringify(next).replaceAll('<', '\\u003c') + html.slice(end);
}

/** The HTML report in one run folder (a real folder inside vscode-runs, a regular file in it). */
function runReport(runsDir: string, folderId: string): HtmlReport | undefined {
  const dir = join(runsDir, folderId);
  return ownedPath(runsDir, dir) && realDir(dir) ? findHtmlPage(dir) : undefined;
}

/**
 * The HTML report of a recorded run: the page in the last of its run folders (`folderIds` in run
 * order, as the run ledger records them) that has one. Used for the root `.e2e` copy and the run
 * history's Open HTML Report button.
 */
export function lastRunPage(projectRoot: string, folderIds: readonly string[]): HtmlReport | undefined {
  const runsDir = runsRoot(projectRoot);
  if (!realDir(e2eRoot(projectRoot)) || !ownedPath(e2eRoot(projectRoot), runsDir) || !realDir(runsDir)) return undefined;
  for (let i = folderIds.length - 1; i >= 0; i--) {
    const page = runReport(runsDir, folderIds[i]!);
    if (page) return page;
  }
  return undefined;
}

/** Writes `target` (in `dir`): a new, unique temp file ('wx' never writes through a planted file or link), then one rename. */
export async function replacePage(dir: string, target: string, html: string): Promise<void> {
  const tmp = join(dir, `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, html, { flag: 'wx' });
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export type RootReportOutcome = { copied: string; from: string } | { skipped: string; quiet?: true };

/**
 * Copies the HTML report of the last run folder that has one (`folderIds` in run order, as the run
 * ledger records them) to `<projectRoot>/.e2e/<same file name>`, with its media links re-pointed.
 * Never follows a link out of the project: `.e2e`, the run folders and an existing target must be real.
 */
export async function updateRootReport(projectRoot: string, folderIds: readonly string[], maxBytes = MAX_COPY_BYTES): Promise<RootReportOutcome> {
  const e2eDir = e2eRoot(projectRoot);
  if (!realDir(e2eDir)) return { skipped: 'no .e2e folder', quiet: true };
  const page = lastRunPage(projectRoot, folderIds);
  if (!page) return { skipped: 'the run wrote no HTML report', quiet: true };
  if (page.size > maxBytes) return { skipped: `${page.path} is ${Math.round(page.size / 1024 / 1024)} MB; open it from the run folder` };

  const target = join(e2eDir, basename(page.path));
  try {
    if (lstatSync(target).isSymbolicLink()) return { skipped: `${target} is a link; not replaced` };
  } catch {
    // no target yet
  }
  const html = rebaseReportPage(await readFile(page.path, 'utf8'), dirname(page.path), e2eDir);
  if (html === undefined) return { skipped: `${page.path} holds no report data the extension can read` };
  await replacePage(e2eDir, target, html);
  return { copied: target, from: page.path };
}

/** The run-end hook: off by the setting, or no project root → nothing. */
export function rootReportAfterRun(enabled: boolean, projectRoot: string | undefined, folderIds: readonly string[]): Promise<RootReportOutcome> | undefined {
  return enabled && projectRoot ? updateRootReport(projectRoot, folderIds) : undefined;
}
