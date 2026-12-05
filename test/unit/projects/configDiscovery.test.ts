import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { isExcluded, selectConfigs } from '../../../src/projects/configDiscovery.ts';

const p = (...parts: string[]): string => join('/ws', ...parts);

test('finds one config per directory across nested projects', () => {
  const r = selectConfigs([p('e2e.config.ts'), p('apps', 'admin', 'e2e.config.mjs'), p('apps', 'shop', 'e2e.config.mts')]);
  assert.deepEqual(r.configs.sort(), [p('apps', 'admin', 'e2e.config.mjs'), p('apps', 'shop', 'e2e.config.mts'), p('e2e.config.ts')].sort());
  assert.deepEqual(r.diagnostics, []);
});

test('TS wins over JS in the same directory', () => {
  assert.deepEqual(selectConfigs([p('e2e.config.js'), p('e2e.config.ts')]).configs, [p('e2e.config.ts')]);
});

test('two TS (or two JS) configs in one directory are ambiguous', () => {
  const r = selectConfigs([p('e2e.config.ts'), p('e2e.config.mts'), p('other', 'e2e.config.js'), p('other', 'e2e.config.mjs')]);
  assert.deepEqual(r.configs, []);
  assert.deepEqual(r.diagnostics.map((d) => d.diagnostic.code), ['CONFIG_AMBIGUOUS', 'CONFIG_AMBIGUOUS']);
});

test('ignores dependency, build and output folders and other file names', () => {
  const r = selectConfigs([p('node_modules', 'pkg', 'e2e.config.ts'), p('dist', 'e2e.config.js'), p('.e2e', 'e2e.config.ts'), p('e2e.config.cjs'), p('my.e2e.config.ts')]);
  assert.deepEqual(r.configs, []);
  assert.ok(isExcluded('C:\\ws\\node_modules\\x\\e2e.config.ts'));
});

test('de-duplicates the same directory reached by different spellings', () => {
  const r = selectConfigs([p('App', 'e2e.config.ts'), p('app', 'e2e.config.ts')], (d) => d.toLowerCase());
  assert.equal(r.configs.length, 1);
});
