// Contract tests: real report.json captured from e2e 0.26.1 (SPIKE-01) on Windows and Linux.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { describe, test } from 'node:test';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';
import { ContractError } from '../../../src/runner/adapters/v0_26/listContract.ts';

const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/contracts/0.26.1/${name}`, import.meta.url), 'utf8');
const out = resolve('/proj/.e2e/vscode-runs/r1');
const titleOf = (raw: string): Map<string, string> => {
  const map = new Map<string, string>();
  for (const r of JSON.parse(raw).run.results) map.set(r.id, `${r.targetId}:${r.titlePath.join(' > ')}`);
  return map;
};

for (const name of ['run-report.json', 'run-report-linux.json']) {
  describe(`captured report ${name}`, () => {
    const raw = fixture(name);
    const run = parseReport(raw, out);
    const titles = titleOf(raw);
    const by = (t: string) => run.results.find((r) => titles.get(r.frameworkId) === t)!;

    test('run status and all selected results', () => {
      assert.equal(run.status, 'failed');
      assert.equal(run.exitCode, 1);
      assert.equal(run.results.length, 40);
      assert.deepEqual(run.runErrors, []);
    });

    test('verdicts match the framework', () => {
      assert.equal(by('wide:passes').verdict, 'passed');
      assert.equal(by('wide:fails on assertion').verdict, 'failed');
      assert.equal(by('wide:is skipped').verdict, 'skipped');
      assert.equal(by('wide:times out').verdict, 'timed-out');
      assert.equal(by('wide:is flaky').verdict, 'flaky');
    });

    test('assertion failure carries code, message, expected and actual', () => {
      const f = by('wide:fails on assertion');
      assert.equal(f.errorCode, 'ASSERTION_FAILED');
      assert.match(f.message!, /toHaveText failed/);
      assert.equal(f.expected, 'text "Something else"');
      assert.equal(f.actual, 'text "Fixture home"');
    });

    test('timeout keeps its code; flaky keeps attempt history', () => {
      assert.equal(by('wide:times out').errorCode, 'TEST_TIMEOUT');
      assert.deepEqual(by('wide:is flaky').attempts.map((a) => a.status), ['failed', 'passed']);
      assert.ok(by('wide:is flaky').durationMs! > 0);
    });

    test('target, agent, tags, skip cause and the deciding error category and phase are kept (VSF-054)', () => {
      assert.deepEqual([by('wide:is skipped').skipCause, by('wide:is skipped').skipReason], ['explicit', 'fixture: intentional skip']);
      const failed = by('narrow:fails on assertion');
      assert.deepEqual([failed.target, failed.agent, failed.errorCategory, failed.errorPhase], ['narrow', 'default', 'test', 'body']);
      assert.deepEqual([by('wide:times out').errorCode, by('wide:times out').errorPhase], ['TEST_TIMEOUT', 'body']);
      // 40 results, 20 per target, all on the default agent; 6 carry the tag "smoke", the rest none.
      const tally = (f: (r: (typeof run.results)[number]) => string[]): Record<string, number> => {
        const m: Record<string, number> = {};
        for (const r of run.results) for (const k of f(r)) m[k] = (m[k] ?? 0) + 1;
        return m;
      };
      assert.deepEqual(
        tally((r) => [r.target ?? '?']),
        { wide: 20, narrow: 20 },
      );
      assert.deepEqual(
        tally((r) => [r.agent ?? '?']),
        { default: 40 },
      );
      assert.deepEqual(
        tally((r) => (r.tags?.length ? r.tags : ['(none)'])),
        { '(none)': 34, smoke: 6 },
      );
      const passed = run.results.find((r) => r.verdict === 'passed')!;
      assert.deepEqual([passed.errorCategory, passed.errorPhase, passed.skipCause], [undefined, undefined, undefined], 'no error, no category');
    });

    test('run info: runner, system, git and targets as reported; no URL of the app (VSF-054)', () => {
      const raw_ = JSON.parse(raw).run;
      const info = run.info!;
      assert.deepEqual(
        [info.runnerVersion, info.startedAt, info.durationMs, info.os, info.arch, info.runtime, info.ci, info.commit, info.branch, info.dirty],
        [raw_.runner.version, raw_.startedAt, raw_.durationMs, raw_.environment.os, raw_.environment.arch, raw_.environment.runtime, raw_.environment.ci, raw_.vcs?.commit, raw_.vcs?.branch, raw_.vcs?.dirty],
      );
      // The Windows capture ran in a git checkout, the Linux one (a container copy) did not: no vcs block there.
      assert.equal(info.commit === undefined, name === 'run-report-linux.json');
      // Values pinned from the Windows capture, so a parser that echoed the wrong field would fail.
      if (name === 'run-report.json') assert.deepEqual([info.durationMs, info.os, info.arch, info.runtime, info.ci, info.branch, info.dirty, info.commit?.slice(0, 8)], [15279, 'win32 10.0.19045', 'x64', 'node v24.18.0', false, 'spike/m0', true, '528f3cec']);
      assert.equal(info.runnerVersion, '0.26.1');
      assert.deepEqual(
        info.targets.map((t) => [t.id, t.platform]),
        [
          ['wide', 'web'],
          ['narrow', 'web'],
        ],
      );
      assert.match(info.targets[0]!.engine!, /^web \d+\.\d+\.\d+$/);
      assert.equal(info.browsers.length, 1);
      assert.match(info.browsers[0]!, /^chromium \d/);
      assert.ok(!JSON.stringify(info).includes('127.0.0.1'), 'the base origin of the app is not kept');
    });

    test('attempt timings and step time per kind and api are kept (VSF-055)', () => {
      const t0 = Date.parse(JSON.parse(raw).run.startedAt);
      // 38 results ran (2 skipped have no attempt); the flaky one has two attempts; 14 results have steps.
      assert.equal(run.results.filter((r) => r.timings).length, 38);
      assert.equal(
        run.results.reduce((n, r) => n + (r.timings?.length ?? 0), 0),
        39,
      );
      assert.equal(run.results.filter((r) => r.stepTimes).length, 14);
      assert.deepEqual([by('wide:is skipped').timings, by('wide:is skipped').stepTimes], [undefined, undefined]);
      assert.deepEqual(
        by('wide:is flaky').timings!.map((t) => t.status),
        ['failed', 'passed'],
      );
      assert.deepEqual(
        by('wide:is flaky').stepTimes!.map((s) => [s.kind, s.api, s.count]),
        [['app', 'app.open', 2]],
        'both attempts counted',
      );
      // A serial member has no attempt of its own: start and duration come from the group's member entry.
      assert.deepEqual([by('wide:checkout > pays').timings!.length, by('wide:checkout > pays').timings![0]!.durationMs, by('wide:checkout > pays').stepTimes], [1, 5, undefined]);
      const failed = by('wide:fails on assertion');
      assert.deepEqual(
        failed.stepTimes!.map((s) => [s.kind, s.api]),
        [
          ['assertion', 'expect.toHaveText'],
          ['app', 'app.open'],
        ],
        'longest first',
      );
      assert.ok(failed.stepTimes!.reduce((n, s) => n + s.ms, 0) <= failed.timings![0]!.durationMs, 'steps are inside the attempt');
      if (name === 'run-report.json') {
        assert.deepEqual(
          by('wide:log in').timings!.map((t) => [t.startMs - t0, t.durationMs, t.status]),
          [[1676, 2229, 'passed']],
        );
        assert.deepEqual(by('wide:log in').stepTimes, [
          { kind: 'locator', api: 'locator.tap', count: 1, ms: 400 },
          { kind: 'app', api: 'app.open', count: 1, ms: 389 },
          { kind: 'locator', api: 'locator.fill', count: 1, ms: 358 },
          { kind: 'session', api: 'session.save', count: 1, ms: 16 },
          { kind: 'assertion', api: 'expect.toHaveURL', count: 1, ms: 2 },
        ]);
        assert.deepEqual(
          failed.stepTimes!.map((s) => s.ms),
          [5009, 245],
        );
      }
    });

    test('skip reason is kept', () => {
      assert.equal(by('wide:is skipped').skipReason, 'fixture: intentional skip');
    });

    test('serial members get status and duration from their group', () => {
      const pays = by('wide:checkout > pays');
      assert.equal(pays.verdict, 'passed');
      assert.equal(pays.attempts.length, 1);
      assert.ok(pays.durationMs !== undefined);
    });

    test('artifact paths resolve under <output>/results', () => {
      const shot = by('wide:fails on assertion').artifacts.find((a) => a.kind === 'screenshot')!;
      assert.ok(shot.path.startsWith(join(out, 'results')), shot.path);
      assert.equal(shot.mediaType, 'image/png');
      assert.deepEqual(run.rejectedArtifacts, []);
    });
  });
}

describe('defensive parsing', () => {
  const base = JSON.parse(fixture('run-report.json'));
  const mutate = (fn: (doc: any) => void): string => {
    const copy = structuredClone(base);
    fn(copy);
    return JSON.stringify(copy);
  };

  test('rejects non-JSON, wrong schema and bad ids', () => {
    assert.throws(() => parseReport('{"truncated', out), ContractError);
    assert.throws(() => parseReport(mutate((d) => (d.schemaVersion = 'report-2')), out), ContractError);
    assert.throws(() => parseReport(mutate((d) => (d.run.results[0].id = 'x')), out), ContractError);
  });

  test('an unknown status is never a pass', () => {
    const run = parseReport(mutate((d) => (d.run.results[0].status = 'maybe')), out);
    assert.equal(run.results[0]!.verdict, 'unknown');
  });

  test('unselected results are skipped', () => {
    const run = parseReport(mutate((d) => (d.run.results[0].selected = false)), out);
    assert.equal(run.results.length, 39);
  });

  test('run-level errors are surfaced (e.g. MODEL_UNAVAILABLE)', () => {
    const run = parseReport(mutate((d) => (d.run.errors = [{ code: 'MODEL_UNAVAILABLE', message: 'no model' }])), out);
    assert.deepEqual(run.runErrors, [{ code: 'MODEL_UNAVAILABLE', message: 'no model' }]);
  });

  test('rejects a broken top level or result entry', () => {
    const cases: [string, RegExp][] = [
      ['null', /report must be/],
      ['[]', /report must be/],
      [JSON.stringify({ schemaVersion: 'report-1' }), /report must be/],
      [JSON.stringify({ schemaVersion: 'report-1', run: [] }), /report must be/],
      [JSON.stringify({ schemaVersion: 'report-1', run: {} }), /run\.results must be an array/],
      [JSON.stringify({ schemaVersion: 'report-1', run: { results: {} } }), /run\.results must be an array/],
      [mutate((d) => (d.run.results[3] = null)), /run\.results\[3\] must be an object/],
      [mutate((d) => delete d.run.results[0].status), /run\.results\[0\]\.status/],
      [mutate((d) => (d.run.results[0].status = 3)), /run\.results\[0\]\.status/],
      [mutate((d) => (d.run.results[0].id = d.run.results[0].id.toUpperCase())), /sha256/],
    ];
    for (const [input, message] of cases) assert.throws(() => parseReport(input, out), (e: unknown) => e instanceof ContractError && message.test(e.message), input.slice(0, 80));
  });

  test('a bad id is rejected even on an unselected result', () => {
    assert.throws(() => parseReport(mutate((d) => Object.assign(d.run.results[0], { selected: false, id: 'x' })), out), ContractError);
  });

  test('an empty run is valid', () => {
    const run = parseReport(JSON.stringify({ schemaVersion: 'report-1', run: { results: [] } }), out);
    assert.deepEqual(run.results, []);
    assert.equal(run.status, 'unknown');
    assert.equal(run.exitCode, null);
    assert.deepEqual(run.runErrors, []);
  });

  test('statuses not in the captures map to their verdicts', () => {
    for (const [status, verdict] of [['interrupted', 'interrupted'], ['error', 'errored'], ['errored', 'errored'], ['PASSED', 'unknown'], ['passed ', 'unknown']] as const) {
      assert.equal(parseReport(mutate((d) => (d.run.results[0].status = status)), out).results[0]!.verdict, verdict, status);
    }
  });

  test('an empty status string is rejected', () => {
    assert.throws(() => parseReport(mutate((d) => (d.run.results[0].status = '')), out), /status must be a string/);
  });

  test('selected missing means selected; only an explicit false drops a result', () => {
    assert.equal(parseReport(mutate((d) => delete d.run.results[0].selected), out).results.length, 40);
    assert.equal(parseReport(mutate((d) => (d.run.results[0].selected = 'false')), out).results.length, 40);
  });

  test('run status and exit code of the wrong type fall back, never guess', () => {
    const run = parseReport(mutate((d) => Object.assign(d.run, { status: 1, exitCode: '1' })), out);
    assert.equal(run.status, 'unknown');
    assert.equal(run.exitCode, null);
  });

  test('malformed run errors get a code and message; non-objects are dropped', () => {
    const run = parseReport(mutate((d) => (d.run.errors = [{}, 'BOOM', null, { code: 'X' }, { message: 'only text' }])), out);
    assert.deepEqual(run.runErrors, [{ code: 'UNKNOWN', message: '' }, { code: 'X', message: '' }, { code: 'UNKNOWN', message: 'only text' }]);
  });

  test('a result with no attempts has no duration and no message', () => {
    const run = parseReport(mutate((d) => {
      const r = d.run.results.find((x: any) => x.status === 'failed');
      delete r.attempts;
    }), out);
    const r = run.results.find((x) => x.verdict === 'failed')!;
    assert.deepEqual(r.attempts, []);
    assert.equal(r.durationMs, undefined);
    assert.equal(r.message, undefined);
    assert.deepEqual(r.artifacts, []);
  });

  test('non-object attempts are ignored; a non-numeric duration is dropped', () => {
    const run = parseReport(mutate((d) => {
      const r = d.run.results.find((x: any) => x.status === 'passed' && x.attempts?.length);
      r.attempts = [null, 'x', { ...r.attempts[0], durationMs: '12' }];
    }), out);
    const r = run.results.find((x) => x.verdict === 'passed' && x.attempts.length === 1 && x.durationMs === undefined);
    assert.ok(r, 'the one object attempt is kept, without a duration');
  });

  test('the last attempt with an error decides the message', () => {
    const run = parseReport(mutate((d) => {
      const r = d.run.results.find((x: any) => x.status === 'flaky');
      r.status = 'failed';
      r.attempts[0].error = { code: 'FIRST', message: 'first' };
      r.attempts[1].error = { code: 'SECOND', message: 'second', details: { expected: 'e' } };
    }), out);
    const r = run.results.find((x) => x.errorCode === 'SECOND')!;
    assert.equal(r.message, 'second');
    assert.equal(r.expected, 'e');
    assert.equal(r.actual, undefined);
  });

  test('an error with empty code and message sets neither; non-object details are ignored', () => {
    const run = parseReport(mutate((d) => {
      const r = d.run.results.find((x: any) => x.status === 'failed');
      r.attempts[0].error = { code: '', message: '', details: 'expected 1' };
    }), out);
    const r = run.results.find((x) => x.verdict === 'failed')!;
    assert.equal(r.errorCode, undefined);
    assert.equal(r.message, undefined);
    assert.equal(r.expected, undefined);
  });

  test('run info and grouping fields of the wrong type are left out, long text is cut to one line (VSF-054)', () => {
    const id = 'a'.repeat(64);
    const doc = {
      schemaVersion: 'report-1',
      run: {
        status: 'passed',
        runner: 'e2e',
        startedAt: 5,
        durationMs: 'long',
        environment: { os: `win\n32 ${'x'.repeat(400)}`, ci: 'yes' },
        vcs: 'none',
        targets: [{ id: 7 }, 'x', { id: 'wide', engine: { name: 'web' } }],
        results: [{ id, status: 'failed', targetId: 3, agent: '', tags: ['ok', 4, ' '], skip: { cause: 9 }, attempts: [{ status: 'failed', error: { category: 'test', phase: 'body' }, environment: { browser: 8 } }] }],
      },
    };
    const parsed = parseReport(JSON.stringify(doc), out);
    assert.deepEqual({ ...parsed.info, os: undefined }, { os: undefined, targets: [{ id: 'wide', engine: 'web' }], browsers: [] });
    assert.equal(parsed.info!.os!.length, 200);
    assert.ok(parsed.info!.os!.startsWith('win 32 x'));
    const r = parsed.results[0]!;
    assert.deepEqual([r.target, r.agent, r.tags, r.skipCause], [undefined, undefined, ['ok'], undefined]);
    assert.deepEqual([r.errorCategory, r.errorPhase], [undefined, undefined], 'an error without code or message gives no category');
  });

  test('a serial member takes category and phase from its group attempt', () => {
    const id = 'b'.repeat(64);
    const doc = {
      schemaVersion: 'report-1',
      run: {
        status: 'failed',
        serialGroups: [{ targetId: 'wide', attempts: [{ environment: { browser: 'chromium 1' }, members: [{ testId: 't', status: 'failed', error: { code: 'ASSERTION_FAILED', message: 'no', category: 'test', phase: 'afterEach' } }] }] }],
        results: [{ id, testId: 't', targetId: 'wide', status: 'failed', attempts: [] }],
      },
    };
    const parsed = parseReport(JSON.stringify(doc), out);
    assert.deepEqual([parsed.results[0]!.errorCode, parsed.results[0]!.errorCategory, parsed.results[0]!.errorPhase], ['ASSERTION_FAILED', 'test', 'afterEach']);
    assert.deepEqual(parsed.info!.browsers, ['chromium 1']);
    // A later member attempt with an error but no message does not lend its phase to the earlier message.
    const first = doc.run.serialGroups[0]!.attempts[0]!;
    const later = { environment: first.environment, members: [{ testId: 't', status: 'failed', error: { code: 'OTHER', category: 'infra', phase: 'beforeEach' } }] };
    const twoAttempts = { ...doc, run: { ...doc.run, serialGroups: [{ targetId: 'wide', attempts: [first, later] }] } };
    const again = parseReport(JSON.stringify(twoAttempts), out).results[0]!;
    assert.deepEqual([again.message, again.errorCategory, again.errorPhase], ['no', 'test', 'afterEach']);
  });

  test('timings and steps: bad starts, negative or missing durations and nested steps are not counted (VSF-055)', () => {
    const id = 'c'.repeat(64);
    const step = (kind: unknown, api: unknown, durationMs: unknown, extra: object = {}) => ({ kind, api, durationMs, ...extra });
    const doc = {
      schemaVersion: 'report-1',
      run: {
        status: 'passed',
        results: [
          {
            id,
            status: 'passed',
            attempts: [
              { status: 'failed', startedAt: 'yesterday', durationMs: 10, steps: [step('app', 'app.open', 100)] },
              // Date.parse accepts these two; a timeline must not: they are years away from the run.
              { status: 'failed', startedAt: '2026', durationMs: 10, steps: [] },
              { status: 'failed', startedAt: '1', durationMs: 10, steps: [] },
              { status: 'failed', startedAt: '2026-12-04T10:00:00.500Z', durationMs: 1e12, steps: [step('app', 'app.open', 1e12)] },
              { status: 'failed', startedAt: '2026-12-04T10:00:00.000Z', durationMs: -5, steps: ['x', step('app', 'app.open', -1)] },
              { status: 7, startedAt: '2026-12-04T10:00:01.000Z', durationMs: 900, steps: [step('group', undefined, 500, { steps: [step('app', 'app.open', 400)] }), step(3, 'custom.thing', 50), step('app', 'app.open', 'slow')] },
            ],
          },
        ],
      },
    };
    const r = parseReport(JSON.stringify(doc), out).results[0]!;
    assert.deepEqual(r.timings, [{ startMs: Date.parse('2026-12-04T10:00:01.000Z'), durationMs: 900, status: 'unknown' }]);
    assert.deepEqual(r.stepTimes, [
      { kind: 'group', api: 'group', count: 1, ms: 500 }, // its nested app.open (400 ms) is inside it, not added
      { kind: 'app', api: 'app.open', count: 1, ms: 100 },
      { kind: 'other', api: 'custom.thing', count: 1, ms: 50 },
    ]);
  });

  test('grouping fields at the edges: tags that are no array, repeated tags, many targets, text cut between characters (VSF-054)', () => {
    const base = (results: object[], extra: object = {}) => JSON.stringify({ schemaVersion: 'report-1', run: { status: 'passed', results, ...extra } });
    const id = (c: string) => c.repeat(64);
    const emoji = '😀'.repeat(100);
    const parsed = parseReport(
      base(
        [
          { id: id('a'), status: 'passed', tags: 'smoke' },
          { id: id('b'), status: 'passed', tags: ['x', 'x', emoji] },
          { id: id('c'), status: 'passed' },
        ],
        { targets: Array.from({ length: 60 }, (_, i) => ({ id: `t${i}` })) },
      ),
      out,
    );
    assert.deepEqual(
      parsed.results.map((r) => r.tags?.slice(0, 2)),
      [undefined, ['x', 'x'], undefined],
      'a string is no tag list; repeats are kept as reported',
    );
    const cut = parsed.results[1]!.tags![2]!;
    assert.equal([...cut].length, 80, 'cut to 80 characters, not 80 code units');
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut), 'no half of a surrogate pair at the cut');
    assert.equal(parsed.info!.targets.length, 50, 'targets are capped');
    assert.deepEqual(parsed.info!.browsers, []);
  });

  test('timings: a result with own attempts never takes its serial group’s member timings (VSF-055)', () => {
    const id = 'd'.repeat(64);
    const doc = {
      schemaVersion: 'report-1',
      run: {
        status: 'passed',
        serialGroups: [{ targetId: 'wide', attempts: [{ members: [{ testId: 't', status: 'passed', startedAt: '2026-12-04T10:00:00.000Z', durationMs: 40 }] }] }],
        results: [
          { id, testId: 't', targetId: 'wide', status: 'passed', attempts: [{ status: 'passed', startedAt: 'not a time', durationMs: 5 }] },
          { id: 'e'.repeat(64), testId: 't', targetId: 'narrow', status: 'passed', attempts: [] },
        ],
      },
    };
    const [own, otherTarget] = parseReport(JSON.stringify(doc), out).results;
    assert.equal(own!.timings, undefined, 'its own attempt has no valid start: no timing, not the member’s');
    assert.equal(otherTarget!.timings, undefined, 'the member belongs to the wide target only');
    const member = parseReport(JSON.stringify({ ...doc, run: { ...doc.run, results: [{ id, testId: 't', targetId: 'wide', status: 'passed', attempts: [] }] } }), out).results[0]!;
    assert.deepEqual(member.timings, [{ startMs: Date.parse('2026-12-04T10:00:00.000Z'), durationMs: 40, status: 'passed' }]);
  });

  test('step time: more than 40 kinds of step keep the 40 longest; zero-length steps are counted (VSF-055)', () => {
    const steps = Array.from({ length: 45 }, (_, i) => ({ kind: 'app', api: `api.${String(i).padStart(2, '0')}`, durationMs: i }));
    const doc = { schemaVersion: 'report-1', run: { status: 'passed', results: [{ id: 'f'.repeat(64), status: 'passed', attempts: [{ status: 'passed', steps }] }] } };
    const times = parseReport(JSON.stringify(doc), out).results[0]!.stepTimes!;
    assert.deepEqual([times.length, times[0]!.api, times.at(-1)!.api], [40, 'api.44', 'api.05']);
    const zero = { ...doc, run: { ...doc.run, results: [{ id: 'f'.repeat(64), status: 'passed', attempts: [{ status: 'passed', steps: [{ kind: 'app', api: 'app.open', durationMs: 0 }] }] }] } };
    assert.deepEqual(parseReport(JSON.stringify(zero), out).results[0]!.stepTimes, [{ kind: 'app', api: 'app.open', count: 1, ms: 0 }]);
  });

  test('a skip without a string reason keeps no reason', () => {
    for (const skip of [{}, { reason: 5 }, 'because']) {
      const run = parseReport(mutate((d) => (d.run.results.find((x: any) => x.status === 'skipped').skip = skip)), out);
      assert.equal(run.results.find((x) => x.verdict === 'skipped')!.skipReason, undefined);
    }
  });

  describe('serial members', () => {
    const memberOf = (d: any, target: string) => {
      const g = d.run.serialGroups.find((x: any) => x.targetId === target);
      return g.attempts[0].members[0];
    };
    const resultFor = (d: any, testId: string, target: string) => d.run.results.find((r: any) => r.testId === testId && r.targetId === target);

    test('a failing member brings its status and message, only for its own target', () => {
      let id = '';
      let other = '';
      const run = parseReport(mutate((d) => {
        const m = memberOf(d, 'wide');
        m.status = 'failed';
        m.error = { code: 'ASSERTION_FAILED', message: 'member broke' };
        id = resultFor(d, m.testId, 'wide').id;
        other = resultFor(d, m.testId, 'narrow').id;
      }), out);
      const wide = run.results.find((r) => r.frameworkId === id)!;
      assert.deepEqual(wide.attempts.map((a) => a.status), ['failed']);
      assert.equal(wide.message, 'member broke');
      assert.equal(wide.errorCode, 'ASSERTION_FAILED');
      assert.equal(run.results.find((r) => r.frameworkId === other)!.message, undefined);
    });

    test('a member in several group attempts keeps every attempt in order', () => {
      let id = '';
      const run = parseReport(mutate((d) => {
        const g = d.run.serialGroups.find((x: any) => x.targetId === 'wide');
        const retry = structuredClone(g.attempts[0]);
        g.attempts[0].members[0].status = 'failed';
        g.attempts.push(retry);
        id = resultFor(d, g.attempts[0].members[0].testId, 'wide').id;
      }), out);
      assert.deepEqual(run.results.find((r) => r.frameworkId === id)!.attempts.map((a) => a.status), ['failed', 'passed']);
    });

    test('broken group entries are skipped, not fatal', () => {
      const run = parseReport(mutate((d) => {
        d.run.serialGroups.push(null, { attempts: 'x' }, { targetId: 'wide', attempts: [null, { members: [null, 'm'] }] });
      }), out);
      assert.equal(run.results.length, 40);
    });

    test('own attempts win over group members', () => {
      let id = '';
      const run = parseReport(mutate((d) => {
        const m = memberOf(d, 'wide');
        const r = resultFor(d, m.testId, 'wide');
        r.attempts = [{ status: 'passed', durationMs: 99 }];
        m.status = 'failed';
        id = r.id;
      }), out);
      const r = run.results.find((x) => x.frameworkId === id)!;
      assert.deepEqual(r.attempts, [{ status: 'passed', durationMs: 99 }]);
      assert.equal(r.durationMs, 99);
    });
  });

  describe('artifacts', () => {
    const withArtifacts = (artifacts: unknown[]) => {
      const run = parseReport(mutate((d) => (d.run.results.find((r: any) => r.status === 'failed').attempts[0].artifacts = artifacts)), out);
      return { run, refs: run.results.find((r) => r.verdict === 'failed')!.artifacts };
    };
    const results = join(out, 'results');

    test('a path that leaves and re-enters results is allowed', () => {
      const { refs, run } = withArtifacts([{ kind: 'log', path: 'a/../b/log.txt' }]);
      assert.deepEqual(refs.map((r) => r.path), [join(results, 'b', 'log.txt')]);
      assert.deepEqual(run.rejectedArtifacts, []);
    });

    test('paths that escape, or point at results itself, are rejected', () => {
      const escapes = ['a/../../x.png', '..', '.', ['..', '..', 'x'].join(sep), '../results-other/x.png'];
      const { refs, run } = withArtifacts(escapes.map((path) => ({ kind: 'screenshot', path })));
      assert.deepEqual(refs, []);
      assert.deepEqual(run.rejectedArtifacts, escapes);
    });

    test('entries without a usable path are skipped silently', () => {
      const { refs, run } = withArtifacts([null, 'x.png', {}, { path: '' }, { path: 4 }]);
      assert.deepEqual(refs, []);
      assert.deepEqual(run.rejectedArtifacts, []);
    });

    test('missing kind becomes file; missing media type stays absent', () => {
      const { refs } = withArtifacts([{ path: 'x.bin' }]);
      assert.deepEqual(refs, [{ kind: 'file', path: join(results, 'x.bin'), attempt: 1 }]);
    });

    test('Unicode and spaces in artifact paths survive', () => {
      const { refs } = withArtifacts([{ kind: 'screenshot', path: 'ünïcode dir/zrzut ekranu.png', mediaType: 'image/png' }]);
      assert.deepEqual(refs, [{ kind: 'screenshot', path: join(results, 'ünïcode dir', 'zrzut ekranu.png'), mediaType: 'image/png', attempt: 1 }]);
    });
  });

  test('declaration and failing-step places: Linux maps the step, Windows 0.26.1 says "unknown" (VSF-040)', () => {
    const pick = (name: string, title: string) => {
      const raw = fixture(name);
      const titles = titleOf(raw);
      return parseReport(raw, out).results.filter((r) => titles.get(r.frameworkId)?.endsWith(`:${title}`));
    };
    for (const r of pick('run-report-linux.json', 'fails on assertion')) {
      assert.deepEqual([r.declaredAt?.file, r.declaredAt?.line, typeof r.declaredAt?.column], ['tests/outcomes.e2e.ts', 10, 'number']);
      assert.deepEqual([r.failedAt?.file, r.failedAt?.line], ['tests/outcomes.e2e.ts', 12]);
    }
    const flaky = pick('run-report-linux.json', 'is flaky').filter((r) => r.verdict === 'flaky');
    assert.ok(flaky.length > 0);
    for (const r of flaky) assert.equal(r.failedAt?.line, 30, "the failing attempt's error.source");
    const windows = pick('run-report.json', 'fails on assertion');
    assert.ok(windows.length > 0);
    for (const r of windows) {
      assert.equal(r.declaredAt?.line, 10);
      assert.equal(r.failedAt, undefined, 'unknown step sources are not a place');
    }
    for (const r of pick('run-report-linux.json', 'passes')) assert.equal(r.failedAt, undefined);
  });

  test('failing place: the innermost failed step with an error wins over a failed step without one; bad numbers are dropped (VSF-040)', () => {
    const step = (line: number, status: string, extra: object = {}) => ({ status, source: { file: 'tests/a.e2e.ts', line, column: 1 }, ...extra });
    const run = parseReport(
      mutate((d) => {
        const r = d.run.results.find((x: any) => x.status === 'failed');
        r.source = { file: 'tests/a.e2e.ts', line: 2.5 };
        r.attempts[r.attempts.length - 1].steps = [
          step(5, 'failed'), // failed, no error (e.g. a group)
          step(7, 'failed', { error: { message: 'outer' }, steps: [step(8, 'failed', { error: { message: 'inner' } })] }),
          step(9, 'failed'),
        ];
      }),
      out,
    );
    const r = run.results.find((x) => x.verdict === 'failed')!;
    assert.equal(r.failedAt?.line, 8);
    assert.equal(r.declaredAt, undefined, 'a fractional line is not a place');
  });

  test('artifacts carry the 1-based attempt that produced them (flaky fixture: attempt 1 failed, attempt 2 passed) (VSF-037)', () => {
    // The captured attempt 2 has no artifacts; give it one so a constant `attempt: 1` would fail.
    const run = parseReport(
      mutate((d) => (d.run.results.find((r: any) => r.status === 'flaky').attempts[1].artifacts = [{ kind: 'log', path: 'outcomes-is-flaky-3d877cf0537ed0bf/attempt-2/console.log' }])),
      out,
    );
    const flaky = run.results.find((r) => r.verdict === 'flaky')!;
    assert.deepEqual(flaky.attempts.map((a) => a.status), ['failed', 'passed']);
    assert.deepEqual([...new Set(flaky.artifacts.map((a) => a.attempt))].sort(), [1, 2]);
    for (const a of flaky.artifacts) assert.equal(a.attempt, a.path.includes(`${sep}attempt-1${sep}`) ? 1 : 2, a.path);
  });

  test('artifact path traversal is rejected', () => {
    const run = parseReport(
      mutate((d) => {
        const failed = d.run.results.find((r: any) => r.status === 'failed');
        failed.attempts[0].artifacts[0].path = '../../../../etc/passwd';
        failed.attempts[0].artifacts[1].path = resolve('/etc/shadow');
      }),
      out,
    );
    assert.deepEqual(run.rejectedArtifacts, ['../../../../etc/passwd', resolve('/etc/shadow')]);
  });
});
