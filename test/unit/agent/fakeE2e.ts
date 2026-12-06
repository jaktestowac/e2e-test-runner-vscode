// Shared by the agent tests: a fixture project on disk and a fake e2e process for the real
// AdapterV026. `list` answers with the 0.26.1 contract listing, filtered like e2e's positionals,
// --grep and --target; `run` writes the 0.26.1 contract report into --output.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunProcess } from '../../../src/runner/adapters/v0_26/adapter.ts';

const FIX = new URL('../../fixtures/contracts/0.26.1/', import.meta.url);
export const LIST_TEXT = readFileSync(new URL('list.json', FIX), 'utf8');
export const REPORT_URL = new URL('run-report.json', FIX);
const REPORT_TEXT = readFileSync(REPORT_URL, 'utf8');
const DOCTOR_TEXT = readFileSync(new URL('doctor.json', FIX), 'utf8');

interface Pair {
  file: string;
  kind: string;
  target: string;
  titlePath: string[];
  source: { line: number };
}

export function filterList(args: readonly string[], greedyGrep = false): string {
  const files: string[] = [];
  const greps: RegExp[] = [];
  let targets: string[] | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--grep') greps.push(new RegExp(args[++i]!));
    else if (args[i] === '--target') targets = args[++i]!.split(',');
    else files.push(args[i]!);
  }
  const all = JSON.parse(LIST_TEXT) as { pairs: Pair[] };
  if (files.length === 0 && greps.length === 0 && !targets) return LIST_TEXT;
  const pairs = all.pairs.filter((p) => {
    const fileOk =
      files.length === 0 ||
      files.some((f) => {
        const m = /^(.+):(\d+)$/.exec(f);
        return m ? p.file === m[1] && p.source.line === Number(m[2]) : p.file === f;
      });
    return p.kind === 'test' && fileOk && (greps.length === 0 || greps.some((g) => g.test(p.titlePath.join(' ')))) && (!targets || targets.includes(p.target));
  });
  if (greedyGrep && greps.length > 0) {
    const matchedFiles = new Set(pairs.map((p) => p.file));
    for (const p of all.pairs) if (p.kind === 'test' && matchedFiles.has(p.file) && (!targets || targets.includes(p.target)) && !pairs.includes(p)) pairs.push(p);
  }
  return JSON.stringify({ ...all, pairs });
}

export interface FakeE2e {
  exec: RunProcess;
  lists: string[][];
  runs: string[][];
  /** `e2e doctor` calls (answered with the 0.26.1 doctor fixture). */
  doctors: number;
  /** Milliseconds a run takes (abortable). */
  runDelayMs: number;
  /** What a run writes to stderr and stdout before it ends. */
  runOutput: { stderr: string; stdout: string };
  /** A run that writes no report (e2e failed before any test ran). */
  runWithoutReport: boolean;
  /** A listing with --grep also returns the other tests of the matched files (forces widening, VSF-042). */
  greedyGrep: boolean;
}

export function fakeE2e(): FakeE2e {
  const fake: FakeE2e = {
    lists: [],
    runs: [],
    doctors: 0,
    runDelayMs: 0,
    runOutput: { stderr: '', stdout: '' },
    runWithoutReport: false,
    greedyGrep: false,
    exec: async (cmd, opts) => {
      const base = { signal: null, stderr: '', timedOut: false, truncated: false, durationMs: 1 };
      const list = cmd.args.indexOf('list');
      if (list >= 0) {
        const args = cmd.args.slice(list + 1, cmd.args.indexOf('--config'));
        fake.lists.push(args);
        return { ...base, exitCode: 0, aborted: false, stdout: filterList(args, fake.greedyGrep) };
      }
      if (cmd.args.includes('doctor')) {
        fake.doctors++;
        return { ...base, exitCode: 0, aborted: false, stdout: DOCTOR_TEXT };
      }
      const run = cmd.args.indexOf('run');
      fake.runs.push(cmd.args.slice(run + 1));
      if (fake.runOutput.stderr) opts?.onStderr?.(fake.runOutput.stderr);
      if (fake.runOutput.stdout) opts?.onStdout?.(fake.runOutput.stdout);
      const aborted = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), fake.runDelayMs);
        opts?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (aborted) return { ...base, exitCode: null, aborted: true, stdout: '' };
      if (fake.runWithoutReport) return { ...base, exitCode: 1, aborted: false, stdout: '', stderr: fake.runOutput.stderr };
      const out = join(cmd.cwd, cmd.args[cmd.args.indexOf('--output') + 1]!);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'report.json'), REPORT_TEXT);
      return { ...base, exitCode: 1, aborted: false, stdout: '' };
    },
  };
  return fake;
}

/** An e2e project folder with an installed-looking e2e 0.26.1 and the given workspace settings. */
export function makeProject(root: string, settings: Record<string, unknown> = {}): void {
  writeFileSync(join(root, 'e2e.config.ts'), '');
  mkdirSync(join(root, 'node_modules', 'e2e'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'e2e', 'package.json'), JSON.stringify({ name: 'e2e', version: '0.26.1', bin: { e2e: 'dist/cli/bin.js' } }));
  mkdirSync(join(root, '.vscode'), { recursive: true });
  writeFileSync(join(root, '.vscode', 'settings.json'), JSON.stringify(settings));
}

export const testNode = [{ id: 'test', resolve: async () => ({ executable: process.execPath, version: '24.0.0', source: 'test' }) }];
