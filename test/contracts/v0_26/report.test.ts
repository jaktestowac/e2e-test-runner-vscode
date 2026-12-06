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
