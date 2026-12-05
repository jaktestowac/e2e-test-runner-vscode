// Uses real Node child processes; each test finishes in well under a second.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { runProcess, type ProcessCommand } from '../../../src/runner/processSupervisor.ts';

const node = (code: string): ProcessCommand => ({ executable: process.execPath, args: ['-e', code], cwd: process.cwd(), env: process.env });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('runProcess', () => {
  test('captures stdout, stderr and exit code without a shell', async () => {
    const r = await runProcess({ ...node('process.stdout.write(process.argv[1]); process.stderr.write("e"); process.exit(3)'), args: ['-e', 'process.stdout.write(process.argv[1]); process.stderr.write("e"); process.exit(3)', '$HOME & echo "x"'] });
    assert.equal(r.stdout, '$HOME & echo "x"'); // shell metacharacters pass through untouched
    assert.equal(r.stderr, 'e');
    assert.equal(r.exitCode, 3);
    assert.equal(r.timedOut || r.aborted || r.truncated, false);
  });

  test('truncates output over the buffer limit', async () => {
    const r = await runProcess(node('process.stdout.write("x".repeat(5000))'), { maxBufferChars: 100 });
    assert.equal(r.stdout.length, 100);
    assert.equal(r.truncated, true);
  });

  test('times out and kills the child', async () => {
    const r = await runProcess(node('setTimeout(() => {}, 60000)'), { timeoutMs: 200 });
    assert.equal(r.timedOut, true);
    assert.ok(r.durationMs < 10_000);
  });

  test('abort kills the whole tree, including grandchildren', async () => {
    const controller = new AbortController();
    let grandchild = 0;
    const code = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
      process.stdout.write(String(g.pid));
      setTimeout(() => {}, 60000);`;
    const pending = runProcess(node(code), {
      signal: controller.signal,
      onStdout: (c) => {
        grandchild = Number(c);
        controller.abort();
      },
    });
    const r = await pending;
    assert.equal(r.aborted, true);
    assert.ok(grandchild > 0);
    for (let i = 0; i < 20 && alive(grandchild); i++) await sleep(100);
    assert.equal(alive(grandchild), false, 'grandchild still running');
  });

  test('an already-aborted signal never spawns', async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await runProcess(node('process.exit(0)'), { signal: controller.signal });
    assert.equal(r.aborted, true);
    assert.equal(r.exitCode, null);
  });

  test('a missing executable rejects', async () => {
    await assert.rejects(runProcess({ executable: 'definitely-not-a-real-binary-e2e', args: [], cwd: process.cwd(), env: process.env }));
  });
});
