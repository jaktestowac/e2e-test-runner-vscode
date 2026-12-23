// FR-14 usage parsing.
// - Real captures (locator-only fixture, no model): no usage.
// - Model and cache blocks in "models (blocks from live runs)" are copied from live e2e 0.26.0 reports.
// - SYNTHETIC agent steps: built here from the shapes in e2e 0.26's report-v1.schema.json
//   ($defs.step, stepMetrics, stepCache, model, usage).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';
import { runUsage, testUsage } from '../../../src/runner/adapters/v0_26/usageContract.ts';
import { formatRunUsage, formatTestUsage } from '../../../src/stats/usageFormat.ts';

const out = resolve('/p/.e2e/vscode-runs/r');
const real = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url), 'utf8');

const agentStep = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  index: 0,
  kind: 'agent',
  api: 'agent.act',
  label: 'click the Log in link',
  source: { file: 'tests/a.e2e.ts', line: 5, column: 3 },
  status: 'passed',
  startedAt: '2026-12-04T10:00:00.000Z',
  durationMs: 1200,
  events: [],
  artifacts: [],
  metrics: { modelCalls: 2, actionSteps: 1, observationBytes: 100, contextBytes: 200, ledgerBytes: 50 },
  cache: { mode: 'missed', replayedActions: 0, totalActions: 1 },
  model: {
    provider: 'anthropic',
    model: 'claude-x',
    endpoint: 'provider-default',
    adapterVersion: '1',
    policyVersion: '1',
    calls: 2,
    tokenAccounting: 'provider',
    peakTokensPerCall: 900,
    inputTokens: 1500,
    outputTokens: 120,
    cacheReadTokens: 300,
    estimatedCostUsd: 0.0042,
  },
  ...over,
});

function synthetic(mutate: (doc: any) => void): ReturnType<typeof parseReport> {
  const doc = JSON.parse(real);
  mutate(doc);
  return parseReport(JSON.stringify(doc), out);
}
const firstPassed = (doc: any) => doc.run.results.find((r: any) => r.status === 'passed' && r.attempts?.length);

describe('usage (real locator-only captures)', () => {
  test('no agent steps → no per-test usage, run says no model calls', () => {
    for (const name of ['run-report.json', 'run-report-linux.json']) {
      const run = parseReport(readFileSync(new URL(`../../fixtures/contracts/0.26.1/${name}`, import.meta.url), 'utf8'), out);
      assert.ok(run.results.every((r) => r.usage === undefined), name);
      assert.equal(run.usage.modelCalls, 0);
      assert.equal(run.usage.modelTokens, 0); // real run.usage.modelTokens is 0
      assert.equal(formatRunUsage(run.usage), 'Model usage: no model calls.');
    }
  });
});

