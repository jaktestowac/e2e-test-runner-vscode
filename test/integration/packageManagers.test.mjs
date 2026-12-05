// Integration (real e2e 0.26.1, ~30 s): the extension's resolution, discovery and a single exact run work
// for npm and pnpm installs (PRD FR-01). Run: npm run test:integration
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { prepare } from '../../fixture/harness.mjs';
import { AdapterV026 } from '../../src/runner/adapters/v0_26/adapter.ts';
import { runProcess } from '../../src/runner/processSupervisor.ts';
import { resolveProject } from '../../src/projects/runtimeResolver.ts';
import { readFile } from 'node:fs/promises';
import { planRun } from '../../src/testing/selectionPlanner.ts';

const env = { ...process.env, E2E_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' };
const adapter = new AdapterV026(runProcess, env);
const bridge = resolve(import.meta.dirname, '..', '..', 'src', 'runner', 'interrupt-bridge.mjs');
const signal = new AbortController().signal;

for (const pm of ['npm', 'pnpm']) {
  describe(`${pm} install`, () => {
    const dir = prepare('0.26.1', { pm });

    test('layout: e2e is found through node_modules', () => {
      assert.ok(readdirSync(join(dir, 'node_modules')).includes('e2e'));
      if (pm === 'pnpm') assert.ok(readdirSync(join(dir, 'node_modules')).includes('.pnpm'), 'expected the pnpm layout');
    });

    test('resolve, discover, plan and run one exact test', async () => {
      const resolution = await resolveProject(join(dir, 'e2e.config.ts'), dir, {
        fs: { readFile: (p) => readFile(p, 'utf8').catch(() => undefined) },
        node: async () => ({ executable: process.execPath, version: process.version, source: 'test' }),
        adapters: [adapter],
      });
      assert.ok(resolution.ok, JSON.stringify(resolution.diagnostics ?? []));
      const ctx = resolution.project.context;
      assert.equal(ctx.e2eVersion, '0.26.1');

      const { variants } = await adapter.discover(ctx, signal, 60_000);
      assert.equal(variants.length, 40);

      const target = variants.find((v) => v.titlePath.join() === 'same line A' && v.target === 'wide');
      const plan = await planRun({ variants, intent: { include: [target.id], exclude: [] }, preflight: (s) => adapter.preflight(ctx, s, signal, 60_000) });
      assert.equal(plan.kind, 'exact');

      const outcome = await adapter.run(ctx, { selection: plan.invocations[0].selection, outputDir: `.e2e/vscode-runs/int-${pm}`, flags: [], bridgePath: bridge }, { signal });
      assert.equal(outcome.exitCode, 0, outcome.stderrTail);
      assert.deepEqual(outcome.report.results.map((r) => `${r.frameworkId === target.frameworkId}:${r.verdict}`), ['true:passed']);
      assert.equal(pathToFileURL(ctx.cliEntry).href.includes('node_modules'), true);
    });
  });
}
