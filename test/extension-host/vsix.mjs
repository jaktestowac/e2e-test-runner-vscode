// VSIX smoke test: the extension is installed from the packaged .vsix (not loaded from the repo).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sep } from 'node:path';
import * as vscode from 'vscode';

const EXT_ID = 'jaktestowac-pl.e2e-test-runner';

export const tests = {
  async 'the installed VSIX is loaded, not the repository'() {
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, 'extension not installed');
    assert.match(ext.extensionPath, new RegExp(`vsix-extensions\\${sep}`), ext.extensionPath);
    const repoManifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.equal(ext.packageJSON.version, repoManifest.version);
  },

  async 'activates in production mode without test hooks'() {
    const ext = vscode.extensions.getExtension(EXT_ID);
    const api = ext.isActive ? ext.exports : await ext.activate();
    assert.equal(api, undefined);
  },

  async 'discovers the fixture from the packaged build'() {
    const written = await vscode.commands.executeCommand('e2eRunner.showStats');
    const json = written.find((f) => f.endsWith('.json'));
    assert.ok(json, `no stats written: ${written}`);
    const stats = JSON.parse(readFileSync(json, 'utf8'));
    assert.equal(stats.tests, 19);
    assert.equal(stats.variants.total, 40);
  },
};
