import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseArgs } from '../../../src/mcp/args.ts';

test('defaults to the working directory with no overrides', () => {
  assert.deepEqual(parseArgs([], '/w'), { root: '/w', overrides: {} });
});

test('reads root (relative to cwd), budget, live threshold and node', () => {
  assert.deepEqual(parseArgs(['--root', 'app', '--budget', '0.5', '--live-threshold', '3', '--node', '/n/node'], '/w'), {
    root: resolve('/w', 'app'),
    overrides: { costBudgetPerRun: 0.5, liveConfirmThreshold: 3, nodePath: '/n/node' },
  });
});

test('rejects unknown flags, missing values and bad numbers', () => {
  for (const argv of [['--nope'], ['--root'], ['--root', '--budget'], ['--budget', 'x'], ['--budget', '-1'], ['--live-threshold', '']]) {
    assert.throws(() => parseArgs(argv, '/w'), /usage: mcp\.mjs/, argv.join(' '));
  }
});