describe('usage (SYNTHETIC, schema-shaped)', () => {
  test('one live agent step: calls, tokens, prompt cache, cost, model', () => {
    let fid = '';
    const run = synthetic((doc) => {
      const r = firstPassed(doc);
      fid = r.id;
      r.attempts[0].steps.push(agentStep());
      doc.run.usage.modelTokens = 1620;
      doc.run.usage.estimatedCostUsd = 0.0042;
    });
    const u = run.results.find((r) => r.frameworkId === fid)!.usage!;
    assert.deepEqual({ ...u }, { agentSteps: 1, replayedSteps: 0, liveSteps: 1, modelCalls: 2, inputTokens: 1500, outputTokens: 120, cacheReadTokens: 300, cacheWriteTokens: 0, costUsd: 0.0042, upperBound: false, models: [{ name: 'anthropic/claude-x', calls: 2, inputTokens: 1500, outputTokens: 120, replayedSteps: 0, costUsd: 0.0042 }], incomplete: false });
    assert.equal(run.usage.costUsd, 0.0042);
    assert.equal(formatTestUsage(u), 'usage: 1 agent step(s): 0 replayed, 1 live · 2 model call(s) · 1,500 in / 120 out tokens · prompt cache 300 read / 0 written · estimated $0.0042 · anthropic/claude-x');
    assert.match(formatRunUsage(run.usage), /2 model call\(s\) · 1,500 in \/ 120 out tokens · run total 1,620 tokens · estimated cost \$0\.0042/);
  });

  test('a replayed step makes no model call and has no model block', () => {
    const run = synthetic((doc) => {
      firstPassed(doc).attempts[0].steps.push(agentStep({ metrics: { modelCalls: 0, actionSteps: 1, observationBytes: 1, contextBytes: 1, ledgerBytes: 1 }, cache: { mode: 'self-finalized', replayedActions: 1, totalActions: 1 }, model: undefined }));
    });
    const u = run.results.find((r) => r.usage)!.usage!;
    assert.equal(u.replayedSteps, 1);
    assert.equal(u.modelCalls, 0);
    assert.equal(u.costUsd, undefined);
    assert.equal(u.incomplete, false);
  });

  test('cost missing on any step that called a model → cost unknown, never a partial sum', () => {
    const run = synthetic((doc) => {
      const steps = firstPassed(doc).attempts[0].steps;
      steps.push(agentStep());
      const noCost = agentStep();
      delete (noCost.model as Record<string, unknown>)['estimatedCostUsd'];
      steps.push(noCost);
    });
    const u = run.results.find((r) => r.usage)!.usage!;
    assert.equal(u.modelCalls, 4);
    assert.equal(u.costUsd, undefined);
    assert.equal(run.usage.costUsd, undefined);
    assert.match(formatTestUsage(u), /cost unknown/);
    assert.match(formatRunUsage(run.usage), /cost unknown/);
  });

  test('adapter upper-bound accounting is marked with ≤', () => {
    const run = synthetic((doc) => {
      firstPassed(doc).attempts[0].steps.push(agentStep({ model: { ...agentStep().model, tokenAccounting: 'adapter-upper-bound' } }));
    });
    assert.match(formatTestUsage(run.results.find((r) => r.usage)!.usage!), /≤1,500 in \/ ≤120 out/);
  });

  test('usage in a retried attempt is summed across attempts', () => {
    const run = synthetic((doc) => {
      const flaky = doc.run.results.find((r: any) => r.status === 'flaky');
      flaky.attempts[0].steps.push(agentStep());
      flaky.attempts[1].steps.push(agentStep());
    });
    assert.equal(run.results.find((r) => r.usage)!.usage!.modelCalls, 4);
  });

  test('agent steps of a serial member count toward that member', () => {
    let id = '';
    const run = synthetic((doc) => {
      const g = doc.run.serialGroups.find((x: any) => x.targetId === 'wide');
      const m = g.attempts[0].members[0];
      m.steps.push(agentStep());
      id = doc.run.results.find((r: any) => r.testId === m.testId && r.targetId === 'wide').id;
    });
    assert.equal(run.results.find((r) => r.frameworkId === id)!.usage?.modelCalls, 2);
    assert.equal(run.results.filter((r) => r.usage).length, 1);
  });

  test('malformed usage marks it incomplete and never breaks result mapping', () => {
    const run = synthetic((doc) => {
      firstPassed(doc).attempts[0].steps.push(agentStep({ metrics: 'oops', model: { provider: 'x', inputTokens: -5 } }));
    });
    const r = run.results.find((x) => x.usage)!;
    assert.equal(r.verdict, 'passed');
    assert.equal(r.usage!.incomplete, true);
    assert.match(formatTestUsage(r.usage!), /\(incomplete\)/);
  });
});

