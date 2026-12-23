// runSession (ADR 0002, 3a) with a fake adapter over the real fixture listing: the confirmation
// steps, the run lock, ledger + run.json, and that refused runs never start e2e.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { RunLocks, lockPath } from '../../../src/artifacts/runLock.ts';
import { readRunFiles } from '../../../src/history/runFiles.ts';
import type { ModelUsage, NormalizedRun } from '../../../src/model/results.ts';
import type { Selection } from '../../../src/model/selection.ts';
import type { ProjectContext, TestVariant, VariantId } from '../../../src/model/types.ts';
import type { RunRequest } from '../../../src/runner/e2eAdapter.ts';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';
import { PROFILES } from '../../../src/testing/profiles.ts';
import { runSession, type SessionInput, type SessionPorts } from '../../../src/testing/runSession.ts';

const PID = 'P';
const all = parseListOutput(readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8'), PID);
const tests = all.filter((v) => v.kind === 'test' && v.disposition === 'run' && !v.serialId && !v.session);
const a = tests[0]!;
const b = tests.find((v) => v.file !== a.file)!;

const base = mkdtempSync(join(tmpdir(), 'e2e-session-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

interface Harness {
  input: SessionInput;
  ports: SessionPorts;
  calls: { results: Map<VariantId, string>; skipped: VariantId[]; text: string[]; runs: RunRequest[]; asked: string[] };
}

function harness(opts: { preflightExtra?: TestVariant[]; profile?: string; answers?: Partial<Record<'widening' | 'live' | 'budget', boolean>>; policy?: 'wait' | 'fail'; locks?: RunLocks; include?: TestVariant[]; models?: ModelUsage[]; html?: string; failedStep?: { api: string; label: string } } = {}): Harness {
  const root = join(base, `p${n++}`);
  mkdirSync(root);
  const include = opts.include ?? [a];
  const calls: Harness['calls'] = { results: new Map(), skipped: [], text: [], runs: [], asked: [] };
  const context: ProjectContext = { id: PID, rootPath: root, configPath: join(root, 'e2e.config.ts'), e2eVersion: '0.26.1', cliEntry: '', nodeExecutable: process.execPath };
  const adapter: SessionInput['adapter'] = {
    preflight: async (_ctx: ProjectContext, _s: Selection) => [...include, ...(opts.preflightExtra ?? [])],
    run: async (_ctx, request) => {
      calls.runs.push(request);
      mkdirSync(join(root, request.outputDir), { recursive: true });
      if (opts.html !== undefined) writeFileSync(join(root, request.outputDir, 'report.html'), opts.html);
      const report: NormalizedRun = {
        status: 'failed',
        exitCode: 1,
        results: include.map((v, i) => ({ frameworkId: v.frameworkId, verdict: i === 0 ? 'failed' : 'passed', attempts: [], artifacts: [], ...(i === 0 ? { message: 'boom', ...(opts.failedStep ? { failedStep: opts.failedStep } : {}) } : {}) })),
        runErrors: [],
        rejectedArtifacts: [],
        usage: { modelCalls: 0, inputTokens: 0, outputTokens: 0, upperBound: false, incomplete: false, models: opts.models ?? [] },
      };
      return { exitCode: 1, aborted: false, durationMs: 5, report, stderrTail: '' };
    },
  };
  const answer = (k: 'widening' | 'live' | 'budget'): Promise<boolean> => {
    calls.asked.push(k);
    return Promise.resolve(opts.answers?.[k] ?? true);
  };
  const ports: SessionPorts = {
    append: (t) => void calls.text.push(t),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    started: () => {},
    enqueued: () => {},
    result: (id, r) => void calls.results.set(id, r.state),
    skip: (ids) => void calls.skipped.push(...ids),
    fail: () => {},
    confirmWidening: () => answer('widening'),
    confirmLive: () => answer('live'),
    ...(opts.answers && 'budget' in opts.answers ? { confirmBudget: () => answer('budget') } : {}),
  };
  const profile = PROFILES.find((p) => p.id === (opts.profile ?? 'run'))!;
  const input: SessionInput = {
    project: { id: PID, label: 'fixture', rootPath: root, configPath: context.configPath },
    context,
    adapter,
    variants: all,
    include: include.map((v) => v.id),
    exclude: [],
    profile,
    flags: profile.flags,
    notes: [],
    bridgePath: '',
    signal: new AbortController().signal,
    at: '2026-12-04T10:00:00.000Z',
    liveConfirmThreshold: 0,
    discoveryTimeoutMs: 1000,
    locks: opts.locks ?? new RunLocks('agent'),
    lockPolicy: opts.policy ?? 'fail',
    source: 'agent',
  };
  return { input, ports, calls };
}

describe('runSession', () => {
  test('VSF-061: when the run ends, run.json and the HTML page of its folder name the models', async () => {
    const models: ModelUsage[] = [{ name: 'openai/a', calls: 1, inputTokens: 10, outputTokens: 2, replayedSteps: 0 }];
    const h = harness({ models, html: '<body><div id="root"></div></body>' });
    const r = await runSession(h.input, h.ports);
    assert.ok(r.kind === 'ran' && r.ledger);
    const root = h.input.context.rootPath;
    assert.deepEqual(readRunFiles(root, PID)[0]!.usage!.models, models);
    assert.match(readFileSync(join(root, '.e2e', 'vscode-runs', r.ledger.id, 'report.html'), 'utf8'), /openai\/a/);
  });

  test('VSF-061: a failure while adding the models is logged and the run still ends normally', async () => {
    const h = harness({ models: [{ name: 'openai/a', calls: 1, inputTokens: 1, outputTokens: 1, replayedSteps: 0 }], html: '<div id="root">' });
    const warned: string[] = [];
    h.ports.log = {
      info: (m) => {
        if (m.includes('models added')) throw new Error('disk gone');
      },
      warn: (m) => void warned.push(m),
      error: () => {},
    };
    const r = await runSession(h.input, h.ports);
    assert.ok(r.kind === 'ran' && r.ledger);
    assert.ok(warned.some((m) => /could not add the models to the HTML report: disk gone/.test(m)), warned.join());
  });

  test('an exact run maps results, writes run.json with its source and frees the lock', async () => {
    const h = harness({ include: [a, b] });
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind, 'ran');
    assert.equal(h.calls.runs.length > 0, true);
    assert.equal(h.calls.results.get(a.id), 'failed');
    assert.equal(h.calls.results.get(b.id), 'passed');
    const files = readRunFiles(h.input.context.rootPath, PID);
    assert.equal(files.length, 1);
    assert.equal(files[0]!.source, 'agent');
    assert.equal(files[0]!.results[a.id]!.verdict, 'failed');
    assert.equal(r.kind === 'ran' && r.ledger?.id, files[0]!.id);
    assert.equal(existsSync(lockPath(h.input.context.rootPath)), false);
  });

  test('a failed step without a source in the report (Windows) is placed at its line in the test file', async () => {
    const v = all.find((x) => x.titlePath.at(-1) === 'fails on assertion')!;
    const h = harness({ include: [v], failedStep: { api: 'expect.toHaveText', label: 'locator("h1")' } });
    mkdirSync(join(h.input.context.rootPath, 'tests'));
    writeFileSync(join(h.input.context.rootPath, v.file), readFileSync(new URL('../../../fixture/project/tests/outcomes.e2e.ts', import.meta.url)));
    const places: unknown[] = [];
    await runSession(h.input, { ...h.ports, result: (_id, r) => void places.push([r.failedAt?.file, r.failedAt?.line]) });
    assert.deepEqual(places, [['tests/outcomes.e2e.ts', 12]]);
  });

  test('a widened plan that is not approved never starts e2e', async () => {
    const h = harness({ preflightExtra: [b], answers: { widening: false } });
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind, 'refused');
    assert.equal(r.kind === 'refused' && r.step, 'widening');
    assert.deepEqual(h.calls.runs, []);
    assert.deepEqual(h.calls.skipped, [a.id]);
  });

  test('live above the threshold asks; a refusal never starts e2e', async () => {
    const h = harness({ profile: 'live', answers: { live: false } });
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind === 'refused' && r.step, 'live');
    assert.deepEqual(h.calls.asked, ['live']);
    assert.deepEqual(h.calls.runs, []);
  });

  test('live at or below the threshold only adds a note', async () => {
    const h = harness({ profile: 'live' });
    h.input.liveConfirmThreshold = 5;
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind, 'ran');
    assert.deepEqual(h.calls.asked, []);
    assert.ok(h.calls.text.some((t) => t.startsWith('Live mode:')));
  });

  test('the budget guard can refuse', async () => {
    const h = harness({ answers: { budget: false } });
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind === 'refused' && r.step, 'budget');
    assert.deepEqual(h.calls.runs, []);
  });

  test("policy 'fail' refuses while another process holds the lock, naming the holder", async () => {
    const h = harness();
    const other = new RunLocks('vscode', { pid: 4242, alive: () => true });
    const held = other.tryAcquire(h.input.context.rootPath, 'theirs');
    assert.ok(held.ok);
    h.input.locks = new RunLocks('agent', { alive: () => true });
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind === 'refused' && r.step, 'locked');
    assert.equal(r.kind === 'refused' && r.holder?.owner, 'vscode');
    assert.deepEqual(h.calls.runs, []);
    if (held.ok) held.release();
  });

  test("policy 'wait' stops waiting when the run is cancelled", async () => {
    const ac = new AbortController();
    const h = harness({ policy: 'wait' });
    h.input.signal = ac.signal;
    const other = new RunLocks('agent', { pid: 4243, alive: () => true });
    const held = other.tryAcquire(h.input.context.rootPath, 'theirs');
    assert.ok(held.ok);
    h.input.locks = new RunLocks('vscode', { alive: () => true });
    setTimeout(() => ac.abort(), 50);
    const r = await runSession(h.input, h.ports);
    assert.equal(r.kind === 'ran' && r.cancelled, true);
    assert.deepEqual(h.calls.runs, []);
    assert.ok(h.calls.text.some((t) => t.includes('started by a coding agent')));
    if (held.ok) held.release();
  });
});
