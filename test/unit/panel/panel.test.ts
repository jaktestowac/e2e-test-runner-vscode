import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { agentServerStatus, allowedWhenUntrusted, parseMessage, type PanelMessage } from '../../../src/panel/panelModel.ts';
import { effectiveRun } from '../../../src/testing/runOptions.ts';
import { UsageStore, combineRunUsage } from '../../../src/stats/usageStore.ts';
import type { RunUsage, TestUsage } from '../../../src/model/results.ts';

describe('effectiveRun', () => {
  const off = { showBrowser: false, updateSnapshotsNextRun: false };
  test('nothing on: profile flags unchanged, no notes', () => {
    assert.deepEqual(effectiveRun('run', [], off), { flags: [], notes: [], consumedOneShot: false });
  });
  test('show browser: Run gets --headed --workers 1; Debug keeps its single --workers', () => {
    assert.deepEqual(effectiveRun('run', [], { ...off, showBrowser: true }).flags, ['--headed', '--workers', '1']);
    assert.deepEqual(effectiveRun('debug', ['--workers', '1'], { ...off, showBrowser: true }).flags, ['--workers', '1', '--headed']);
    assert.match(effectiveRun('run', [], { ...off, showBrowser: true }).notes[0]!, /show browser/);
  });
  test('show browser does not touch Headed, Strict or Live', () => {
    for (const [id, flags] of [['headed', ['--headed']], ['strict', ['--strict-cache']], ['live', ['--no-cache']]] as const) {
      assert.deepEqual(effectiveRun(id, flags, { ...off, showBrowser: true }).flags, [...flags]);
    }
  });
  test('update snapshots is one-shot and noted', () => {
    const r = effectiveRun('strict', ['--strict-cache'], { ...off, updateSnapshotsNextRun: true });
    assert.deepEqual(r.flags, ['--strict-cache', '--update-snapshots']);
    assert.equal(r.consumedOneShot, true);
    assert.match(r.notes[0]!, /this run only/);
  });
});

describe('parseMessage', () => {
  const ok = (m: unknown): PanelMessage => {
    const r = parseMessage(m);
    assert.ok(!('error' in r), JSON.stringify(r));
    return r as PanelMessage;
  };
  test('accepts well-formed messages', () => {
    ok({ type: 'ready' });
    ok({ type: 'toggleConfig', projectId: 'p', enabled: false });
    ok({ type: 'toggleTarget', projectId: 'p', target: 'wide', enabled: true });
    ok({ type: 'setSetting', key: 'saveBeforeRun', value: 'always' });
    ok({ type: 'setSetting', key: 'liveConfirmThreshold', value: 10 });
    ok({ type: 'setSetting', key: 'showBrowser', value: true });
    ok({ type: 'command', command: 'doctor' });
    ok({ type: 'runSetupConsumers', projectId: 'p', setupVariantId: 'v' });
  });
  test('rejects anything else', () => {
    const bad: unknown[] = [
      null,
      'x',
      [],
      { type: 'nope' },
      { type: 'setSetting', key: 'nodePath', value: '/evil/node' }, // executable overrides are never editable from the panel
      { type: 'setSetting', key: 'saveBeforeRun', value: 'sometimes' },
      { type: 'setSetting', key: 'liveConfirmThreshold', value: -1 },
      { type: 'setSetting', key: 'liveConfirmThreshold', value: 1.5 },
      { type: 'setSetting', key: 'showBrowser', value: 'true' },
      { type: 'command', command: 'workbench.action.terminal.new' },
      { type: 'toggleConfig', projectId: '', enabled: true },
      { type: 'toggleTarget', projectId: 'p', target: 'x'.repeat(300), enabled: true },
    ];
    for (const m of bad) assert.ok('error' in parseMessage(m), JSON.stringify(m));
  });
  test('Restricted Mode allows only read-only and trust actions', () => {
    assert.equal(allowedWhenUntrusted({ type: 'command', command: 'manageTrust' }), true);
    assert.equal(allowedWhenUntrusted({ type: 'command', command: 'openSettings' }), true);
    assert.equal(allowedWhenUntrusted({ type: 'command', command: 'doctor' }), false);
    assert.equal(allowedWhenUntrusted({ type: 'setSetting', key: 'showBrowser', value: true }), false);
    assert.equal(allowedWhenUntrusted({ type: 'runSetupConsumers', projectId: 'p', setupVariantId: 'v' }), false);
  });
  test('agent server: the toggle and copy command are accepted, but never in Restricted Mode', () => {
    ok({ type: 'setSetting', key: 'agentServer', value: true });
    ok({ type: 'command', command: 'copyMcpConfig' });
    assert.ok('error' in parseMessage({ type: 'setSetting', key: 'agentServer', value: 'on' }));
    assert.equal(allowedWhenUntrusted({ type: 'setSetting', key: 'agentServer', value: true }), false);
    assert.equal(allowedWhenUntrusted({ type: 'command', command: 'copyMcpConfig' }), false);
  });
});

