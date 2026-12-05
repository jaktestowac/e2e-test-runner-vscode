import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseCliError } from '../../../src/runner/errors.ts';

const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/contracts/0.26.1/${name}`, import.meta.url), 'utf8');

test('parses captured NO_TESTS and COLLECTION_ERROR stderr', () => {
  const noTests = parseCliError(fixture('list-no-match.stderr.txt'), 2);
  assert.equal(noTests.code, 'NO_TESTS');
  assert.match(noTests.message, /none is runnable/);
  const collection = parseCliError(fixture('list-syntax-error.stderr.txt'), 2);
  assert.equal(collection.code, 'COLLECTION_ERROR');
  assert.match(collection.message, /broken\.e2e\.ts/);
});

test('skips noise before the code line', () => {
  const err = parseCliError('(node:1) ExperimentalWarning: x\nINVALID_CONFIG: target "wide" is bad\n', 2);
  assert.equal(err.code, 'INVALID_CONFIG');
  assert.equal(err.message, 'target "wide" is bad');
});

test('falls back to UNKNOWN with the first line', () => {
  const err = parseCliError('Segmentation fault\n', 139);
  assert.equal(err.code, 'UNKNOWN');
  assert.equal(err.message, 'Segmentation fault');
  assert.equal(err.exitCode, 139);
  assert.equal(parseCliError('', 1).message, 'e2e exited with code 1');
});
