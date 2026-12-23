// VSF-061: the models block in e2e's HTML report page.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { addModelsToReport, withModelsBlock } from '../../../src/artifacts/reportModels.ts';
import { updateRootReport } from '../../../src/artifacts/rootReport.ts';
import type { ModelUsage } from '../../../src/model/results.ts';

const PAYLOAD = '{"report":{"title":"a \\u003cdiv id=\\"root\\">"},"media":{"mode":"link","base":"results"}}';
const page = `<!doctype html><html><head></head><body>\n    <div id="root"></div>\n    <script id="e2e-report" type="application/json">${PAYLOAD}</script></body></html>`;
const model = (over: Partial<ModelUsage> = {}): ModelUsage => ({ name: 'openrouter/nemotron:free', calls: 2, inputTokens: 1500, outputTokens: 120, replayedSteps: 0, costUsd: 0.0042, ...over });
const usage = (models: ModelUsage[]) => ({ models });

const base = mkdtempSync(join(tmpdir(), 'e2e-reportmodels-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const runFolder = (html?: string): { root: string; dir: string } => {
  const root = join(base, `p${n++}`);
  const dir = join(root, '.e2e', 'vscode-runs', 'R');
  mkdirSync(dir, { recursive: true });
  if (html !== undefined) writeFileSync(join(dir, 'report.html'), html);
  return { root, dir };
};

describe('withModelsBlock', () => {
  test('the block goes before the app; the rest of the page is unchanged', () => {
    const out = withModelsBlock(page, usage([model()]))!;
    const start = out.indexOf('<section id="e2e-runner-models"');
    const end = out.indexOf('</section>') + '</section>'.length;
    assert.ok(start > out.indexOf('<body>') && end < out.indexOf('<div id="root">'));
    assert.equal(out.slice(0, start) + out.slice(end).trimStart(), page);
    assert.match(out, /<code>openrouter\/nemotron:free<\/code> <span>2 calls · 1,500 in \/ 120 out tokens · estimated \$0\.0042<\/span>/);
  });

  test('unknown cost is never 0; a free model is $0; replayed steps are not calls; upper bounds are marked', () => {
    const { costUsd: _c, ...noCost } = model({ calls: 1 });
    assert.match(withModelsBlock(page, usage([noCost]))!, />1 call · .* · cost unknown</);
    assert.match(withModelsBlock(page, usage([model({ costUsd: 0 })]))!, /estimated \$0\.0000/);
    const { costUsd: _d, ...replay } = model({ calls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 4 });
    assert.match(withModelsBlock(page, usage([replay]))!, /<span>4 recorded steps replayed<\/span>/);
    assert.match(withModelsBlock(page, usage([model({ upperBound: true }), model({ name: 'exact' })]))!, /≤1,500 in \/ ≤120 out.*>exact<\/code> <span>2 calls · 1,500 in/);
  });

  test('an ACP agent is marked and has turns, not calls', () => {
    assert.match(withModelsBlock(page, usage([model({ acp: true })]))!, /<code>openrouter\/nemotron:free \(ACP\)<\/code> <span>2 turns · /);
  });

  test('a model name cannot add markup', () => {
    const out = withModelsBlock(page, usage([model({ name: 'x/<img src=x onerror="a()">&' })]))!;
    assert.ok(!out.includes('<img'));
    assert.ok(out.includes('x/&#60;img src=x onerror=&#34;a()&#34;&#62;&#38;'));
  });

  test('no models, an unknown page, two mounts, a page that has the block → undefined', () => {
    assert.equal(withModelsBlock(page, usage([])), undefined);
    assert.equal(withModelsBlock('<html></html>', usage([model()])), undefined);
    assert.equal(withModelsBlock(page + page, usage([model()])), undefined);
    assert.equal(withModelsBlock(withModelsBlock(page, usage([model()]))!, usage([model()])), undefined);
  });
});

describe('addModelsToReport', () => {
  test('the run page gets the block, no temp file stays, and the root copy carries it', async () => {
    const { root, dir } = runFolder(page);
    assert.equal(await addModelsToReport(root, 'R', usage([model()])), true);
    assert.deepEqual(readdirSync(dir), ['report.html']);
    await updateRootReport(root, ['R']);
    const copy = readFileSync(join(root, '.e2e', 'report.html'), 'utf8');
    assert.match(copy, /id="e2e-runner-models"/);
    assert.match(copy, /"base":"vscode-runs\/R\/results"/);
  });

  test('no page, or no models → false and nothing is written', async () => {
    const none = runFolder();
    assert.equal(await addModelsToReport(none.root, 'R', usage([model()])), false);
    assert.deepEqual(readdirSync(none.dir), []);
    const { root, dir } = runFolder(page);
    assert.equal(await addModelsToReport(root, 'R', usage([])), false);
    assert.equal(readFileSync(join(dir, 'report.html'), 'utf8'), page);
  });

  test('a run folder that is a junction out of the project is not written to', async () => {
    const { root } = runFolder();
    const outside = join(base, `outside${n++}`);
    mkdirSync(outside);
    writeFileSync(join(outside, 'report.html'), page);
    symlinkSync(outside, join(root, '.e2e', 'vscode-runs', 'J'), 'junction');
    assert.equal(await addModelsToReport(root, 'J', usage([model()])), false);
    assert.equal(readFileSync(join(outside, 'report.html'), 'utf8'), page);
  });
});
