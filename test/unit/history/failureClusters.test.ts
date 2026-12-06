// Failure clusters (VSF-029): messages from the 0.26.1 report fixture and variations of them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { clusterFailures, normalizeError } from '../../../src/history/failureClusters.ts';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';

const REPORT = new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url);
const results = parseReport(readFileSync(REPORT, 'utf8'), '/out').results;
const failing = results.filter((r) => r.message);

describe('normalizeError', () => {
  test('keeps the assertion, locator and expected value; drops the observed value', () => {
    const m = failing.find((r) => r.errorCode === 'ASSERTION_FAILED')!.message!;
    assert.equal(normalizeError(m), 'expect.toHaveText failed\nlocator: locator("h1")\nexpected: text "Something else"');
  });

  test('replaces durations, numbers, hashes, ids and quoted values outside kept lines', () => {
    const timeout = failing.find((r) => r.errorCode === 'TEST_TIMEOUT')!.message!;
    assert.equal(normalizeError(timeout), 'test timed out after <n> ms in phase body');
    assert.equal(normalizeError(timeout.replace('1000', '2500')), normalizeError(timeout));
    assert.equal(normalizeError('order 7d3f9a21c0 for "ada@x.io" id 0b0c1d2e-3f40-4152-8a6b-7c8d9e0f1a2b'), 'order <hash> for <str> id <id>');
    assert.equal(normalizeError(undefined), '(no error message)');
  });

  // Cases from the VSF-029 review: different causes must not merge, one cause must not split.
  const same = (a: string, b: string): void => assert.equal(normalizeError(a), normalizeError(b), `${a}  ≠  ${b}`);
  const differ = (a: string, b: string): void => assert.notEqual(normalizeError(a), normalizeError(b), `${a}  =  ${b}`);
  test('different causes stay apart', () => {
    differ("Call log:\n- waiting for locator('#submit')", "Call log:\n- waiting for locator('#cancel')");
    differ("TypeError: Cannot read properties of undefined (reading 'email')", "TypeError: Cannot read properties of undefined (reading 'password')");
    differ('Expected string: "Login"\nReceived string: "x"', 'Expected string: "Logout"\nReceived string: "x"');
    assert.equal(normalizeError("Can't click 'Save'"), "Can't click 'Save'");
  });

  test('one cause stays together', () => {
    same('boom\n    at helper (helpers/auth.ts:10:3)\n    at tests/a.spec.ts:4:1', 'boom\n    at helper (helpers/auth.ts:10:3)\n    at tests/b.spec.ts:9:1');
    same('locator: locator("#row-1842")', 'locator: locator("#row-1907")');
    same('expect failed\nobserved: <div>run 1\n  <span>a</span>\nexpected: x', 'expect failed\nobserved: <div>user Ann\n  <b>b</b>\nexpected: x');
    same('waited 2m, 100px off', 'waited 3m, 120px off');
    same('at 2026-12-06T18:10:34Z pointer 0x7ffe12', 'at 2026-12-07T09:01:02Z pointer 0x13');
    same('locator:  locator("h1")', 'locator: locator("h1")');
    same('boom\robserved: x', 'boom\robserved: y');
    same('id 1234567 and 12345678', 'id 7654321 and 87654321');
  });
});

describe('clusterFailures', () => {
  test('groups by code and normalized message, largest first; nothing is dropped', () => {
    const items = [
      ...failing,
      { errorCode: 'TEST_TIMEOUT', message: 'test timed out after 3000 ms in phase body' },
      { errorCode: 'ERROR', message: 'something unique' },
    ];
    const clusters = clusterFailures(items);
    assert.equal(clusters.reduce((n, c) => n + c.members.length, 0), items.length);
    assert.deepEqual(clusters.map((c) => c.members.length), [...clusters.map((c) => c.members.length)].sort((a, b) => b - a));
    const timeouts = clusters.find((c) => c.code === 'TEST_TIMEOUT')!;
    assert.equal(timeouts.members.length, failing.filter((r) => r.errorCode === 'TEST_TIMEOUT').length + 1);
    assert.ok(clusters.some((c) => c.members.length === 1 && c.normalized === 'something unique'));
  });

  test('the same message with another error code is another cluster', () => {
    assert.equal(clusterFailures([{ errorCode: 'A', message: 'x' }, { errorCode: 'B', message: 'x' }]).length, 2);
  });
});
