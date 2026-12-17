// Finds the HTML report (`@e2e-dev/html-reporter`) in a project's `.e2e/` folder or in a run folder.
// The reporter writes `report.html` by default and any name through its `outputFile` option
// (`index.html` in projects seen so far), so both are looked for and the newer one wins. Only a
// regular file inside the real folder counts: a symbolic link or junction (the file or the folder
// itself) is not followed out of the project.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { ownedPath } from './evidence.ts';
import { e2eRoot } from './runPaths.ts';

export const HTML_REPORT_NAMES = ['index.html', 'report.html'] as const;

export interface HtmlReport {
  path: string;
  mtimeMs: number;
  size: number;
}

/** True when `dir` is a real directory, not a link to one. */
export function realDir(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** The newest HTML report directly in `dir` (the caller has checked `dir` itself). */
export function findHtmlPage(dir: string): HtmlReport | undefined {
  let best: HtmlReport | undefined;
  for (const name of HTML_REPORT_NAMES) {
    const path = join(dir, name);
    if (!ownedPath(dir, path)) continue;
    try {
      const st = lstatSync(path);
      if (!st.isFile()) continue;
      if (!best || st.mtimeMs > best.mtimeMs) best = { path, mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      // Removed between the checks: not a report.
    }
  }
  return best;
}

/** The newest HTML report directly in `<projectRoot>/.e2e/`, or undefined when there is none. */
export function findHtmlReport(projectRoot: string): HtmlReport | undefined {
  const dir = e2eRoot(projectRoot);
  return realDir(dir) ? findHtmlPage(dir) : undefined;
}

/** The roots that have a report, each with it (order kept). */
export function withHtmlReports<T extends { rootPath: string }>(roots: readonly T[], find: (root: string) => HtmlReport | undefined = findHtmlReport): (T & { report: HtmlReport })[] {
  return roots.flatMap((r) => {
    const report = find(r.rootPath);
    return report ? [{ ...r, report }] : [];
  });
}
