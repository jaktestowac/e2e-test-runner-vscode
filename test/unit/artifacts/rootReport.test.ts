import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { lastRunPage, rebaseReportPage, rootReportAfterRun, updateRootReport } from '../../../src/artifacts/rootReport.ts';

// The page shape written by @e2e-dev/html-reporter 0.0.4 (dist/payload.js embedPayload): the built
// page holds `<script id="e2e-report" type="application/json">` with JSON.stringify(payload), `<`
// escaped as \u003c. Links are media.base + artifact path, relative to the page (reporter.js pageMedia).
const page = (payload: unknown): string =>
  `<!doctype html><html><head><script type="module">app()</script></head><body><div id="root"></div><script id="e2e-report" type="application/json">${JSON.stringify(payload).replaceAll('<', '\\u003c')}</script></body></html>`;
const payloadOf = (html: string): { media: { mode: string; base?: string }; resultsDir: string; report: { title: string } } => {
  const open = '<script id="e2e-report" type="application/json">';
  const s = html.indexOf(open) + open.length;
  return JSON.parse(html.slice(s, html.indexOf('</script>', s)));
};
const LINKED = { report: { title: 'a </script><b>x</b>' }, media: { mode: 'link', base: 'results' }, resultsDir: '.e2e/vscode-runs/R/results', traces: {}, sources: {} };

const base = mkdtempSync(join(tmpdir(), 'e2e-rootreport-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const project = (): string => {
  const root = join(base, `p${n++}`);
  mkdirSync(join(root, '.e2e', 'vscode-runs'), { recursive: true });
  return root;
};
const runWithReport = (root: string, id: string, mtimeSec: number, name = 'report.html', payload: unknown = LINKED): string => {
  const dir = join(root, '.e2e', 'vscode-runs', id);
  mkdirSync(join(dir, 'results'), { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, page(payload));
  utimesSync(p, mtimeSec, mtimeSec);
  return p;
};

describe('rebaseReportPage', () => {
  test('link mode: base re-pointed from the run folder to .e2e; everything else unchanged', () => {
    const from = join('/p', '.e2e', 'vscode-runs', '20261217T120000-abcdef');
    const out = rebaseReportPage(page(LINKED), from, join('/p', '.e2e'))!;
    const p = payloadOf(out);
    assert.equal(p.media.base, 'vscode-runs/20261217T120000-abcdef/results');
    assert.equal(p.resultsDir, LINKED.resultsDir);
    assert.equal(p.report.title, LINKED.report.title);
    assert.ok(!out.slice(out.indexOf('e2e-report')).includes('</script><b>'), 'a title cannot close the script element');
    assert.ok(out.startsWith('<!doctype html><html><head><script type="module">app()</script>'));
  });

  test('a base with .. (outputFile elsewhere) resolves against the page folder', () => {
    const out = rebaseReportPage(page({ ...LINKED, media: { mode: 'link', base: '../x/results' } }), join('/p', '.e2e', 'a'), join('/p', '.e2e'))!;
    assert.equal(payloadOf(out).media.base, 'x/results');
  });

  test('embed and none modes are copied unchanged', () => {
    for (const media of [{ mode: 'embed', files: {} }, { mode: 'none' }]) {
      const html = page({ ...LINKED, media });
      assert.equal(rebaseReportPage(html, '/a', '/b'), html);
    }
  });

  test('no payload, two payloads, bad JSON, link without base, the unfilled template → undefined', () => {
    assert.equal(rebaseReportPage('<html></html>', '/a', '/b'), undefined);
    assert.equal(rebaseReportPage(page(LINKED) + page(LINKED), '/a', '/b'), undefined);
    assert.equal(rebaseReportPage('<script id="e2e-report" type="application/json">{nope</script>', '/a', '/b'), undefined);
    assert.equal(rebaseReportPage(page({ media: { mode: 'link' } }), '/a', '/b'), undefined);
    assert.equal(rebaseReportPage(page('__E2E_REPORT_PAYLOAD__'), '/a', '/b'), undefined);
  });
});

describe('updateRootReport', () => {
  test('copies the run report to .e2e/ under its own name, links re-pointed, no temp file left', async () => {
    const root = project();
    const src = runWithReport(root, '20261217T120000-aaaaaa', 1_000);
    const r = await updateRootReport(root, ['20261217T120000-aaaaaa']);
    assert.deepEqual(r, { copied: join(root, '.e2e', 'report.html'), from: src });
    assert.equal(payloadOf(readFileSync(join(root, '.e2e', 'report.html'), 'utf8')).media.base, 'vscode-runs/20261217T120000-aaaaaa/results');
    assert.deepEqual(
      readdirSync(join(root, '.e2e')).filter((f) => f.endsWith('.tmp')),
      [],
    );
  });

  test('several invocations: the last folder in run order with a report wins, not the newest file time', async () => {
    const root = project();
    runWithReport(root, 'A', 3_000);
    const last = runWithReport(root, 'B', 1_000);
    mkdirSync(join(root, '.e2e', 'vscode-runs', 'C'));
    const r = await updateRootReport(root, ['A', 'B', 'C']);
    assert.ok('copied' in r);
    assert.equal(r.from, last);
  });

  test('index.html in the run folder → .e2e/index.html; an older root report is replaced', async () => {
    const root = project();
    writeFileSync(join(root, '.e2e', 'index.html'), 'old CLI report');
    runWithReport(root, 'R', 1_000, 'index.html');
    await updateRootReport(root, ['R']);
    assert.match(readFileSync(join(root, '.e2e', 'index.html'), 'utf8'), /vscode-runs\/R\/results/);
    assert.equal(existsSync(join(root, '.e2e', 'report.html')), false);
  });

  test('no report in the run (no reporter, crash) → quiet skip, root report untouched', async () => {
    const root = project();
    writeFileSync(join(root, '.e2e', 'report.html'), 'previous');
    mkdirSync(join(root, '.e2e', 'vscode-runs', 'R'), { recursive: true });
    assert.deepEqual(await updateRootReport(root, ['R', 'missing']), { skipped: 'the run wrote no HTML report', quiet: true });
    assert.equal(readFileSync(join(root, '.e2e', 'report.html'), 'utf8'), 'previous');
    assert.deepEqual(await updateRootReport(join(base, 'nothing-here'), ['R']), { skipped: 'no .e2e folder', quiet: true });
  });

  test('an unreadable page is not copied (logged, not quiet)', async () => {
    const root = project();
    const dir = join(root, '.e2e', 'vscode-runs', 'R');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'report.html'), '<html>no payload</html>');
    const r = await updateRootReport(root, ['R']);
    assert.ok('skipped' in r && /no report data/.test(r.skipped) && !r.quiet);
    assert.equal(existsSync(join(root, '.e2e', 'report.html')), false);
  });

  test('a page over the size cap is not read or copied', async () => {
    const root = project();
    runWithReport(root, 'R', 1_000);
    const r = await updateRootReport(root, ['R'], 10);
    assert.ok('skipped' in r && /open it from the run folder/.test(r.skipped));
    assert.equal(existsSync(join(root, '.e2e', 'report.html')), false);
  });

  test('a folder id that leaves vscode-runs is ignored', async () => {
    const root = project();
    mkdirSync(join(root, 'evil'), { recursive: true });
    writeFileSync(join(root, 'evil', 'report.html'), page(LINKED));
    assert.deepEqual(await updateRootReport(root, ['../../evil']), { skipped: 'the run wrote no HTML report', quiet: true });
  });

  test('a run folder that is a junction out of the project is not read (runs on Windows without rights)', async () => {
    const root = project();
    const outside = join(base, `outside${n++}`);
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'report.html'), page(LINKED));
    symlinkSync(outside, join(root, '.e2e', 'vscode-runs', 'J'), 'junction');
    assert.deepEqual(await updateRootReport(root, ['J']), { skipped: 'the run wrote no HTML report', quiet: true });
  });

  test('a target that is a junction is not replaced', async () => {
    const root = project();
    runWithReport(root, 'R', 1_000);
    const elsewhere = join(base, `dir${n++}`);
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(root, '.e2e', 'report.html'), 'junction');
    const r = await updateRootReport(root, ['R']);
    assert.ok('skipped' in r && /is a link/.test(r.skipped));
  });

  test('.e2e as a junction → skipped, nothing written through it', async () => {
    const target = join(base, `t${n++}`);
    mkdirSync(join(target, 'vscode-runs', 'R'), { recursive: true });
    writeFileSync(join(target, 'vscode-runs', 'R', 'report.html'), page(LINKED));
    const root = join(base, `p${n++}`);
    mkdirSync(root);
    symlinkSync(target, join(root, '.e2e'), 'junction');
    assert.deepEqual(await updateRootReport(root, ['R']), { skipped: 'no .e2e folder', quiet: true });
    assert.equal(existsSync(join(target, 'report.html')), false);
  });
});