describe('agentServerStatus', () => {
  test('off wins; then trust; then Node', () => {
    assert.equal(agentServerStatus(false, true, true), 'off');
    assert.equal(agentServerStatus(true, false, true), 'needsTrust');
    assert.equal(agentServerStatus(true, true, false), 'noNode');
    assert.equal(agentServerStatus(true, true, true), 'offered');
  });
});

describe('combineRunUsage', () => {
  const ru = (over: Partial<RunUsage>): RunUsage => ({ modelCalls: 0, inputTokens: 0, outputTokens: 0, upperBound: false, incomplete: false, models: [], ...over });
  test('sums batches; cost only when every batch has it', () => {
    const both = combineRunUsage([ru({ modelCalls: 1, inputTokens: 10, modelTokens: 11, costUsd: 0.01 }), ru({ modelCalls: 2, inputTokens: 20, modelTokens: 22, costUsd: 0.02 })]);
    assert.equal(both.modelCalls, 3);
    assert.equal(both.modelTokens, 33);
    assert.ok(Math.abs(both.costUsd! - 0.03) < 1e-9);
    assert.equal(combineRunUsage([ru({ costUsd: 0.01 }), ru({ modelCalls: 1 })]).costUsd, undefined);
    assert.equal(combineRunUsage([]).costUsd, undefined);
  });
});

describe('UsageStore', () => {
  const tu = (over: Partial<TestUsage>): TestUsage => ({ agentSteps: 1, replayedSteps: 0, liveSteps: 1, modelCalls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, upperBound: false, models: [], incomplete: false, ...over });
  const ru = (over: Partial<RunUsage>): RunUsage => ({ modelCalls: 0, inputTokens: 0, outputTokens: 0, upperBound: false, incomplete: false, models: [], ...over });

  test('last run per project, top tests by cost then tokens, replayed vs live', () => {
    const s = new UsageStore();
    s.record('p', 't1', ru({ modelCalls: 3, inputTokens: 600, outputTokens: 60, costUsd: 0.02 }), [
      { variantId: 'a', label: 'A', usage: tu({ costUsd: 0.005 }) },
      { variantId: 'b', label: 'B', usage: tu({ costUsd: 0.015, replayedSteps: 2, liveSteps: 0 }) },
      { variantId: 'c', label: 'C', usage: tu({ modelCalls: 0, inputTokens: 0, outputTokens: 0, replayedSteps: 1, liveSteps: 0 }) },
    ]);
    const last = s.lastFor('p')!;
    assert.deepEqual(last.topTests.map((t) => t.variantId), ['b', 'a']);
    assert.equal(last.replayedSteps, 3); // a 0 + b 2 + c 1
    assert.equal(last.liveSteps, 1); // a 1 + b 0 + c 0
  });

  test('session total sums; one unknown-cost run with calls makes the total unknown; reset clears', () => {
    const s = new UsageStore();
    s.record('p', 't1', ru({ modelCalls: 2, inputTokens: 100, outputTokens: 10, costUsd: 0.01, modelCachedTokens: 5 }), []);
    s.record('p', 't2', ru({}), []); // locator-only run: no calls, cost stays known
    assert.deepEqual(s.sessionTotal(), { runs: 2, modelCalls: 2, inputTokens: 100, outputTokens: 10, cachedTokens: 5, costUsd: 0.01, upperBound: false });
    s.record('q', 't3', ru({ modelCalls: 1, inputTokens: 50, outputTokens: 5 }), []); // calls, no cost
    assert.equal(s.sessionTotal().costUsd, undefined);
    s.resetSession();
    assert.deepEqual(s.sessionTotal(), { runs: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, upperBound: false });
  });
});
