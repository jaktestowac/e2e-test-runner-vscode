// Step command mode contract: real captures from e2e 0.26.1 (SPIKE-08).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parseStepOutput } from '../../../src/runner/adapters/v0_26/stepContract.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';

const fx = (n: string): string => readFileSync(new URL(`../../fixtures/contracts/0.26.1/${n}`, import.meta.url), 'utf8');

describe('parseStepOutput (real captures)', () => {
  test('start: paused before step 2 with the held step and screen tree', () => {
    const s = parseStepOutput(fx('step-start.txt'), '', 0);
    assert.equal(s.kind, 'paused');
    if (s.kind !== 'paused') return;
    assert.equal(s.stepNumber, 2);
    assert.equal(s.testTitle, 'passes');
    assert.equal(s.target, 'wide');
    assert.deepEqual(s.step, { api: 'expect.toHaveText', label: 'locator("h1")' });
    assert.deepEqual(s.screen, ['http://127.0.0.1:55230/', 'document "Home"', 'heading "Fixture home"', 'link "Log in" href="/login"']);
    assert.ok(s.log.some((l) => l.includes('✓ app.open "/"')));
    assert.ok(!s.log.some((l) => l.includes('\x1b[')), 'ANSI codes are stripped');
  });

  test('next past the last step: ended', () => {
    assert.equal(parseStepOutput(fx('step-next-ended.txt'), '', 0).kind, 'ended');
  });

  test('stop: ended (exit 130)', () => {
    assert.equal(parseStepOutput(fx('step-stop.txt'), '', 130).kind, 'ended');
  });

  test('no controllable run: no-run', () => {
    const s = parseStepOutput('', fx('step-no-run.stderr.txt'), 2);
    assert.equal(s.kind, 'no-run');
  });

  test('a step line with a source location (documented form)', () => {
    const text = 'Paused (k3f9) before step 2 of pays with a card [web]:\n  locator.fill "getByLabel("Email")" (tests/checkout.e2e.ts:9)\nScreen:\n  heading "Checkout"\nNext: …\n';
    const s = parseStepOutput(text, '', 0);
    assert.ok(s.kind === 'paused' && s.step?.file === 'tests/checkout.e2e.ts' && s.step.line === 9 && s.step.label === 'getByLabel("Email")');
  });

  test('anything else is an error with the first stderr line', () => {
    const s = parseStepOutput('', 'INVALID_CONFIG: nope\nmore', 2);
    assert.deepEqual(s.kind === 'error' && s.message, 'INVALID_CONFIG: nope');
  });
});