describe('lastRunPage (run history button)', () => {
  test('the last folder in run order with a page; none → undefined', () => {
    const root = project();
    const first = runWithReport(root, 'A', 3_000);
    mkdirSync(join(root, '.e2e', 'vscode-runs', 'B'));
    assert.equal(lastRunPage(root, ['A', 'B'])?.path, first, 'B has no page, so A');
    const second = runWithReport(root, 'C', 1_000, 'index.html');
    assert.equal(lastRunPage(root, ['A', 'B', 'C'])?.path, second);
    assert.equal(lastRunPage(root, ['B']), undefined);
    assert.equal(lastRunPage(root, []), undefined);
  });

  test('folders removed by Clean Old Runs, or no .e2e at all → undefined', () => {
    const root = project();
    runWithReport(root, 'A', 1_000);
    rmSync(join(root, '.e2e', 'vscode-runs', 'A'), { recursive: true });
    assert.equal(lastRunPage(root, ['A']), undefined);
    assert.equal(lastRunPage(join(base, 'nowhere'), ['A']), undefined);
  });

  test('a folder id leaving vscode-runs or a junction out of the project is not used', () => {
    const root = project();
    mkdirSync(join(root, 'evil'), { recursive: true });
    writeFileSync(join(root, 'evil', 'report.html'), page(LINKED));
    const outside = join(base, `out${n++}`);
    mkdirSync(outside);
    writeFileSync(join(outside, 'report.html'), page(LINKED));
    symlinkSync(outside, join(root, '.e2e', 'vscode-runs', 'J'), 'junction');
    assert.equal(lastRunPage(root, ['../../evil', 'J']), undefined);
  });
});

describe('rootReportAfterRun (e2eRunner.updateRootReport)', () => {
  test('off → nothing runs and nothing is written', async () => {
    const root = project();
    runWithReport(root, 'R', 1_000);
    assert.equal(rootReportAfterRun(false, root, ['R']), undefined);
    assert.equal(existsSync(join(root, '.e2e', 'report.html')), false);
  });

  test('on → copies; unknown project → nothing', async () => {
    const root = project();
    runWithReport(root, 'R', 1_000);
    assert.equal(rootReportAfterRun(true, undefined, ['R']), undefined);
    const r = await rootReportAfterRun(true, root, ['R']);
    assert.ok(r && 'copied' in r);
    assert.equal(existsSync(join(root, '.e2e', 'report.html')), true);
  });
});
