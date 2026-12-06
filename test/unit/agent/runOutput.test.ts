// get_run_output (VSF-039): tail, paging, grep with context, several folders, no log, symlinked log,
// oversized log. Stub AgentCore over a temp project folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { AgentCore } from '../../../src/agent/core.ts';
import { READ_CAP, getRunOutput, grepLines } from '../../../src/agent/runOutput.ts';
import { AgentError } from '../../../src/agent/types.ts';
import { OUTPUT_LOG } from '../../../src/artifacts/outputLog.ts';
import { runDir } from '../../../src/artifacts/runPaths.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-output-'));
const cleanups: (() => void)[] = [];
const t_after = (fn: () => void): void => void cleanups.push(fn);
after(() => {
  for (const fn of cleanups) fn();
  rmSync(root, { recursive: true, force: true });
});

function core(folders: string[]): AgentCore {
  return {
    findRun: async (id: string) => {
      if (id !== 'r1') throw new AgentError('UNKNOWN_RUN', id);
      return { info: { id: 'p', rootPath: root }, run: { id: 'r1', folders, results: {} }, runs: [] };
    },
  } as unknown as AgentCore;
}
function writeLog(folder: string, lines: string[]): void {
  mkdirSync(runDir(root, folder), { recursive: true });
  writeFileSync(join(runDir(root, folder), OUTPUT_LOG), lines.join('\n') + '\n');
}
const numbered = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
const code = (c: string) => (e: unknown) => e instanceof AgentError && e.code === c;

test('default tail, tailLines, paging with nextLine and total line count', async () => {
  writeLog('f-a', numbered(250));
  const c = core(['f-a']);
  const tail = await getRunOutput(c, { runId: 'r1' });
  assert.deepEqual([tail.totalLines, tail.lines.length, tail.lines[0]!.n, tail.lines.at(-1)!.text, tail.nextLine], [250, 100, 151, 'line 250', undefined]);
  assert.deepEqual((await getRunOutput(c, { runId: 'r1', tailLines: 3 })).lines.map((l) => l.n), [248, 249, 250]);
  const p1 = await getRunOutput(c, { runId: 'r1', fromLine: 1, maxLines: 100 });
  assert.deepEqual([p1.lines[0]!.text, p1.lines.length, p1.nextLine], ['line 1', 100, 101]);
  const last = await getRunOutput(c, { runId: 'r1', fromLine: 201, maxLines: 100 });
  assert.deepEqual([last.lines.length, last.nextLine], [50, undefined]);
  await assert.rejects(getRunOutput(c, { runId: 'r1', tailLines: 5, fromLine: 1 }), code('BAD_INPUT'));
  await assert.rejects(getRunOutput(c, { runId: 'r1', grep: '' }), code('BAD_INPUT'));
  await assert.rejects(getRunOutput(c, { runId: 'nope' }), code('UNKNOWN_RUN'));
});

test('grep: case-insensitive, 2 lines of context, merged blocks, paged by matches', () => {
  const all = ['a', 'b', 'ERROR one', 'c', 'd', 'e', 'f', 'g', 'error two', 'error three', 'h', 'i', 'j'];
  const r = grepLines(all, 'error', 1, 100);
  assert.deepEqual(r.lines.map((l) => `${l.n}${l.match ? '*' : ''}`), ['1', '2', '3*', '4', '5', '7', '8', '9*', '10*', '11', '12']);
  assert.equal(r.nextLine, undefined);
  // A page that is full before the second block continues at it.
  const p = grepLines(all, 'error', 1, 5);
  assert.deepEqual([p.lines.map((l) => l.n), p.nextLine], [[1, 2, 3, 4, 5], 7]);
  const p2 = grepLines(all, 'error', p.nextLine!, 5);
  assert.deepEqual(p2.lines.map((l) => l.n), [7, 8, 9, 10, 11]);
  assert.deepEqual(grepLines(all, 'nothing', 1, 10).lines, []);
});

test('grep paging at any page size shows every line one big page shows, in order, with no empty page', () => {
  const all = ['a', 'hit', 'hit', 'hit', 'b', 'c', 'd', 'e', 'hit', 'f'];
  const whole = grepLines(all, 'hit', 1, 100).lines.map((l) => l.n);
  for (const size of [1, 2, 3, 5]) {
    const seen: number[] = [];
    let from: number | undefined = 1;
    for (let guard = 0; from !== undefined && guard < 50; guard++) {
      const page = grepLines(all, 'hit', from, size);
      assert.ok(page.lines.length > 0, `page at ${from} (size ${size}) is empty`);
      seen.push(...page.lines.map((l) => l.n));
      from = page.nextLine;
    }
    assert.deepEqual(seen, whole, `size ${size}`);
  }
});

