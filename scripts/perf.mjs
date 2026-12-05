// Measures the PRD §4.3 performance targets on this machine and writes docs/release/perf-<platform>.json.
// 1. Extension overhead vs the plain CLI: 30 warm paired runs of `e2e list` (raw) vs adapter.discover
//    (same process + parsing + validation); overhead = discover − raw for each pair.
// 2. Tree update for 1,000 variants after JSON parse: parse + tree + index + reconcile.
// 3. Stop acknowledgement: abort → first interrupt rung received by the child.
// Usage: node scripts/perf.mjs   (needs the fixture: npm run fixture)
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { prepare } from '../fixture/harness.mjs';
import { AdapterV026, listCommand } from '../src/runner/adapters/v0_26/adapter.ts';
import { parseListOutput } from '../src/runner/adapters/v0_26/listContract.ts';
import { runProcess } from '../src/runner/processSupervisor.ts';
import { buildIndex } from '../src/testing/intent.ts';
import { reconcile } from '../src/testing/reconcile.ts';
import { buildProjectTree } from '../src/testing/treeModel.ts';
import { syntheticListing } from '../test/support/synthetic.ts';

const RUNS = Number(process.env.PERF_RUNS ?? 30);
const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const summary = (xs) => ({ runs: xs.length, p50: +pct(xs, 50).toFixed(1), p95: +pct(xs, 95).toFixed(1), max: +Math.max(...xs).toFixed(1) });

const dir = prepare('0.26.1');
const project = {
  id: 'perf',
  rootPath: dir,
  configPath: join(dir, 'e2e.config.ts'),
  e2eVersion: '0.26.1',
  cliEntry: join(dir, 'node_modules', 'e2e', 'dist', 'cli', 'bin.js'),
  nodeExecutable: process.execPath,
};
const env = { ...process.env, E2E_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' };
const adapter = new AdapterV026(runProcess, env);
const signal = new AbortController().signal;

// 1. overhead (2 warm-up pairs, then RUNS pairs; order alternates to spread cache effects)
const raw = [];
const ext = [];
for (let i = -2; i < RUNS; i++) {
  const measureRaw = async () => {
    const t0 = performance.now();
    const r = await runProcess(listCommand(project, env), { signal });
    if (r.exitCode !== 0) throw new Error(`raw list failed: ${r.stderr}`);
    return performance.now() - t0;
  };
  const measureExt = async () => {
    const t0 = performance.now();
    await adapter.discover(project, signal, 60_000);
    return performance.now() - t0;
  };
  const [a, b] = i % 2 === 0 ? [await measureRaw(), await measureExt()] : [await measureExt(), await measureRaw()].reverse();
  if (i >= 0) {
    raw.push(a);
    ext.push(b);
  }
}
const overhead = ext.map((e, i) => e - raw[i]);

// 1b. the extension's own in-process work on the real listing (parse + validate + tree), without
// the CLI's run-to-run noise, which is larger than this work.
const realStdout = (await runProcess(listCommand(project, env), { signal })).stdout;
const inProcess = [];
for (let i = 0; i < RUNS; i++) {
  const t0 = performance.now();
  const variants = parseListOutput(realStdout, 'perf');
  buildIndex([buildProjectTree({ id: 'perf', label: 'perf', rootPath: dir, configPath: project.configPath }, variants)]);
  inProcess.push(performance.now() - t0);
}

// 2. tree update for 1,000 variants
const json = syntheticListing(1000);
const info = { id: 'p', label: 'perf', rootPath: resolve('/perf'), configPath: resolve('/perf/e2e.config.ts') };
class Coll {
  m = new Map();
  get = (id) => this.m.get(id);
  add = (i) => void this.m.set(i.id, i);
  delete = (id) => void this.m.delete(id);
  forEach = (cb) => this.m.forEach(cb);
}
const tree = [];
const root = new Coll();
for (let i = 0; i < RUNS; i++) {
  const t0 = performance.now();
  const spec = buildProjectTree(info, parseListOutput(json, 'p'));
  buildIndex([spec]);
  reconcile(root, [spec], { create: (s) => ({ id: s.id, path: s.path, children: new Coll() }), mustRecreate: (it, s) => it.path !== s.path, apply: () => {} });
  tree.push(performance.now() - t0);
}

// 3. stop acknowledgement
const code = `process.on('message', () => { process.stdout.write(String(Date.now())); process.exit(130); }); process.stdout.write('ready\\n'); setTimeout(() => {}, 60000);`;
const stop = [];
for (let i = 0; i < RUNS; i++) {
  const controller = new AbortController();
  let at = 0;
  const r = await runProcess(
    { executable: process.execPath, args: ['-e', code], cwd: process.cwd(), env: process.env },
    { signal: controller.signal, ipc: true, ladder: { message: { type: 'e2e-runner:interrupt' }, rungs: 3, rungIntervalMs: 5000 }, onStdout: (c) => c.includes('ready') && ((at = Date.now()), controller.abort()) },
  );
  stop.push(Number(r.stdout.replace('ready\n', '')) - at);
}

const result = {
  measuredAt: new Date().toISOString(),
  machine: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, cores: cpus().length, memoryGb: +(totalmem() / 2 ** 30).toFixed(1), node: process.version },
  e2e: '0.26.1',
  targets: { overheadP95Ms: 500, treeUpdate1000P95Ms: 500, stopAckMs: 250 },
  rawListMs: summary(raw),
  extensionDiscoverMs: summary(ext),
  overheadMs: summary(overhead),
  overheadNote: 'overheadMs is discover − raw per pair; it includes CLI run-to-run noise (can be negative). inProcessMs is the extension work itself.',
  inProcessMs: summary(inProcess),
  treeUpdate1000Ms: summary(tree),
  stopAckMs: summary(stop),
};
result.pass = { overhead: result.overheadMs.p95 <= 500 && result.inProcessMs.p95 <= 500, treeUpdate: result.treeUpdate1000Ms.p95 <= 500, stopAck: result.stopAckMs.p95 <= 250 };
const outDir = join(resolve(import.meta.dirname, '..'), 'docs', 'release');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `perf-${platform()}.json`), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ overheadMs: result.overheadMs, inProcessMs: result.inProcessMs, treeUpdate1000Ms: result.treeUpdate1000Ms, stopAckMs: result.stopAckMs, pass: result.pass }, null, 1));
