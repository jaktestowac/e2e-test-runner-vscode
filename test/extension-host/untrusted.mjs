// Runs inside VS Code in Restricted Mode. Nothing from the project may execute.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';

const EXT_ID = 'jaktestowac-pl.e2e-test-runner';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const tests = {
  async 'workspace really is untrusted'() {
    assert.equal(vscode.workspace.isTrusted, false);
  },

  async 'settings panel is read-only: setting and process messages are rejected'() {
    const ext = vscode.extensions.getExtension(EXT_ID);
    const e = ext.isActive ? ext.exports : await ext.activate();
    await e.refresh(); // wait for the first scan; the project list is empty before it
    assert.equal(e.projectIds().length, 1);
    await e.panelMessage({ type: 'setSetting', key: 'showBrowser', value: true });
    await e.panelMessage({ type: 'command', command: 'doctor' });
    await e.panelMessage({ type: 'toggleConfig', projectId: e.projectIds()[0], enabled: false });
    assert.equal(vscode.workspace.getConfiguration().get('e2eRunner.showBrowser'), false);
    const state = await e.panelState();
    assert.equal(state.trusted, false);
    assert.equal(state.projects[0].enabled, true);
    assert.equal(e.executions(), 0);
  },

  async 'project is shown with an explanation and nothing is listed or executed'() {
    const ext = vscode.extensions.getExtension(EXT_ID);
    const e = ext.isActive ? ext.exports : await ext.activate();
    await e.refresh();
    await sleep(2_000);
    const states = e.projectStates();
    assert.equal(states.length, 1);
    assert.equal(states[0].variants, 0);
    assert.equal(e.executions(), 0, 'a process was spawned in Restricted Mode');
    const item = e.findItem((i) => i.id === e.projectIds()[0]);
    assert.match(String(item.error), /Restricted Mode/);
  },

  async 'CodeLens offers nothing to run in Restricted Mode'() {
    const config = (await vscode.workspace.findFiles('e2e.config.ts', '**/node_modules/**', 1))[0];
    assert.ok(config, 'fixture config not found');
    // The command throws "Illegal argument" when no text model is loaded for the Uri: open it first.
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(config, '..', 'tests', 'outcomes.e2e.ts'));
    const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', doc.uri);
    assert.equal((lenses ?? []).filter((l) => l.command?.command === 'e2eRunner.runTest').length, 0);
  },
};