test('an empty log says so', async () => {
  writeLog('f-empty', []);
  writeFileSync(join(runDir(root, 'f-empty'), OUTPUT_LOG), '');
  const r = await getRunOutput(core(['f-empty']), { runId: 'r1', grep: 'x' });
  assert.deepEqual([r.totalLines, r.notes], [0, ['output.log is empty']]);
});

test('a run folder that is a junction (or symlink) to elsewhere is not read', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'e2e-outside-'));
  t_after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, OUTPUT_LOG), 'secret\n');
  mkdirSync(runDir(root, ''), { recursive: true });
  symlinkSync(outside, runDir(root, 'f-junction'), 'junction');
  const r = await getRunOutput(core(['f-junction']), { runId: 'r1' });
  assert.deepEqual([r.lines, r.path, r.foldersWithOutput], [[], undefined, []]);
});

test('grep through the tool marks matches and says when nothing matched', async () => {
  writeLog('f-g', ['start', 'WARN: slow', 'end']);
  const c = core(['f-g']);
  const r = await getRunOutput(c, { runId: 'r1', grep: 'warn' });
  assert.deepEqual(r.lines.map((l) => [l.n, l.match ?? false]), [[1, false], [2, true], [3, false]]);
  const none = await getRunOutput(c, { runId: 'r1', grep: 'panic' });
  assert.deepEqual([none.lines, none.notes], [[], ['no line contains "panic"']]);
});

test('several folders: default is the last with a log, folder picks one, unknown folder is BAD_INPUT', async () => {
  writeLog('f-1', ['first run']);
  mkdirSync(runDir(root, 'f-2'), { recursive: true }); // a Debug invocation: no log
  const c = core(['f-1', 'f-2']);
  const r = await getRunOutput(c, { runId: 'r1' });
  assert.deepEqual([r.folder, r.foldersWithOutput, r.lines[0]!.text], ['f-1', ['f-1'], 'first run']);
  const empty = await getRunOutput(c, { runId: 'r1', folder: 'f-2' });
  assert.deepEqual([empty.totalLines, empty.lines, empty.path], [0, [], undefined]);
  assert.match(empty.notes[0]!, /no output\.log/);
  await assert.rejects(getRunOutput(c, { runId: 'r1', folder: '../f-1' }), code('BAD_INPUT'));
});

test('a run without any log returns a note, not an error', async () => {
  mkdirSync(runDir(root, 'f-old'), { recursive: true });
  const r = await getRunOutput(core(['f-old']), { runId: 'r1' });
  assert.deepEqual([r.folder, r.foldersWithOutput, r.lines], ['f-old', [], []]);
  assert.match(r.notes[0]!, /older runs/);
});

test('a symlinked output.log is not read', async (t) => {
  const outside = join(root, 'secret.txt');
  writeFileSync(outside, 'secret\n');
  mkdirSync(runDir(root, 'f-link'), { recursive: true });
  try {
    symlinkSync(outside, join(runDir(root, 'f-link'), OUTPUT_LOG));
  } catch {
    t.skip('symlinks need privileges here');
    return;
  }
  const r = await getRunOutput(core(['f-link']), { runId: 'r1' });
  assert.deepEqual([r.lines, r.path], [[], undefined]);
});

test('an oversized log is read from its end only, without the cut first line', async () => {
  const big = 'x'.repeat(999);
  const count = Math.ceil(READ_CAP / 1000) + 50;
  writeLog('f-big', Array.from({ length: count }, (_, i) => `${i + 1} ${big}`));
  const r = await getRunOutput(core(['f-big']), { runId: 'r1', tailLines: 1 });
  assert.ok(r.lines[0]!.text.startsWith(`${count} `));
  assert.ok(r.totalLines < count);
  assert.match(r.notes.join(), /only its end was read/);
  const first = await getRunOutput(core(['f-big']), { runId: 'r1', fromLine: 1, maxLines: 1 });
  assert.match(first.lines[0]!.text, /^\d+ x+/, 'the first line read is whole');
});
