import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { commandLine, equivalentCommand, quoteArg } from '../../../src/commands/cliText.ts';
import { buildDiagnostics, redactPath } from '../../../src/commands/diagnosticsReport.ts';
import { parseDoctor } from '../../../src/runner/adapters/v0_26/doctorContract.ts';
import { ContractError } from '../../../src/runner/adapters/v0_26/listContract.ts';

const fixture = (n: string): string => readFileSync(new URL(`../../fixtures/contracts/0.26.1/${n}`, import.meta.url), 'utf8');

describe('parseDoctor', () => {
  for (const name of ['doctor.json', 'doctor-linux.json']) {
    test(`captured ${name}: ok, node/config/browser pass, model skipped`, () => {
      const r = parseDoctor(fixture(name));
      assert.equal(r.version, '0.26.1');
      assert.equal(r.ok, true);
      assert.deepEqual(r.checks.map((c) => `${c.id}:${c.status}`), ['node:pass', 'config:pass', 'browser:pass', 'browser:pass', 'model:skip']);
      assert.match(r.checks.find((c) => c.id === 'model')!.message, /no model configured/);
    });
  }

  test('a failing check (shape seen from e2e 0.25.0 in M0) makes the report not ok', () => {
    const failing = JSON.stringify({
      schemaVersion: 'doctor-1',
      version: '0.25.0',
      ok: false,
      checks: [
        { id: 'node', status: 'pass', message: 'Node.js 24.18.0 (^22.22.3 || >=24.8.0)' },
        { id: 'config', status: 'fail', code: 'INVALID_CONFIG', message: 'target "wide" app.command.env must be an object of variable name to string' },
      ],
    });
    const r = parseDoctor(failing);
    assert.equal(r.ok, false);
    assert.equal(r.checks[1]!.code, 'INVALID_CONFIG');
  });

  test('ok:true with a failing check is still not ok', () => {
    const r = parseDoctor(JSON.stringify({ schemaVersion: 'doctor-1', version: 'x', ok: true, checks: [{ id: 'a', status: 'fail', message: 'm' }] }));
    assert.equal(r.ok, false);
  });

  test('warn and unknown (documented statuses) are reported but are not failures; unrecognized → unknown', () => {
    const r = parseDoctor(JSON.stringify({ schemaVersion: 'doctor-1', version: 'x', ok: true, checks: [{ id: 'browser', status: 'warn' }, { id: 'model', status: 'unknown' }, { id: 'z', status: 'weird' }] }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.checks.map((c) => c.status), ['warn', 'unknown', 'unknown']);
  });

  test('rejects non-JSON and other schemas', () => {
    assert.throws(() => parseDoctor('INVALID_CONFIG: nope'), ContractError);
    assert.throws(() => parseDoctor('{"schemaVersion":"doctor-2","checks":[]}'), ContractError);
  });
});

describe('CLI text', () => {
  test('safe args stay bare; others are single-quoted per platform', () => {
    assert.equal(quoteArg('tests/a.e2e.ts:17', 'linux'), 'tests/a.e2e.ts:17');
    assert.equal(quoteArg('^same line A$', 'linux'), `'^same line A$'`);
    assert.equal(quoteArg("it's", 'linux'), `'it'\\''s'`);
    assert.equal(quoteArg("it's $5", 'win32'), `'it''s $5'`);
    assert.equal(commandLine(['tests/ünïcode dir/spaced name.e2e.ts'], 'win32'), `'tests/ünïcode dir/spaced name.e2e.ts'`);
  });

  test('equivalent command: cd, one line per invocation, profile flags, note', () => {
    const text = equivalentCommand({
      projectDir: 'apps/shop',
      config: 'e2e.config.ts',
      invocations: [['tests/a.e2e.ts:5', '--grep', '^passes$', '--target', 'wide'], ['tests/b.e2e.ts', '--target', 'narrow']],
      profileFlags: ['--headed'],
      platform: 'linux',
      note: 'runs as 2 invocations',
    });
    assert.equal(
      text,
      [`# runs as 2 invocations`, `cd apps/shop`, `npx e2e run tests/a.e2e.ts:5 --grep '^passes$' --target wide --config e2e.config.ts --headed`, `npx e2e run tests/b.e2e.ts --target narrow --config e2e.config.ts --headed`].join('\n'),
    );
  });
});

describe('diagnostics report', () => {
  test('home and workspace paths are redacted in both slash styles', () => {
    const text = redactPath('C:\\Users\\k\\x and C:/Users/k/y and E:\\ws\\proj\\a', 'C:\\Users\\k', ['E:\\ws\\proj']);
    assert.equal(text, '~\\x and ~/y and <workspace0>\\a');
  });

  test('report is JSON with no raw home or workspace paths', () => {
    const out = buildDiagnostics(
      {
        extensionVersion: '0.0.1',
        vscodeVersion: '1.134.0',
        platform: 'win32',
        osRelease: '10',
        arch: 'x64',
        trusted: true,
        concurrency: 'serial',
        projects: [{ label: 'e2e.config.ts', e2eVersion: '0.26.1', adapter: '0.26.x', node: { version: 'v24.18.0', source: 'PATH', executable: 'C:\\Users\\k\\node\\node.exe' }, listed: 40, stale: false, lastStrategy: 'exact-tests' }],
      },
      'C:\\Users\\k',
      ['E:\\ws'],
    );
    assert.doesNotMatch(out, /Users\\\\k|Users\/k/);
    assert.equal(JSON.parse(out).projects[0].node.executable, '~\\node\\node.exe');
  });
});
