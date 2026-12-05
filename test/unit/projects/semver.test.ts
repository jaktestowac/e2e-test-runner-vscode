import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, parseVersion, satisfies } from '../../../src/projects/semver.ts';

test('the real e2e 0.26.1 engines range', () => {
  const range = '^22.22.3 || >=24.8.0';
  for (const v of ['v22.22.3', 'v22.30.0', 'v24.8.0', 'v24.18.0', 'v26.0.0']) assert.ok(satisfies(v, range), v);
  for (const v of ['v22.22.2', 'v23.5.0', 'v24.7.9', 'v20.19.0', 'v21.0.0']) assert.ok(!satisfies(v, range), v);
});

test('common operators', () => {
  assert.ok(satisfies('1.2.3', '1.2.3'));
  assert.ok(satisfies('1.9.0', '1'));
  assert.ok(satisfies('1.2.9', '~1.2.0') && !satisfies('1.3.0', '~1.2.0'));
  assert.ok(satisfies('0.26.5', '^0.26.0') && !satisfies('0.27.0', '^0.26.0'));
  assert.ok(satisfies('2.0.0', '>=1.0.0 <3.0.0') && !satisfies('3.0.0', '>=1.0.0 <3.0.0'));
  assert.ok(satisfies('5.0.0', '*'));
  assert.ok(satisfies('22.1.0', '>= 22'));
  assert.ok(!satisfies('not-a-version', '*'));
});

test('prereleases sort before releases', () => {
  const a = parseVersion('0.26.2-nightly-20261203030525')!;
  const b = parseVersion('0.26.2')!;
  assert.ok(compare(a, b) < 0);
  assert.ok(compare(parseVersion('0.26.1')!, a) < 0);
});
