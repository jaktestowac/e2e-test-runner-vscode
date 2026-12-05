import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { describe, test } from 'node:test';
import { AdapterV026, listCommand, type RunProcess } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { E2eCliError } from '../../../src/runner/errors.ts';
import type { ProcessResult } from '../../../src/runner/processSupervisor.ts';
import type { ProjectContext } from '../../../src/model/types.ts';

const project: ProjectContext = {
  id: 'p:x',
  rootPath: '/repo/app',
  configPath: '/repo/app/e2e.config.ts',
  e2eVersion: '0.26.1',
  cliEntry: '/repo/node_modules/e2e/dist/cli/bin.js',
  nodeExecutable: '/usr/bin/node',
};
const listJson = readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8');
const result = (over: Partial<ProcessResult>): ProcessResult => ({ exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false, durationMs: 5, ...over });
const fake = (r: ProcessResult): RunProcess => async () => r;
const signal = new AbortController().signal;

describe('AdapterV026', () => {
  test('matches 0.26.x only', () => {
    const a = new AdapterV026();
    for (const v of ['0.26.0', '0.26.1', '0.26.12', '0.26.2-nightly-20261203030525']) assert.ok(a.matches(v), v);
    for (const v of ['0.25.0', '0.27.0', '1.26.0', '0.260.0']) assert.ok(!a.matches(v), v);
  });

  test('builds the list command with node + local CLI, never a shell or npx', () => {
    const cmd = listCommand(project, { PATH: '/bin', CI: 'true' });
    assert.equal(cmd.executable, '/usr/bin/node');
    assert.deepEqual(cmd.args, ['/repo/node_modules/e2e/dist/cli/bin.js', 'list', '--config', '/repo/app/e2e.config.ts', '--reporter', 'json']);
    assert.equal(cmd.cwd, '/repo/app');
    assert.equal(cmd.env['CI'], undefined);
    assert.equal(cmd.env['PATH'], '/bin');
  });

  test('parses a successful listing', async () => {
    const r = await new AdapterV026(fake(result({ stdout: listJson }))).discover(project, signal, 1000);
    assert.equal(r.variants.length, 40);
    assert.ok(r.variants.every((v) => v.projectId === 'p:x'));
  });

  test('turns CLI failures into coded errors', async () => {
    const adapter = new AdapterV026(fake(result({ exitCode: 2, stderr: 'COLLECTION_ERROR: failed to collect x\n' })));
    await assert.rejects(adapter.discover(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'COLLECTION_ERROR');
  });

  test('preflight passes the selection to list', async () => {
    let seen: string[] = [];
    const adapter = new AdapterV026(async (cmd) => {
      seen = [...cmd.args];
      return result({ stdout: listJson });
    });
    await adapter.preflight(project, { files: ['tests/a.e2e.ts:3'], greps: ['^a$'], targets: ['wide'] }, signal, 1000);
    assert.deepEqual(seen.slice(1, 8), ['list', 'tests/a.e2e.ts:3', '--grep', '^a$', '--target', 'wide', '--config']);
  });

  const request = { selection: { files: ['tests/a.e2e.ts'], greps: [] }, outputDir: '.e2e/vscode-runs/r1', flags: ['--headed'], bridgePath: '/ext/dist/interrupt-bridge.mjs' };

  test('run command: bridge preload, run, selection, config, reporters, output, profile flags', () => {
    const cmd = new AdapterV026(fake(result({})), { CI: '1' }).runCommand(project, { ...request, env: { NODE_OPTIONS: '--inspect-brk=0' } });
    assert.equal(cmd.args[0], '--import');
    assert.match(cmd.args[1]!, /^file:\/\/.*interrupt-bridge\.mjs$/);
    assert.deepEqual(cmd.args.slice(2), [project.cliEntry, 'run', 'tests/a.e2e.ts', '--config', project.configPath, '--reporter', 'list,json', '--output', '.e2e/vscode-runs/r1', '--headed']);
    assert.equal(cmd.env['NODE_OPTIONS'], '--inspect-brk=0');
    assert.equal(cmd.env['CI'], undefined);
  });

  test('run reads and parses the report from the output dir', async () => {
    const report = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url), 'utf8');
    let opts: Parameters<RunProcess>[1] = {};
    const reads: string[] = [];
    const adapter = new AdapterV026(
      async (_c, o) => {
        opts = o;
        return result({ exitCode: 1, stderr: 'x' });
      },
      {},
      async (p) => {
        reads.push(p);
        return report;
      },
    );
    const outcome = await adapter.run(project, request, { signal });
    assert.equal(outcome.report?.results.length, 40);
    assert.ok(reads[0]!.endsWith(['.e2e', 'vscode-runs', 'r1', 'report.json'].join(sep)));
    assert.equal(opts?.ipc, true);
    assert.equal(opts?.ladder?.rungs, 3);
  });

  test('doctor: --config and --json, never --check-model; JSON even on a failing exit code', async () => {
    const doctorJson = readFileSync(new URL('../../fixtures/contracts/0.26.1/doctor.json', import.meta.url), 'utf8');
    let args: string[] = [];
    const adapter = new AdapterV026(async (cmd) => {
      args = [...cmd.args];
      return result({ exitCode: 2, stdout: doctorJson });
    });
    const r = await adapter.doctor(project, signal, 1000);
    assert.deepEqual(args.slice(1), ['doctor', '--config', project.configPath, '--json']);
    assert.equal(r.version, '0.26.1');
    await assert.rejects(new AdapterV026(fake(result({ exitCode: 2, stderr: 'CONFIG_NOT_FOUND: no config\n' }))).doctor(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'CONFIG_NOT_FOUND');
  });

  test('no report: cancelled vs. crashed, and unreadable report', async () => {
    const none = async (): Promise<undefined> => undefined;
    assert.equal((await new AdapterV026(fake(result({ aborted: true, exitCode: 130 })), {}, none).run(project, request, { signal })).reportError, 'cancelled before a report was written');
    assert.match((await new AdapterV026(fake(result({ exitCode: 3 })), {}, none).run(project, request, { signal })).reportError!, /no report.*exit code 3/);
    assert.match((await new AdapterV026(fake(result({})), {}, async () => '{"trunc').run(project, request, { signal })).reportError!, /not JSON/);
  });

  test('version strings that are not a plain 0.26 release do not match', () => {
    const a = new AdapterV026();
    assert.ok(a.matches('0.26.1+build.5'));
    for (const v of ['', '0.26', '0.26.x', '0.26.1.2', 'v0.26.1', ' 0.26.1', '0.26.1 ', '00.26.1', '0.2.6']) assert.ok(!a.matches(v), JSON.stringify(v));
  });

  test('a non-zero list exit is an error even with JSON on stdout', async () => {
    const adapter = new AdapterV026(fake(result({ exitCode: 1, stdout: listJson, stderr: '' })));
    await assert.rejects(adapter.discover(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'UNKNOWN' && /exited with code 1/.test(e.message));
  });

  test('cancel beats timeout beats truncation when several are set', async () => {
    const all = new AdapterV026(fake(result({ aborted: true, timedOut: true, truncated: true })));
    await assert.rejects(all.discover(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'ABORTED');
    const two = new AdapterV026(fake(result({ timedOut: true, truncated: true })));
    await assert.rejects(two.discover(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'TIMEOUT');
  });

  test('a successful exit with output that is not a listing is a contract error, not a crash', async () => {
    for (const stdout of ['', 'Listing tests…', '{"pairs":null}']) {
      await assert.rejects(new AdapterV026(fake(result({ stdout }))).discover(project, signal, 1000), (e: unknown) => e instanceof Error && e.name === 'ContractError', JSON.stringify(stdout));
    }
  });

  test('doctor: cancelled and timed out become ABORTED and TIMEOUT', async () => {
    await assert.rejects(new AdapterV026(fake(result({ aborted: true, stdout: '{}' }))).doctor(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'ABORTED');
    await assert.rejects(new AdapterV026(fake(result({ timedOut: true }))).doctor(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && /longer than 1000 ms/.test(e.message));
  });

  test('doctor: leading whitespace before the JSON is fine; plain text with no stderr is UNKNOWN', async () => {
    const json = JSON.stringify({ schemaVersion: 'doctor-1', version: '0.26.1', ok: true, checks: [] });
    assert.equal((await new AdapterV026(fake(result({ stdout: `\n  ${json}` }))).doctor(project, signal, 1000)).ok, true);
    await assert.rejects(new AdapterV026(fake(result({ exitCode: 1, stdout: 'Doctor output' }))).doctor(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === 'UNKNOWN');
  });

  test('run passes output hooks through only when given', async () => {
    let seen: Parameters<RunProcess>[1] = {};
    const adapter = new AdapterV026(
      async (_c, o) => {
        seen = o;
        return result({});
      },
      {},
      async () => undefined,
    );
    await adapter.run(project, request, { signal });
    assert.equal(seen.onStdout, undefined);
    assert.equal(seen.onStderr, undefined);
    const out = (): void => {};
    await adapter.run(project, request, { signal, onStdout: out, onStderr: out });
    assert.equal(seen.onStdout, out);
    assert.equal(seen.onStderr, out);
  });

  test('a cancelled run that still wrote a report returns the report', async () => {
    const report = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report.json', import.meta.url), 'utf8');
    const outcome = await new AdapterV026(fake(result({ aborted: true, exitCode: 130 })), {}, async () => report).run(project, request, { signal });
    assert.equal(outcome.aborted, true);
    assert.equal(outcome.reportError, undefined);
    assert.equal(outcome.report?.results.length, 40);
  });

  test('only the last 4000 characters of stderr are kept', async () => {
    const stderr = `${'a'.repeat(5000)}END`;
    const outcome = await new AdapterV026(fake(result({ exitCode: 1, stderr })), {}, async () => undefined).run(project, request, { signal });
    assert.equal(outcome.stderrTail.length, 4000);
    assert.ok(outcome.stderrTail.endsWith('END'));
  });

  test('step start and control parse the CLI output', async () => {
    const start = readFileSync(new URL('../../fixtures/contracts/0.26.1/step-start.txt', import.meta.url), 'utf8');
    const adapter = new AdapterV026(fake(result({ stdout: start })));
    assert.equal((await adapter.step.start(project, { files: [], greps: [] }, '.e2e/vscode-runs/s1', [], signal)).kind, 'paused');
    const ended = new AdapterV026(fake(result({ stdout: 'The stepped run has ended.\n' })));
    assert.equal((await ended.step.control(project, 'next', signal)).kind, 'ended');
  });

  for (const [flag, code] of [['timedOut', 'TIMEOUT'], ['aborted', 'ABORTED'], ['truncated', 'OUTPUT_TOO_LARGE']] as const) {
    test(`${flag} becomes ${code}`, async () => {
      const adapter = new AdapterV026(fake(result({ [flag]: true, stdout: listJson })));
      await assert.rejects(adapter.discover(project, signal, 1000), (e: unknown) => e instanceof E2eCliError && e.code === code);
    });
  }
});
