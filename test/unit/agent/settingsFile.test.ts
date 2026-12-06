import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSettingsText, settingSources, stripJsonc } from '../../../src/agent/settingsFile.ts';

test('comments go, comment-like text inside strings stays', () => {
  const text = '{\n "a": "http://x/*y*/", // line\n /* block */ "b": "q\\"//r" }';
  assert.deepEqual(JSON.parse(stripJsonc(text)), { a: 'http://x/*y*/', b: 'q"//r' });
});

test('trailing commas in objects and arrays are removed, other commas stay', () => {
  assert.deepEqual(JSON.parse(stripJsonc('{ "a": [1, 2, ], "b": ",}", }')), { a: [1, 2], b: ',}' });
});

test('setting sources: a flag wins, a valid file value is "settings", an invalid or missing one is "default" (VSF-028)', () => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-src-'));
  try {
    assert.deepEqual(settingSources(root).file, undefined);
    mkdirSync(join(root, '.vscode'));
    writeFileSync(join(root, '.vscode', 'settings.json'), '{ "e2eRunner.costBudgetPerRun": 3, "e2eRunner.liveConfirmThreshold": -5 }');
    const { file, sources } = settingSources(root, { nodePath: '/n' });
    assert.equal(file, join(root, '.vscode', 'settings.json'));
    assert.deepEqual([sources.costBudgetPerRun, sources.liveConfirmThreshold, sources.nodePath, sources.discoveryTimeoutMs], ['settings', 'default', 'flag', 'default']);
    // A flag the sanitizer rejects leaves the default in force.
    assert.equal(settingSources(root, { costBudgetPerRun: -1 }).sources.costBudgetPerRun, 'default');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a .code-workspace file contributes its settings block; broken text gives no settings', () => {
  assert.deepEqual(parseSettingsText('{ "folders": [{ "path": "." }], "settings": { "e2eRunner.nodePath": "n" } }'), { 'e2eRunner.nodePath': 'n' });
  assert.deepEqual(parseSettingsText('{ broken'), {});
  assert.deepEqual(parseSettingsText('[1]'), {});
});
