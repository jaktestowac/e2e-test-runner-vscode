// Doctor contract edge cases (SYNTHETIC, shaped like the captured doctor-1 output from e2e 0.26.1).
// Captured fixtures are covered in test/unit/commands/diagnostics.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseDoctor } from '../../../src/runner/adapters/v0_26/doctorContract.ts';
import { ContractError } from '../../../src/runner/adapters/v0_26/listContract.ts';

const doc = (over: Record<string, unknown>): string => JSON.stringify({ schemaVersion: 'doctor-1', version: '0.26.1', ok: true, checks: [], ...over });

describe('parseDoctor edge cases', () => {
  test('rejects a broken top level', () => {
    for (const input of ['', 'null', '[]', '"doctor-1"', JSON.stringify({ schemaVersion: 'doctor-1' }), doc({ checks: {} })]) {
      assert.throws(() => parseDoctor(input), ContractError, input);
    }
  });

  test('rejects a check that is not an object or has no string id', () => {
    for (const checks of [[null], ['node'], [{ status: 'pass' }], [{ id: 1, status: 'pass' }]]) {
      assert.throws(() => parseDoctor(doc({ checks })), /checks\[0\]\.id must be a string/, JSON.stringify(checks));
    }
  });

  test('no checks and ok → ok', () => {
    assert.deepEqual(parseDoctor(doc({})), { version: '0.26.1', ok: true, checks: [] });
  });

  test('ok must be literally true', () => {
    for (const ok of [undefined, 'true', 1, null]) assert.equal(parseDoctor(doc({ ok })).ok, false, String(ok));
  });

  test('missing version becomes unknown', () => {
    assert.equal(parseDoctor(doc({ version: undefined })).version, 'unknown');
    assert.equal(parseDoctor(doc({ version: 26 })).version, 'unknown');
  });

  test('missing or non-string status becomes unknown, and unknown is not a failure', () => {
    const r = parseDoctor(doc({ checks: [{ id: 'a' }, { id: 'b', status: 3 }, { id: 'c', status: 'PASS' }] }));
    assert.deepEqual(r.checks.map((c) => c.status), ['unknown', 'unknown', 'unknown']);
    assert.equal(r.ok, true);
  });

  test('optional fields are kept only when they are strings', () => {
    const [full, empty] = parseDoctor(doc({ checks: [{ id: 'browser', status: 'fail', message: 'm', code: 'BROWSER_MISSING', target: 'wide', agent: 'default' }, { id: 'x', status: 'pass', message: 1, code: 2, target: null, agent: {} }] })).checks;
    assert.deepEqual(full, { id: 'browser', status: 'fail', message: 'm', code: 'BROWSER_MISSING', target: 'wide', agent: 'default' });
    assert.deepEqual(empty, { id: 'x', status: 'pass', message: '' });
  });

  test('a config check without a message shows its path; other checks do not', () => {
    const [config, other, withMessage] = parseDoctor(doc({ checks: [{ id: 'config', status: 'pass', path: 'C:\\p\\e2e.config.ts' }, { id: 'node', status: 'pass', path: '/x' }, { id: 'config', status: 'pass', message: 'loaded', path: '/y' }] })).checks;
    assert.equal(config!.message, 'config C:\\p\\e2e.config.ts');
    assert.equal(other!.message, '');
    assert.equal(withMessage!.message, 'loaded');
  });

  test('any failing check makes the report not ok, even when e2e says ok', () => {
    const r = parseDoctor(doc({ checks: [{ id: 'a', status: 'pass' }, { id: 'b', status: 'warn' }, { id: 'c', status: 'fail' }] }));
    assert.equal(r.ok, false);
  });

  test('unknown extra fields are tolerated', () => {
    const r = parseDoctor(doc({ somethingNew: 1, checks: [{ id: 'config', status: 'pass', targets: [{ name: 'wide' }], extra: true, message: 'm' }] }));
    assert.deepEqual(r.checks, [{ id: 'config', status: 'pass', message: 'm' }]);
  });
});
