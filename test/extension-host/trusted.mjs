// Runs inside VS Code with a trusted workspace = the e2e 0.26.1 fixture (fixture/.work/0.26.1).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

const EXT_ID = 'jaktestowac-pl.e2e-test-runner';
const root = () => vscode.workspace.workspaceFolders[0].uri.fsPath;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api() {
  const ext = vscode.extensions.getExtension(EXT_ID);
  assert.ok(ext, 'extension not found');
  return ext.isActive ? ext.exports : ext.activate();
}

async function until(fn, what, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

// Reach the controller's items through the Testing API's public surface: our test command
// exposes states, and the TestItems are checked via the testing view's go-to-test command data.
export const tests = {
  async 'activates and lists the fixture project with all 40 variants'() {
    const e = await api();
    await e.refresh();
    const states = await until(() => {
      const s = e.projectStates();
      return s.length === 1 && s[0].variants === 40 ? s : undefined;
    }, '40 variants');
    assert.equal(states[0].label, 'e2e.config.ts');
    assert.equal(states[0].stale, false);
  },

  async 'a syntax error keeps the last tree marked stale, and it recovers'() {
    const e = await api();
    const broken = join(root(), 'tests', 'zz-broken.e2e.ts');
    writeFileSync(broken, "import { test } from 'e2e';\ntest('broken', async () => {\n");
    try {
      const s = await until(() => e.projectStates().find((p) => p.stale), 'stale state after syntax error');
      assert.equal(s.variants, 40);
      assert.match(s.error, /COLLECTION_ERROR/);
    } finally {
      rmSync(broken, { force: true });
    }
    await until(() => e.projectStates().find((p) => !p.stale && !p.error && p.variants === 40), 'recovery after fix');
  },

  async 'a new test file appears after it is saved, and disappears when deleted'() {
    const e = await api();
    const added = join(root(), 'tests', 'zz-added.e2e.ts');
    writeFileSync(added, "import { test } from 'e2e';\ntest('added later', async () => {});\n");
    try {
      await until(() => e.projectStates().find((p) => p.variants === 42), 'two new variants');
    } finally {
      rmSync(added, { force: true });
    }
    await until(() => e.projectStates().find((p) => p.variants === 40), 'back to 40');
    assert.ok(!existsSync(added));
  },

  async 'run one test on both targets'() {
    const e = await api();
    e.lastResults().clear();
    const test = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
    await e.run([test.id], 'run');
    const states = [...test.children].map(([, c]) => e.lastResults().get(c.id));
    assert.deepEqual(states, ['passed', 'passed']);
    assert.equal(e.lastResults().size, 2, 'nothing else was run');
  },

  async 'run a whole file: every outcome maps to the right native state'() {
    const e = await api();
    e.lastResults().clear();
    const file = e.findItem((i) => i.label === 'tests/outcomes.e2e.ts');
    await e.run([file.id], 'run');
    const state = (label, target) => {
      const t = e.findItem((i) => i.label === label && i.children.size === 2);
      return e.lastResults().get([...t.children].map(([, c]) => c).find((c) => c.label === target).id);
    };
    assert.equal(state('passes', 'wide'), 'passed');
    assert.equal(state('fails on assertion', 'wide'), 'failed');
    assert.equal(state('times out', 'narrow'), 'failed');
    assert.equal(state('is skipped', 'wide'), 'skipped');
    assert.equal(e.lastResults().size, 12);
  },

  async 'sparse selection runs exactly the chosen variants'() {
    const e = await api();
    e.lastResults().clear();
    const leaf = (label, target) => [...e.findItem((i) => i.label === label && i.children.size === 2).children].map(([, c]) => c).find((c) => c.label === target);
    const a = leaf('passes', 'wide');
    const b = leaf('tagged smoke', 'narrow');
    await e.run([a.id, b.id], 'run');
    assert.deepEqual([...e.lastResults().keys()].sort(), [a.id, b.id].sort());
    assert.ok([...e.lastResults().values()].every((s) => s === 'passed'));
  },

  async 'disabled targets are left out of container runs'() {
    const e = await api();
    e.lastResults().clear();
    const projectId = e.projectIds()[0];
    await e.setEnabledTargets(projectId, ['wide']);
    try {
      // tests/outcomes.e2e.ts has 6 tests on 2 targets; with only "wide" enabled, 6 run.
      const file = e.findItem((i) => i.label === 'tests/outcomes.e2e.ts');
      await e.run([file.id], 'run');
      const ran = [...e.lastResults().keys()].map((id) => e.findItem((i) => i.id === id).label);
      assert.equal(ran.length, 6);
      assert.ok(ran.every((label) => label === 'wide'), ran.join(','));
    } finally {
      await e.setEnabledTargets(projectId, undefined);
    }
  },

  async 'cancel mid-run ends the run without false passes'() {
    const e = await api();
    e.lastResults().clear();
    const file = e.findItem((i) => i.label === 'tests/outcomes.e2e.ts');
    const started = Date.now();
    await e.run([file.id], 'run', { cancelAfterMs: 3_000 });
    assert.ok(Date.now() - started < 30_000, 'cancel took too long');
    const states = [...e.lastResults().values()];
    assert.ok(states.includes('skipped'), `expected some unfinished tests, got ${states.join(',')}`);
    const failsWide = [...e.findItem((i) => i.label === 'fails on assertion' && i.children.size === 2).children].map(([, c]) => c).find((c) => c.label === 'wide');
    assert.notEqual(e.lastResults().get(failsWide.id), 'passed');
  },

  async 'cancel during planning settles every included test as skipped'() {
    const e = await api();
    e.lastResults().clear();
    const file = e.findItem((i) => i.label === 'tests/duplicate.e2e.ts');
    await e.run([file.id], 'run', { cancelAfterMs: 50 });
    const states = [...e.lastResults().values()];
    assert.equal(states.length, 2, `expected both variants settled, got ${states.length}`);
    assert.ok(states.every((s) => s === 'skipped'), states.join(','));
  },

  async 'debug profile runs through the JavaScript debugger and reports results'() {
    const e = await api();
    e.lastResults().clear();
    const leaf = [...e.findItem((i) => i.label === 'passes' && i.children.size === 2).children].map(([, c]) => c).find((c) => c.label === 'wide');
    await e.run([leaf.id], 'debug');
    assert.equal(e.lastResults().get(leaf.id), 'passed');
  },

  async 'rerun failed runs only the failed variants, and a failed test has its trace'() {
    const e = await api();
    const file = e.findItem((i) => i.label === 'tests/outcomes.e2e.ts');
    await e.run([file.id], 'run');
    const failed = [...e.lastResults()].filter(([, s]) => s === 'failed').map(([id]) => id).sort();
    assert.ok(failed.length >= 2, `expected failures, got ${failed.length}`);
    const ev = e.evidence(failed[0]);
    assert.ok(ev && ev.trace && ev.trace.endsWith('trace.md'), 'trace.md not found for a failed test');
    assert.ok(ev.screenshots.length > 0, 'screenshot not found for a failed test');
    e.lastResults().clear();
    await vscode.commands.executeCommand('e2eRunner.rerunFailed');
    assert.deepEqual([...e.lastResults().keys()].sort(), failed);
  },

  async 'copy equivalent CLI command gives the exact selection'() {
    const e = await api();
    const leaf = e.findItem((i) => i.label === 'same line A');
    const target = leaf.children.size ? [...leaf.children].map(([, c]) => c).find((c) => c.label === 'wide') : leaf;
    await vscode.commands.executeCommand('e2eRunner.copyCommand', target);
    const text = await vscode.env.clipboard.readText();
    assert.match(text, /npx e2e run tests\/structure\.e2e\.ts:17 --grep '\^same line A\$' --target wide --config e2e\.config\.ts/);
  },

  async 'show test statistics writes JSON and Markdown from a dry run'() {
    const written = await vscode.commands.executeCommand('e2eRunner.showStats');
    const json = written.find((f) => f.endsWith('.json'));
    assert.ok(json && written.some((f) => f.endsWith('.md')), `files: ${written}`);
    const stats = JSON.parse(readFileSync(json, 'utf8'));
    assert.equal(stats.tests, 19);
    assert.equal(stats.variants.total, 40);
    assert.deepEqual(stats.byTag.smoke, { tests: 3, variants: 6 });
    assert.ok(json.includes(join('.e2e', 'stats')));
  },

  async 'continuous run reruns after a save and stops cleanly'() {
    const e = await api();
    e.lastResults().clear();
    const file = e.findItem((i) => i.label === 'tests/duplicate.e2e.ts');
    const path = file.uri.fsPath;
    const original = readFileSync(path, 'utf8');
    const stop = e.startContinuous([file.id]);
    try {
      await until(() => e.lastResults().size === 2, 'first continuous run', 90_000);
      e.lastResults().clear();
      writeFileSync(path, `${original}\n// touched by host test\n`);
      await until(() => e.lastResults().size === 2, 'rerun after save', 90_000);
      assert.ok([...e.lastResults().values()].every((s) => s === 'passed'));
    } finally {
      stop();
      writeFileSync(path, original);
    }
    e.lastResults().clear();
    await sleep(4_000); // the restore above is a save too; nothing may rerun after stop
    assert.equal(e.lastResults().size, 0, 'a rerun happened after continuous run was stopped');
  },

  async 'panel: unchecking a config removes its tests; checking it again restores them'() {
    const e = await api();
    const pid = e.projectIds()[0];
    await e.panelMessage({ type: 'toggleConfig', projectId: pid, enabled: false });
    assert.equal(e.findItem((i) => i.id === pid), undefined, 'project still in the tree');
    assert.equal((await e.panelState()).projects[0].enabled, false);
    await e.panelMessage({ type: 'toggleConfig', projectId: pid, enabled: true });
    await until(() => e.findItem((i) => i.id === pid) && e.projectStates()[0].variants === 40, 'project back with 40 variants');
  },

  async 'panel: a target unchecked in the panel is the same selection as Select Targets'() {
    const e = await api();
    const pid = e.projectIds()[0];
    await e.panelMessage({ type: 'toggleTarget', projectId: pid, target: 'narrow', enabled: false });
    try {
      const state = await e.panelState();
      assert.deepEqual(state.projects[0].targets, [{ name: 'narrow', enabled: false }, { name: 'wide', enabled: true }]);
      e.lastResults().clear();
      await e.run([e.findItem((i) => i.label === 'tests/duplicate.e2e.ts').id], 'run');
      assert.deepEqual([...e.lastResults().keys()].map((id) => e.findItem((i) => i.id === id).label), ['wide']);
    } finally {
      await e.panelMessage({ type: 'toggleTarget', projectId: pid, target: 'narrow', enabled: true });
    }
    assert.ok((await e.panelState()).projects[0].targets.every((t) => t.enabled));
  },

  async 'panel: Show browser makes the next normal run pass --headed --workers 1 and says so'() {
    const e = await api();
    await e.panelMessage({ type: 'setSetting', key: 'showBrowser', value: true });
    try {
      assert.equal((await e.panelState()).settings.showBrowser, true);
      const leaf = [...e.findItem((i) => i.label === 'passes' && i.children.size === 2).children].map(([, c]) => c).find((c) => c.label === 'wide');
      await e.run([leaf.id], 'run');
      const f = e.lastRunFlags();
      assert.deepEqual(f.flags, ['--headed', '--workers', '1']);
      assert.ok(f.notes.some((n) => n.includes('show browser')));
    } finally {
      await e.panelMessage({ type: 'setSetting', key: 'showBrowser', value: false });
    }
  },

  async 'panel: Run tests that use a setup runs only its consumers (the setup runs first)'() {
    const e = await api();
    const state = await e.panelState();
    const setup = state.projects[0].setups.find((s) => s.target === 'wide');
    assert.equal(setup.consumers, 1);
    e.lastResults().clear();
    await e.panelMessage({ type: 'runSetupConsumers', projectId: state.projects[0].id, setupVariantId: setup.variantId });
    const ran = [...e.lastResults()].map(([id, s]) => `${e.findItem((i) => i.id === id).parent?.label ?? ''}>${e.findItem((i) => i.id === id).label}=${s}`).sort();
    // The setup is a dependency: e2e runs it first and its result is reported too. Nothing else runs.
    assert.deepEqual(ran, ['log in>wide=passed', 'uses the saved session>wide=passed']);
  },

  async 'panel: model usage after a locator-only run says no model calls'() {
    const e = await api();
    const state = await e.panelState();
    const u = state.projects[0].usage;
    assert.ok(u, 'no usage recorded for the project');
    assert.equal(u.usage.modelCalls, 0);
    assert.equal(u.topTests.length, 0);
    assert.ok(state.gated.updateSnapshots, 'e2e 0.26 supports --update-snapshots');
  },

  async 'panel: invalid messages are rejected (nodePath is never editable)'() {
    const e = await api();
    const before = vscode.workspace.getConfiguration().inspect('e2eRunner.nodePath')?.workspaceValue;
    await e.panelMessage({ type: 'setSetting', key: 'nodePath', value: 'C:/evil/node.exe' });
    await e.panelMessage({ type: 'setSetting', key: 'saveBeforeRun', value: 'sometimes' });
    assert.equal(vscode.workspace.getConfiguration().inspect('e2eRunner.nodePath')?.workspaceValue, before);
    assert.notEqual(vscode.workspace.getConfiguration().get('e2eRunner.saveBeforeRun'), 'sometimes');
  },

  async 'history: a run is recorded with e2e verdicts and opens as a report with a trace view'() {
    const e = await api();
    const before = e.ledgerRuns().length;
    // "is flaky" fails its first attempt only while the fixture's .flaky-marker is absent (tests/outcomes.e2e.ts).
    rmSync(join(root(), '.flaky-marker'), { force: true });
    const file = e.findItem((i) => i.label === 'tests/outcomes.e2e.ts');
    await e.run([file.id], 'run');
    const runs = await until(() => (e.ledgerRuns().length > before ? e.ledgerRuns() : undefined), 'a ledger entry');
    const last = runs.at(-1);
    const verdicts = Object.values(last.results).map((r) => r.verdict);
    assert.ok(verdicts.includes('flaky'), `no flaky verdict in ${verdicts}`);
    assert.ok(verdicts.includes('timed-out'), `no timed-out verdict in ${verdicts}`);
    assert.equal(Object.keys(last.results).length, 12);
    await vscode.commands.executeCommand('e2eRunner.openReport', last.id);
    const key = `report:${last.id}`;
    const report = await until(() => e.docFor(key), 'the report document');
    assert.match(report.doc.title, /run report/);
    const traceId = [...report.actions].find(([, a]) => a.kind === 'trace')?.[0];
    assert.ok(traceId, 'the report offers no trace for a failed test');
    await e.triggerDocAction(key, traceId);
    const traceKey = await until(() => e.docKeys().find((k) => k.startsWith('trace:')), 'the trace view');
    const trace = await until(() => e.docFor(traceKey), 'the trace document');
    assert.ok(trace.doc.blocks.some((b) => b.type === 'image'), 'trace view shows no screenshot');
    assert.ok([...trace.actions.values()].some((a) => a.kind === 'openLine'), 'trace view has no source link');
  },

  async 'history: compare with the previous run and show insights (flaky test listed and tagged)'() {
    const e = await api();
    const file = e.findItem((i) => i.label === 'tests/outcomes.e2e.ts');
    await e.run([file.id], 'run');
    const last = e.ledgerRuns().at(-1);
    await vscode.commands.executeCommand('e2eRunner.compareWithPrevious', last.id);
    const cmpKey = await until(() => e.docKeys().find((k) => k.startsWith('compare:') && k.endsWith(`:${last.id}`)), 'the comparison view');
    assert.ok(e.docFor(cmpKey).doc.blocks.some((b) => b.type === 'stats'));
    await vscode.commands.executeCommand('e2eRunner.showInsights', last.projectId);
    const ins = await until(() => e.docFor(`insights:${last.projectId}`), 'the insights view');
    assert.ok(ins.doc.blocks.some((b) => b.type === 'table' && b.caption.startsWith('Flaky tests')), 'no flaky table');
    await vscode.commands.executeCommand('e2eRunner.showModels', last.projectId);
    await until(() => e.docFor(`models:${last.projectId}`), 'the model summary view');
    const flakyLeaf = [...e.findItem((i) => i.label === 'is flaky' && i.children.size === 2).children].map(([, c]) => c).find((c) => c.label === 'wide');
    await until(() => flakyLeaf.tags.some((t) => t.id === 'flaky'), 'the flaky tag on "is flaky" [wide]');
  },

  async 'agent runs (ADR 0002): a run writes run.json and frees the lock; an agent run.json is imported'() {
    const e = await api();
    const item = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
    await e.run([item.id], 'run');
    const own = e.ledgerRuns().at(-1);
    const runs = join(root(), '.e2e', 'vscode-runs');
    const ownFile = JSON.parse(readFileSync(join(runs, own.id, 'run.json'), 'utf8'));
    assert.equal(ownFile.source, 'vscode');
    assert.equal(ownFile.id, own.id);
    assert.equal(existsSync(join(runs, '.lock')), false, 'the run lock was not released');
    // A run made by the agent server: a new run folder holding only its run.json.
    const id = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-a9e47e`;
    mkdirSync(join(runs, id), { recursive: true });
    const results = Object.fromEntries(Object.entries(own.results).map(([k, r]) => [k, { ...r, folder: id }]));
    writeFileSync(join(runs, id, 'run.json'), JSON.stringify({ ...own, id, folders: [id], results, at: new Date().toISOString(), source: 'agent' }));
    const imported = await until(() => e.ledgerRuns().find((r) => r.id === id), 'the agent run in the ledger', 20_000);
    assert.equal(imported.source, 'agent');
  },

  async 'agent MCP server (ADR 0002): off by default; once on, installed to global storage and Copy MCP Server Config gives a local-scope command'() {
    await api();
    const cfg = vscode.workspace.getConfiguration();
    // The declared default, not the effective value: a leftover workspace setting in fixture/.work must not fail this.
    const inspected = cfg.inspect('e2eRunner.agentServer');
    assert.equal(inspected?.defaultValue, false, 'the agent server must be off by default');
    const before = inspected?.workspaceValue;
    await cfg.update('e2eRunner.agentServer', true, vscode.ConfigurationTarget.Workspace);
    let text;
    try {
      await vscode.env.clipboard.writeText('');
      await vscode.commands.executeCommand('e2eRunner.copyMcpConfig');
      text = await until(async () => (await vscode.env.clipboard.readText()) || undefined, 'the copied command', 20_000);
    } finally {
      await cfg.update('e2eRunner.agentServer', before, vscode.ConfigurationTarget.Workspace);
    }
    assert.match(text, /^claude mcp add --scope local e2e-runner -- /);
    const server = /'([^']*mcp\.mjs)'|(\S*mcp\.mjs)/.exec(text);
    const path = server[1] ?? server[2];
    assert.ok(existsSync(path), `server not installed at ${path}`);
    assert.ok(existsSync(join(path, '..', 'interrupt-bridge.mjs')), 'the interrupt bridge is not next to the server');
    assert.ok(text.includes(root()), 'the command does not point at the workspace folder');
  },

  async 'CodeLens: Run, Debug and the last result above a test'() {
    const e = await api();
    const item = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
    await e.run([item.id], 'run');
    // The command throws "Illegal argument" when no text model is loaded for the Uri: open it first.
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(item.uri.fsPath));
    const lenses = await until(async () => {
      const l = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', doc.uri);
      return l && l.some((x) => x.range.start.line === item.range.start.line && x.command?.title.startsWith('✓ passed')) ? l : undefined;
    }, 'a last-result lens on "passes"');
    const onLine = lenses.filter((x) => x.range.start.line === item.range.start.line).map((x) => x.command.title);
    assert.deepEqual(onLine.slice(0, 2), ['$(play) Run', '$(debug-alt) Debug']);
    const childLines = lenses.filter((x) => x.command?.title === '$(play) Run' && x.range.start.line === item.range.start.line);
    assert.equal(childLines.length, 1, 'one Run lens per test, not per target');
  },

  async 'budget guard: with a budget and no known model cost the run is not blocked'() {
    const e = await api();
    const cfg = vscode.workspace.getConfiguration();
    await cfg.update('e2eRunner.costBudgetPerRun', 0.01, vscode.ConfigurationTarget.Workspace);
    try {
      e.lastResults().clear();
      const item = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
      await e.run([item.id], 'live');
      assert.deepEqual([...e.lastResults().values()], ['passed', 'passed']);
    } finally {
      await cfg.update('e2eRunner.costBudgetPerRun', undefined, vscode.ConfigurationTarget.Workspace);
    }
  },

  async 'source navigation: a test item points at its declaration'() {
    const e = await api();
    const item = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
    assert.ok(item, 'test item "passes" not found');
    assert.ok(item.uri.fsPath.endsWith(join('tests', 'outcomes.e2e.ts')));
    assert.equal(item.range.start.line, 4); // line 5 in the file, 0-based
    const wide = [...item.children].map(([, c]) => c).find((c) => c.label === 'wide');
    assert.equal(wide.range.start.line, 4);
    const doc = await vscode.workspace.openTextDocument(item.uri);
    assert.match(doc.lineAt(item.range.start.line).text, /test\('passes'/);
  },

  async 'agent run progress shows live in the Test Explorer (VSF-050)'() {
    const e = await api();
    const item = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
    const [wide, narrow] = [...item.children].map(([, c]) => c.id);
    const dir = join(root(), '.e2e', 'vscode-runs', '.agent');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `host-test-${Date.now()}.jsonl`);
    const write = (...events) => writeFileSync(file, events.map((x) => `${JSON.stringify(x)}\n`).join(''), { flag: 'a' });
    const states = (id) => e.agentRunStates().get(id) ?? [];
    e.agentRunStates().clear();
    e.lastResults().clear(); // earlier tests ran these items in VS Code
    try {
      // pid of this VS Code process: alive, so the stale check keeps the run open.
      write({ t: 'plan', ids: [wide, narrow, 'p::not-a-test'], label: 'Run', pid: process.pid });
      await until(() => states(wide).includes('enqueued') && states(narrow).includes('enqueued'), 'queued', 20_000);
      write({ t: 'started', id: wide });
      await until(() => states(wide).includes('started'), 'running', 20_000);
      write({ t: 'result', id: wide, r: { state: 'failed', message: 'boom', expected: 'a', actual: 'b', durationMs: 5 } }, { t: 'end', cancelled: false });
      await until(() => states(wide).includes('failed') && states(narrow).includes('errored'), 'result and end', 20_000);
      assert.deepEqual(states(wide), ['enqueued', 'started', 'failed']);
      assert.deepEqual(states(narrow), ['enqueued', 'errored'], 'a test with no result in a run that was not cancelled is errored, never a silent skip');
      assert.equal(e.lastResults().get(wide), undefined, 'the mirror does not feed VS Code run results');
    } finally {
      rmSync(file, { force: true });
    }
  },

  async 'new commands are registered: Open HTML Report, Update e2e, Update e2e (Dry Run) (VSF-057, VSF-058)'() {
    await api();
    const all = new Set(await vscode.commands.getCommands(true));
    for (const id of ['e2eRunner.openHtmlReport', 'e2eRunner.updateE2e', 'e2eRunner.updateE2eDryRun']) assert.ok(all.has(id), id);
  },

  async 'root HTML report: a run from VS Code with htmlReporter() updates .e2e/report.html, links into its run folder (VSF-056)'() {
    const e = await api();
    const config = join(root(), 'e2e.config.ts');
    const original = readFileSync(config, 'utf8');
    const rootReport = join(root(), '.e2e', 'report.html');
    rmSync(rootReport, { force: true });
    // --reporter list,json replaces only built-in reporters; a reporter object from the config keeps running (cli.mdx).
    const withReporter = `import { htmlReporter } from '@e2e-dev/html-reporter';\n${original.replace('export default defineConfig({', "export default defineConfig({\n  reporters: ['list', htmlReporter()],")}`;
    assert.notEqual(withReporter, original, 'the fixture config changed shape; update this scenario');
    try {
      writeFileSync(config, withReporter);
      await e.refresh();
      await until(() => e.projectStates()[0]?.variants === 40 && !e.projectStates()[0]?.stale, 'relisted with the reporter');
      e.lastResults().clear();
      const test = e.findItem((i) => i.label === 'passes' && i.children.size === 2);
      await e.run([test.id], 'run');
      assert.deepEqual([...test.children].map(([, c]) => e.lastResults().get(c.id)), ['passed', 'passed']);
      const html = await until(() => (existsSync(rootReport) ? readFileSync(rootReport, 'utf8') : undefined), '.e2e/report.html', 20_000);
      const open = '<script id="e2e-report" type="application/json">';
      const at = html.indexOf(open) + open.length;
      assert.ok(at > open.length, 'the copied page holds the report payload');
      const payload = JSON.parse(html.slice(at, html.indexOf('</script>', at)));
      assert.equal(payload.media.mode, 'link');
      const m = /^vscode-runs\/([^/]+)\/results$/.exec(payload.media.base);
      assert.ok(m, `media.base points into a run folder: ${payload.media.base}`);
      assert.ok(existsSync(join(root(), '.e2e', 'vscode-runs', m[1], 'report.html')), 'the run folder holds the page it was copied from');
      assert.ok(payload.report.run.results.length >= 2, 'the page shows the run that just finished');
    } finally {
      writeFileSync(config, original);
      await e.refresh();
      await until(() => e.projectStates()[0]?.variants === 40 && !e.projectStates()[0]?.stale, 'relisted without the reporter');
    }
  },
};