describe('parseStepOutput edge cases (SYNTHETIC, shaped like the captures)', () => {
  const paused = (body: string) => parseStepOutput(body, '', 0);

  test('CRLF output (Windows) parses like LF', () => {
    const s = parseStepOutput(fx('step-start.txt').replace(/\r?\n/g, '\r\n'), '', 0);
    assert.ok(s.kind === 'paused' && s.stepNumber === 2 && s.screen.length === 4 && s.screen.every((l) => !l.includes('\r')));
  });

  test('ANSI colour inside the paused line is stripped before matching', () => {
    const s = paused('\x1b[1mPaused (a1) before step \x1b[33m3\x1b[0m of logs in [narrow]:\x1b[0m\n  locator.click "x"\n');
    assert.ok(s.kind === 'paused' && s.stepNumber === 3 && s.target === 'narrow');
  });

  test('a title with brackets keeps them; the last bracket pair is the target', () => {
    const s = paused('Paused (a1) before step 1 of handles [x] and [y] [web]:\n');
    assert.ok(s.kind === 'paused' && s.testTitle === 'handles [x] and [y]' && s.target === 'web');
  });

  test('no step line and no Screen section → paused with no step and an empty screen', () => {
    const s = paused('Paused (a1) before step 1 of t [web]:\n');
    assert.ok(s.kind === 'paused');
    assert.equal(s.kind === 'paused' && s.step, undefined);
    assert.deepEqual(s.kind === 'paused' && s.screen, []);
  });

  test('a label with quotes and parentheses, without a location', () => {
    const s = paused('Paused (a1) before step 1 of t [web]:\n  locator.fill "getByRole("button", { name: "Pay (now)" })"\n');
    assert.deepEqual(s.kind === 'paused' && s.step, { api: 'locator.fill', label: 'getByRole("button", { name: "Pay (now)" })' });
  });

  test('a Windows path with a drive letter in the location', () => {
    const s = paused('Paused (a1) before step 1 of t [web]:\n  locator.click "x" (C:\\repo\\tests\\a.e2e.ts:12)\n');
    assert.ok(s.kind === 'paused' && s.step?.file === 'C:\\repo\\tests\\a.e2e.ts' && s.step.line === 12);
  });

  test('screen runs to the end when there is no Next line; deeper indentation is kept', () => {
    const s = paused('Paused (a1) before step 1 of t [web]:\n  x "y"\nScreen:\n  document "Home"\n    heading "H"\n\n');
    assert.deepEqual(s.kind === 'paused' && s.screen, ['document "Home"', '  heading "H"']);
  });

  test('log lines before the pause keep order and drop blanks', () => {
    const s = paused('  ✓ app.open "/"\n\n  ✓ locator.click "a"\nPaused (a1) before step 3 of t [web]:\n');
    assert.deepEqual(s.kind === 'paused' && s.log, ['  ✓ app.open "/"', '  ✓ locator.click "a"']);
  });

  test('"ended" wins over a non-zero exit code and stderr noise', () => {
    assert.equal(parseStepOutput('The stepped run has ended.\n', 'warning: x', 1).kind, 'ended');
  });

  test('the no-run message only counts with exit code 2', () => {
    const msg = fx('step-no-run.stderr.txt');
    assert.equal(parseStepOutput('', msg, 1).kind, 'error');
    assert.equal(parseStepOutput('', msg, null).kind, 'error');
  });

  test('nothing on stdout or stderr → an error naming the exit code', () => {
    assert.deepEqual(parseStepOutput('', '', 1), { kind: 'error', message: 'e2e step command exited with 1', log: [] });
  });

  test('stderr ANSI codes and leading blank lines do not reach the message', () => {
    const s = parseStepOutput('', '\n\x1b[31mINVALID_CONFIG: nope\x1b[0m\n', 2);
    assert.deepEqual(s.kind === 'error' && s.message, 'INVALID_CONFIG: nope');
  });
});

describe('step commands', () => {
  const project = { id: 'p', rootPath: '/proj', configPath: '/proj/e2e.config.ts', e2eVersion: '0.26.1', cliEntry: '/proj/cli.js', nodeExecutable: '/node' };
  const a = new AdapterV026(async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false, durationMs: 1 }), { CI: '1' });

  test('start: selection, config, output, profile flags, then --step; CI removed', () => {
    const c = a.stepStartCommand(project, { files: ['tests/a.e2e.ts:5'], greps: ['^a$'], targets: ['wide'] }, '.e2e/vscode-runs/s1', ['--headed']);
    assert.deepEqual(c.args, ['/proj/cli.js', 'run', 'tests/a.e2e.ts:5', '--grep', '^a$', '--target', 'wide', '--config', '/proj/e2e.config.ts', '--output', '.e2e/vscode-runs/s1', '--headed', '--step']);
    assert.equal(c.env['CI'], undefined);
  });

  test('control commands run from the project root with no other flags', () => {
    for (const cmd of ['next', 'rest', 'stop'] as const) {
      const c = a.stepControlCommand(project, cmd);
      assert.deepEqual(c.args, ['/proj/cli.js', 'run', '--step', cmd]);
      assert.equal(c.cwd, '/proj');
    }
  });
});
