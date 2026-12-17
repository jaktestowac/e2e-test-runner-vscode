import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { atOrPast, latestFallbackCommand, listsE2e, parseStable, redactUrl, registryInfo, registryUrl, updateCommand, updateTargets } from '../../../src/commands/updateE2e.ts';

// Shapes seen on npm 2026-12-17 (`npm view e2e time`): stable releases, nightlies of the next minor.
const SEEN = ['0.25.0', '0.25.3', '0.26.0', '0.26.1', '0.26.2-nightly-20261203030525', '0.27.0-nightly-20261217143832'];

describe('parseStable', () => {
  test('releases only', () => {
    assert.deepEqual(parseStable('0.26.1'), [0, 26, 1]);
    for (const v of ['0.27.0-nightly-20261217143832', '0.26', '^0.26.1', 'latest', '0.26.1 ', '']) assert.equal(parseStable(v), undefined, v);
  });
});

describe('updateTargets', () => {
  test('today: newest 0.26 release; nightlies of 0.26 and 0.27 are not offered', () => {
    assert.deepEqual(updateTargets(SEEN, '0.26'), { supported: '0.26.1' });
  });

  test('a stable newer minor is offered as newer', () => {
    assert.deepEqual(updateTargets([...SEEN, '0.27.0', '0.27.1'], '0.26'), { supported: '0.26.1', newer: '0.27.1' });
  });

  test('numeric, not string, order (0.26.10 > 0.26.9; 0.100.0 > 0.27.0)', () => {
    assert.deepEqual(updateTargets(['0.26.9', '0.26.10', '0.27.0', '0.100.0'], '0.26'), { supported: '0.26.10', newer: '0.100.0' });
  });

  test('no release in the supported line → only newer', () => {
    assert.deepEqual(updateTargets(['0.25.3', '0.27.0'], '0.26'), { newer: '0.27.0' });
  });

  test('nothing newer than the line → no newer; nothing at all → empty', () => {
    assert.deepEqual(updateTargets(['0.25.3', '0.26.0'], '0.26'), { supported: '0.26.0' });
    assert.deepEqual(updateTargets([], '0.26'), {});
  });
});

describe('atOrPast', () => {
  test('same release or later → true; earlier, unknown or not installed → false', () => {
    assert.equal(atOrPast('0.26.1', '0.26.1'), true);
    assert.equal(atOrPast('0.26.2', '0.26.1'), true);
    assert.equal(atOrPast('0.26.0', '0.26.1'), false);
    assert.equal(atOrPast('0.25.9', '0.26.1'), false);
    assert.equal(atOrPast(undefined, '0.26.1'), false);
    assert.equal(atOrPast('garbage', '0.26.1'), false);
  });

  test('a nightly of a later release is past it (no silent downgrade); a nightly of the same release is not', () => {
    assert.equal(atOrPast('0.26.2-nightly-20261203030525', '0.26.1'), true);
    assert.equal(atOrPast('0.26.1-nightly-1', '0.26.1'), false);
  });
});

describe('registryInfo', () => {
  test('versions without deprecated ones, and the latest tag', () => {
    const doc = { name: 'e2e', 'dist-tags': { latest: '0.26.1', nightly: '0.27.0-nightly-1' }, versions: { '0.26.0': { deprecated: 'broken' }, '0.26.1': {} } };
    assert.deepEqual(registryInfo(doc), { versions: ['0.26.1'], latest: '0.26.1' });
  });

  test('anything malformed → empty', () => {
    for (const bad of [null, 'x', 1, {}, { versions: null }, { versions: 'x' }]) assert.deepEqual(registryInfo(bad), { versions: [] });
    assert.deepEqual(registryInfo({ versions: {}, 'dist-tags': { latest: 1 } }), { versions: [] });
  });
});

describe('registryUrl and redactUrl', () => {
  test('default, custom with and without trailing slash, non-http ignored', () => {
    assert.equal(registryUrl(undefined), 'https://registry.npmjs.org/e2e');
    assert.equal(registryUrl('https://npm.example.com/repo/'), 'https://npm.example.com/repo/e2e');
    assert.equal(registryUrl('https://npm.example.com/repo'), 'https://npm.example.com/repo/e2e');
    assert.equal(registryUrl('file:///etc'), 'https://registry.npmjs.org/e2e');
  });

  test('credentials in a registry URL are not shown', () => {
    assert.equal(redactUrl('fetch failed for https://user:t0k3n@npm.example.com/e2e'), 'fetch failed for https://***@npm.example.com/e2e');
    assert.equal(redactUrl('https://registry.npmjs.org/e2e answered HTTP 404'), 'https://registry.npmjs.org/e2e answered HTTP 404');
  });
});

describe('listsE2e', () => {
  test('any dependency section; otherwise or invalid → false', () => {
    assert.equal(listsE2e('{"devDependencies":{"e2e":"^0.26.1"}}'), true);
    assert.equal(listsE2e('{"dependencies":{"e2e":"0.26.1"}}'), true);
    assert.equal(listsE2e('{"devDependencies":{"e2e-utils":"1"}}'), false);
    assert.equal(listsE2e('{"name":"x"}'), false);
    assert.equal(listsE2e('{not json'), false);
  });
});

describe('updateCommand', () => {
  test('one-off runner pinned to the target, per package manager (docs: cli.mdx e2e upgrade); yarn uses npx (Yarn 1 has no dlx)', () => {
    assert.equal(updateCommand('npm', '0.26.1', false).text, 'npx --yes e2e@0.26.1 upgrade 0.26.1');
    assert.equal(updateCommand('yarn', '0.26.1', false).text, 'npx --yes e2e@0.26.1 upgrade 0.26.1');
    assert.equal(updateCommand('pnpm', '0.26.1', false).text, 'pnpm dlx e2e@0.26.1 upgrade 0.26.1');
    assert.equal(updateCommand('bun', '0.26.1', false).text, 'bunx e2e@0.26.1 upgrade 0.26.1');
  });

  test('the latest release is passed as `latest` so the saved ^ range is kept ("The saved range")', () => {
    assert.equal(updateCommand('npm', '0.26.1', false, true).text, 'npx --yes e2e@0.26.1 upgrade latest');
  });

  test('dry run adds --dry-run and nothing else', () => {
    assert.deepEqual(updateCommand('npm', '0.26.1', true).args, ['--yes', 'e2e@0.26.1', 'upgrade', '0.26.1', '--dry-run']);
  });

  test('anything but a release version is refused (no shell text from registry data)', () => {
    for (const v of ['0.26.1; rm -rf /', 'latest', '0.27.0-nightly-1']) assert.throws(() => updateCommand('npm', v, false), /not a release version/);
  });

  test('fallback without a version list: e2e@latest upgrade latest', () => {
    assert.equal(latestFallbackCommand('npm', false).text, 'npx --yes e2e@latest upgrade latest');
    assert.equal(latestFallbackCommand('pnpm', true).text, 'pnpm dlx e2e@latest upgrade latest --dry-run');
  });
});
