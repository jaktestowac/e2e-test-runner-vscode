// Performance guards (PRD §4.3). Budgets are the PRD targets; measured values are recorded by
// scripts/perf.mjs in docs/release/. These guards catch regressions, not machine noise: they take the
// median of several runs.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';
import { runProcess } from '../../../src/runner/processSupervisor.ts';
import { buildIndex } from '../../../src/testing/intent.ts';
import { reconcile, type CollectionLike, type ItemLike } from '../../../src/testing/reconcile.ts';
import { buildProjectTree, type NodeSpec } from '../../../src/testing/treeModel.ts';
import { syntheticListing } from '../../support/synthetic.ts';

class Item implements ItemLike<Item> {
  readonly id: string;
  path: string | undefined;
  readonly children: Coll = new Coll();
  constructor(s: NodeSpec) {
    this.id = s.id;
    this.path = s.path;
  }
}
class Coll implements CollectionLike<Item> {
  private readonly m = new Map<string, Item>();
  get = (id: string): Item | undefined => this.m.get(id);
  add = (i: Item): void => void this.m.set(i.id, i);
  delete = (id: string): void => void this.m.delete(id);
  forEach = (cb: (i: Item) => void): void => this.m.forEach(cb);
}
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test('1,000-variant listing: parse + tree + index + reconcile stays under 500 ms', () => {
  const json = syntheticListing(1000);
  const info = { id: 'p', label: 'perf', rootPath: resolve('/perf'), configPath: resolve('/perf/e2e.config.ts') };
  const root = new Coll();
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    const variants = parseListOutput(json, 'p');
    const spec = buildProjectTree(info, variants);
    buildIndex([spec]);
    reconcile(root, [spec], { create: (s) => new Item(s), mustRecreate: (it, s) => it.path !== s.path, apply: () => {} });
    times.push(performance.now() - t0);
    assert.equal(variants.length, 1000);
  }
  assert.ok(median(times) < 500, `median ${median(times).toFixed(1)} ms`);
});

test('Stop reaches the child (first interrupt rung) within 250 ms', async () => {
  const code = `process.on('message', () => { process.stdout.write(String(Date.now())); process.exit(130); }); process.stdout.write('ready\\n'); setTimeout(() => {}, 60000);`;
  const latencies: number[] = [];
  for (let i = 0; i < 5; i++) {
    const controller = new AbortController();
    let abortedAt = 0;
    const r = await runProcess(
      { executable: process.execPath, args: ['-e', code], cwd: process.cwd(), env: process.env },
      {
        signal: controller.signal,
        ipc: true,
        ladder: { message: { type: 'e2e-runner:interrupt' }, rungs: 3, rungIntervalMs: 5000 },
        onStdout: (c) => {
          if (c.includes('ready')) {
            abortedAt = Date.now();
            controller.abort();
          }
        },
      },
    );
    latencies.push(Number(r.stdout.replace('ready\n', '')) - abortedAt);
  }
  assert.ok(median(latencies) < 250, `median ${median(latencies)} ms (${latencies.join(', ')})`);
});