describe('models (blocks from live runs)', () => {
  // The same four agent.act steps and one agent.assert, first with an empty replay cache, then with a full one.
  const NAME = 'openrouter/nvidia/nemotron-3.5-super-vl:free';
  const live = (calls: number, inputTokens: number, outputTokens: number, over: Record<string, unknown> = {}) =>
    agentStep({
      metrics: { modelCalls: calls },
      cache: undefined,
      model: { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', endpoint: 'provider-default', adapterVersion: 'executor/e2e-default-agent@2', policyVersion: 'e2e-default-agent/2', calls, tokenAccounting: 'provider', inputTokens, outputTokens, peakTokensPerCall: 11558, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0 },
      ...over,
    });
  const replayed = (actions: number, over: Record<string, unknown> = {}) =>
    agentStep({ metrics: { modelCalls: 0 }, model: undefined, cache: { mode: 'self-finalized', replayedActions: actions, totalActions: actions, recordedBy: { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' }, write: 'kept' }, ...over });

  test('cold cache: calls and tokens per model; a free model costs 0, not unknown', () => {
    const missed = { cache: { mode: 'missed', reason: 'no-entry', replayedActions: 0, totalActions: 0, write: 'saved' } };
    const u = testUsage([[live(5, 53496, 627, missed), live(2, 21029, 434, missed), live(5, 69247, 578, missed), live(3, 35819, 1344, missed), live(1, 2518, 322)]])!;
    assert.deepEqual(u.models, [{ name: NAME, calls: 16, inputTokens: 182109, outputTokens: 3305, replayedSteps: 0, costUsd: 0 }]);
  });

  test('warm cache: replayed steps name the model that recorded them', () => {
    const u = testUsage([[replayed(4), replayed(3), replayed(5), replayed(5), live(1, 2524, 319)]])!;
    assert.deepEqual(u.models, [{ name: NAME, calls: 1, inputTokens: 2524, outputTokens: 319, replayedSteps: 4, costUsd: 0 }]);
    const only = testUsage([[replayed(4)]])!;
    assert.deepEqual(only.models, [{ name: NAME, calls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 1 }]);
    assert.match(formatTestUsage(only), /nemotron-3\.5-super-vl:free \(replayed\)$/);
  });

  test('a missed cache entry does not count its recording model; a run merges its tests', () => {
    const other = { provider: 'openai', model: 'old' };
    const u = testUsage([[live(1, 10, 1, { cache: { mode: 'missed', reason: 'gap', replayedActions: 1, totalActions: 2, recordedBy: other } })]])!;
    assert.deepEqual(u.models.map((m) => m.name), [NAME]);
    const run = runUsage({}, [u, testUsage([[replayed(4)]])!]);
    assert.deepEqual(run.models.map((m) => [m.name, m.calls, m.replayedSteps]), [[NAME, 1, 1]]);
  });

  test('calls without a model block are listed, so the models add up to the calls', () => {
    const u = testUsage([[agentStep(), agentStep({ model: undefined })]])!;
    assert.deepEqual(u.models.map((m) => [m.name, m.calls, m.costUsd]), [['(model not reported)', 2, undefined], ['anthropic/claude-x', 2, 0.0042]]);
    assert.equal(u.modelCalls, 4);
  });

  test('an unreadable call count is a call: the model has no partial cost and is not "replayed"', () => {
    const { estimatedCostUsd: _c, ...noCost } = agentStep().model;
    const broken = agentStep({ metrics: {}, model: { ...noCost, calls: 'x' } });
    assert.equal(testUsage([[agentStep(), broken]])!.models[0]!.costUsd, undefined);
    assert.equal(testUsage([[broken]])!.models[0]!.calls, 1);
  });

  test('only the model with upper-bound tokens is marked', () => {
    const u = testUsage([[agentStep(), agentStep({ model: { ...agentStep().model, model: 'b', tokenAccounting: 'adapter-upper-bound' } })]])!;
    assert.deepEqual(u.models.map((m) => [m.name, m.upperBound]), [['anthropic/b', true], ['anthropic/claude-x', undefined]]);
  });

  test('ACP agents are marked by step version, judgment provider and recording; others are not', () => {
    const acpOf = (model: Record<string, unknown>): unknown => testUsage([[agentStep({ model: { ...agentStep().model, ...model } })]])!.models[0]!.acp;
    const claude = '@agentclientprotocol/claude-agent-acp';
    assert.equal(acpOf({ provider: claude, model: 'sonnet', adapterVersion: 'executor/claude-code@1' }), true); // live block
    assert.equal(acpOf({ provider: claude, model: 'sonnet', adapterVersion: 'executor/1' }), true);
    assert.equal(acpOf({ provider: 'codex', adapterVersion: 'executor/codex@1' }), true);
    assert.equal(acpOf({ provider: 'some-agent', adapterVersion: 'executor/acp@1' }), true);
    assert.equal(acpOf({ adapterVersion: 'executor/e2e-default-agent@2' }), undefined); // e2e's own agent
    assert.equal(acpOf({ adapterVersion: 'ai-sdk/0.26.0' }), undefined);
    assert.equal(acpOf({ adapterVersion: 'executor/acp-like@1' }), undefined);
    const recorded = testUsage([[replayed(1, { cache: { mode: 'self-finalized', replayedActions: 1, totalActions: 1, recordedBy: { provider: claude, model: 'sonnet' } } })]])!;
    assert.equal(recorded.models[0]!.acp, true);
    assert.match(formatTestUsage(recorded), /claude-agent-acp\/sonnet \(ACP\) \(replayed\)$/);
  });

  test('a name is one line and capped', () => {
    const u = testUsage([[agentStep({ model: { ...agentStep().model, provider: 'a\nb', model: 'x'.repeat(500) } })]])!;
    assert.equal(u.models[0]!.name.length, 200);
    assert.ok(u.models[0]!.name.startsWith('a b/x'));
  });
});

describe('usage edge cases (SYNTHETIC steps)', () => {
  const metrics = (modelCalls: unknown) => ({ modelCalls, actionSteps: 1, observationBytes: 1, contextBytes: 1, ledgerBytes: 1 });

  test('no agent steps, or only non-agent and broken entries → no usage', () => {
    assert.equal(testUsage([]), undefined);
    assert.equal(testUsage([[], []]), undefined);
    assert.equal(testUsage([[null, 'agent', { kind: 'locator' }, { kind: 'Agent' }]]), undefined);
  });

  test('live vs replayed: cache mode decides, then model calls', () => {
    const u = testUsage([[
      agentStep({ cache: { mode: 'agent-concluded', replayedActions: 1, totalActions: 1 } }),
      agentStep({ cache: undefined }), // no cache record, model called → live
      agentStep({ cache: { mode: 'something-new' } }), // unknown mode, model called → live
      agentStep({ cache: undefined, metrics: metrics(0), model: undefined }), // no cache, no call → neither
    ]])!;
    assert.equal(u.agentSteps, 4);
    assert.equal(u.replayedSteps, 1);
    assert.equal(u.liveSteps, 2);
  });

  test('a model call without a model block → incomplete and cost unknown', () => {
    const u = testUsage([[agentStep({ model: undefined })]])!;
    assert.equal(u.modelCalls, 2);
    assert.equal(u.incomplete, true);
    assert.equal(u.costUsd, undefined);
  });

  test('model calls that are not a non-negative integer → incomplete, not counted', () => {
    for (const calls of [-1, 1.5, '2', null]) {
      const u = testUsage([[agentStep({ metrics: metrics(calls) })]])!;
      assert.equal(u.modelCalls, 0, String(calls));
      assert.equal(u.incomplete, true, String(calls));
    }
  });

  test('optional cache tokens may be missing; required tokens may not', () => {
    const { cacheReadTokens: _r, ...noCacheTokens } = agentStep().model;
    const fine = testUsage([[agentStep({ model: noCacheTokens })]])!;
    assert.equal(fine.cacheReadTokens, 0);
    assert.equal(fine.incomplete, false);
    const { outputTokens: _o, ...noOutput } = agentStep().model;
    assert.equal(testUsage([[agentStep({ model: noOutput })]])!.incomplete, true);
  });

  test('cache write tokens are summed', () => {
    const step = agentStep({ model: { ...agentStep().model, cacheWriteTokens: 40 } });
    assert.equal(testUsage([[step, step]])!.cacheWriteTokens, 80);
  });

  test('a zero cost is a known cost, not a missing one', () => {
    const free = agentStep({ model: { ...agentStep().model, estimatedCostUsd: 0 } });
    assert.equal(testUsage([[free]])!.costUsd, 0);
  });

  test('a negative or non-numeric cost counts as missing', () => {
    for (const cost of [-0.01, '0.01', null]) {
      assert.equal(testUsage([[agentStep({ model: { ...agentStep().model, estimatedCostUsd: cost } })]])!.costUsd, undefined, String(cost));
    }
  });

  test('models are listed once each, sorted; one without a provider is listed as not reported', () => {
    const named = (provider: unknown, model: unknown) => agentStep({ model: { ...agentStep().model, provider, model } });
    const u = testUsage([[named('openai', 'b'), named('anthropic', 'a'), named('openai', 'b')], [named(undefined, 'c')]])!;
    assert.deepEqual(u.models.map((m) => [m.name, m.calls]), [['(model not reported)', 2], ['anthropic/a', 2], ['openai/b', 4]]);
    assert.equal(u.agentSteps, 4);
  });

  test('upper-bound accounting on any step marks the whole test', () => {
    const u = testUsage([[agentStep(), agentStep({ model: { ...agentStep().model, tokenAccounting: 'adapter-upper-bound' } })]])!;
    assert.equal(u.upperBound, true);
  });

  describe('runUsage', () => {
    const one = testUsage([[agentStep()]])!;
    const noCost = testUsage([[agentStep({ model: undefined })]])!;

    test('no run.usage block and no agent tests → zeros, no totals, no cost', () => {
      assert.deepEqual({ ...runUsage({}, []) }, { modelCalls: 0, inputTokens: 0, outputTokens: 0, upperBound: false, incomplete: false, models: [] });
    });

    test('run totals are copied only when they are non-negative integers', () => {
      assert.deepEqual([runUsage({ usage: { modelTokens: 10, modelCachedTokens: 4 } }, [])].map((u) => [u.modelTokens, u.modelCachedTokens]), [[10, 4]]);
      const bad = runUsage({ usage: { modelTokens: -1, modelCachedTokens: 1.5 } }, []);
      assert.equal(bad.modelTokens, undefined);
      assert.equal(bad.modelCachedTokens, undefined);
    });

    test("e2e's own run cost wins over the per-test sum, even when a test has no cost", () => {
      assert.equal(runUsage({ usage: { estimatedCostUsd: 1 } }, [one, noCost]).costUsd, 1);
    });

    test('without a run cost, the sum is used only if every agent test has a cost', () => {
      assert.equal(runUsage({}, [one, one]).costUsd, 0.0084);
      assert.equal(runUsage({}, [one, noCost]).costUsd, undefined);
    });

    test('incomplete and upper-bound tests mark the run', () => {
      const u = runUsage({}, [one, noCost]);
      assert.equal(u.incomplete, true);
      assert.equal(u.modelCalls, 4);
      const upper = testUsage([[agentStep({ model: { ...agentStep().model, tokenAccounting: 'adapter-upper-bound' } })]])!;
      assert.equal(runUsage({}, [one, upper]).upperBound, true);
      assert.equal(runUsage({}, [one]).upperBound, false);
    });
  });
});
