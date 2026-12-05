import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSettingsText, stripJsonc } from '../../../src/agent/settingsFile.ts';

test('comments go, comment-like text inside strings stays', () => {
  const text = '{\n "a": "http://x/*y*/", // line\n /* block */ "b": "q\\"//r" }';
  assert.deepEqual(JSON.parse(stripJsonc(text)), { a: 'http://x/*y*/', b: 'q"//r' });
});

test('trailing commas in objects and arrays are removed, other commas stay', () => {
  assert.deepEqual(JSON.parse(stripJsonc('{ "a": [1, 2, ], "b": ",}", }')), { a: [1, 2], b: ',}' });
});

test('a .code-workspace file contributes its settings block; broken text gives no settings', () => {
  assert.deepEqual(parseSettingsText('{ "folders": [{ "path": "." }], "settings": { "e2eRunner.nodePath": "n" } }'), { 'e2eRunner.nodePath': 'n' });
  assert.deepEqual(parseSettingsText('{ broken'), {});
  assert.deepEqual(parseSettingsText('[1]'), {});
});
