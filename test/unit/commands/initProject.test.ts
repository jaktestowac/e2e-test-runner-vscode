import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectPackageManager, initCommand, installCommand, versionLineOf } from '../../../src/commands/initProject.ts';

test('package manager from lockfiles, then the packageManager field, else npm', () => {
  assert.equal(detectPackageManager(['pnpm-lock.yaml', 'package.json']), 'pnpm');
  assert.equal(detectPackageManager(['yarn.lock']), 'yarn');
  assert.equal(detectPackageManager(['bun.lock']), 'bun');
  assert.equal(detectPackageManager(['package-lock.json'], 'pnpm@9.0.0'), 'npm');
  assert.equal(detectPackageManager(['package.json'], 'pnpm@9.0.0'), 'pnpm');
  assert.equal(detectPackageManager([]), 'npm');
});

test('init is pinned to the supported e2e line; quick adds --yes', () => {
  assert.equal(initCommand('npm', '0.26', false).text, 'npx e2e@0.26 init');
  assert.equal(initCommand('npm', '0.26', true).text, 'npx --yes e2e@0.26 init --yes');
  assert.equal(initCommand('pnpm', '0.26', true).text, 'pnpm dlx e2e@0.26 init --yes');
  assert.equal(initCommand('yarn', '0.26', false).text, 'yarn dlx e2e@0.26 init');
  assert.equal(initCommand('bun', '0.26', true).text, 'bunx e2e@0.26 init --yes');
  assert.deepEqual(initCommand('pnpm', '0.26', false).args, ['dlx', 'e2e@0.26', 'init']);
});

test('install command and version line', () => {
  assert.equal(installCommand('npm'), 'npm install');
  assert.equal(installCommand('pnpm'), 'pnpm install');
  assert.equal(versionLineOf('0.26.x'), '0.26');
});
