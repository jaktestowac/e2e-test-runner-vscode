// The interrupt ladder with real child processes and an IPC channel.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runProcess, type ProcessCommand } from '../../../src/runner/processSupervisor.ts';

const node = (code: string): ProcessCommand => ({ executable: process.execPath, args: ['-e', code], cwd: process.cwd(), env: process.env });
const ladder = { message: { type: 'e2e-runner:interrupt' }, rungs: 3, rungIntervalMs: 150 };

test('first rung is enough for a graceful child', async () => {
  const controller = new AbortController();
  const code = `process.on('message', () => { process.stdout.write('got'); process.exit(130); }); setTimeout(() => {}, 60000);`;
  const pending = runProcess(node(code), { signal: controller.signal, ipc: true, ladder });
  setTimeout(() => controller.abort(), 200);
  const r = await pending;
  assert.equal(r.exitCode, 130);
  assert.equal(r.stdout, 'got');
  assert.equal(r.aborted, true);
});

test('climbs rungs until the child gives up', async () => {
  const controller = new AbortController();
  const code = `let n = 0; process.on('message', () => { n++; process.stdout.write(String(n)); if (n === 2) process.exit(7); }); setTimeout(() => {}, 60000);`;
  const pending = runProcess(node(code), { signal: controller.signal, ipc: true, ladder });
  setTimeout(() => controller.abort(), 200);
  const r = await pending;
  assert.equal(r.exitCode, 7);
  assert.equal(r.stdout, '12');
});

test('kills the tree when every rung is ignored', async () => {
  const controller = new AbortController();
  const code = `process.on('message', () => {}); setTimeout(() => {}, 60000);`;
  const started = Date.now();
  const pending = runProcess(node(code), { signal: controller.signal, ipc: true, ladder: { ...ladder, rungs: 2 } });
  setTimeout(() => controller.abort(), 200);
  const r = await pending;
  assert.notEqual(r.exitCode, 0);
  assert.ok(Date.now() - started < 10_000);
});
