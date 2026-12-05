// Multi-root workspace: two folders (npm and pnpm installs of the fixture) → two independent projects (FR-01 AC).
import assert from 'node:assert/strict';
import { sep } from 'node:path';
import * as vscode from 'vscode';

const EXT_ID = 'jaktestowac-pl.e2e-test-runner';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api() {
  const ext = vscode.extensions.getExtension(EXT_ID);
  return ext.isActive ? ext.exports : ext.activate();
}

export const tests = {
  async 'two folders give two projects, each with its own 40 variants'() {
    const e = await api();
    await e.refresh();
    const end = Date.now() + 90_000;
    let states = e.projectStates();
    while (!(states.length === 2 && states.every((s) => s.variants === 40)) && Date.now() < end) {
      await sleep(500);
      states = e.projectStates();
    }
    assert.deepEqual(states.map((s) => s.label).sort(), ['0.26.1 / e2e.config.ts', '0.26.1-pnpm / e2e.config.ts']);
    assert.ok(states.every((s) => s.variants === 40 && !s.error), JSON.stringify(states));
    const ids = e.projectIds();
    assert.equal(new Set(ids).size, 2);
  },

  async 'one request runs a test in each project with that project\'s own install and output'() {
    const e = await api();
    e.lastResults().clear();
    const leaves = e.projectIds().map((pid) => e.findItem((i) => i.id.startsWith(`${pid}|v:`) && i.label === 'wide' && i.parent?.label === 'passes'));
    assert.equal(leaves.filter(Boolean).length, 2);
    await e.run(leaves.map((l) => l.id), 'run');
    assert.deepEqual(leaves.map((l) => e.lastResults().get(l.id)), ['passed', 'passed']);
    const outputs = leaves.map((l) => e.evidence(l.id)?.runId && l.uri.fsPath.split(sep).includes('0.26.1-pnpm'));
    assert.equal(outputs.filter(Boolean).length, 1, 'exactly one of the two runs belongs to the pnpm folder');
  },
};
