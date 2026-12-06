// run_changed (VSF-032) against a real temporary git repository and the fake e2e process.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { changedFiles, type GitRunner } from '../../../src/agent/changedFiles.ts';
import { runProcess, type ProcessResult } from '../../../src/runner/processSupervisor.ts';
import { runChanged } from '../../../src/agent/runChanged.ts';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { AgentError, type AgentErrorCode } from '../../../src/agent/types.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from './fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-changed-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const code = (c: AgentErrorCode) => (e: unknown) => e instanceof AgentError && e.code === c;
const TEST_FILES = ['tests/outcomes.e2e.ts', 'tests/structure.e2e.ts', 'tests/duplicate.e2e.ts'];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
}

/** A committed project on branch main, with the test files the fixture listing names. */
function repo() {
  const root = join(base, `r${n++}`);
  mkdirSync(join(root, 'tests'), { recursive: true });
  makeProject(root);
  for (const f of TEST_FILES) writeFileSync(join(root, f), `// ${f}\n`);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '--all');
  git(root, 'commit', '-q', '-m', 'start');
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode, minRunWaitMs: 0 });
  return { root, fake, tools };
}

describe('run_changed', () => {
  test('uncommitted and untracked changes: test files run, other files are reported, not followed', async () => {
    const { root, fake, tools } = repo();
    writeFileSync(join(root, 'tests/outcomes.e2e.ts'), '// changed\n');
    mkdirSync(join(root, 'helpers'));
    writeFileSync(join(root, 'helpers/login.ts'), 'export {}\n');
    const r = await runChanged(tools, {});
    assert.deepEqual([r.base, r.testFiles, r.otherFiles], ['HEAD', ['tests/outcomes.e2e.ts'], ['helpers/login.ts']]);
    assert.equal(r.run!.runs.length, 1);
    assert.equal(fake.runs.length, 1);
  });

  test('a branch base compares base...HEAD; dryRun plans and starts nothing', async () => {
    const { root, fake, tools } = repo();
    git(root, 'checkout', '-q', '-b', 'feature');
    writeFileSync(join(root, 'tests/structure.e2e.ts'), '// feature change\n');
    git(root, 'commit', '-q', '-am', 'feature');
    const r = await runChanged(tools, { base: 'main', includeUncommitted: false, dryRun: true });
    assert.deepEqual(r.testFiles, ['tests/structure.e2e.ts']);
    assert.ok(r.plan!.projects[0]!.selected.length > 0);
    assert.equal(r.run, undefined);
    assert.equal(fake.runs.length, 0);
  });

  test('non-ASCII and spaced names, a project in a subfolder of the repository, deletions left out (review fixes)', async () => {
    const { root } = repo();
    writeFileSync(join(root, 'tests', 'zażółć ä.e2e.ts'), '// new\n');
    rmSync(join(root, 'tests/duplicate.e2e.ts'));
    const r = await changedFiles(root, {});
    assert.deepEqual(r.files, ['tests/zażółć ä.e2e.ts'], 'unquoted, and the deleted file is not a test to run');

    // The project is a subfolder of a bigger checkout: paths stay project-relative, other folders are not ours.
    const outer = join(base, `outer${n++}`);
    const proj = join(outer, 'e2e');
    mkdirSync(join(proj, 'tests'), { recursive: true });
    makeProject(proj);
    writeFileSync(join(proj, 'tests/outcomes.e2e.ts'), '// v1\n');
    writeFileSync(join(outer, 'app.ts'), '// app\n');
    git(outer, 'init', '-q');
    git(outer, 'add', '--all');
    git(outer, 'commit', '-q', '-m', 'start');
    writeFileSync(join(proj, 'tests/outcomes.e2e.ts'), '// v2\n');
    writeFileSync(join(outer, 'app.ts'), '// app v2\n');
    assert.deepEqual((await changedFiles(proj, {})).files, ['tests/outcomes.e2e.ts']);
  });

  test('every git call is read-only: no fsmonitor, no quoting, cleaned env; truncation and timeout are clear errors', async () => {
    const { root } = repo();
    const calls: { args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
    const spy: GitRunner = (cmd, opts) => {
      calls.push({ args: cmd.args, env: cmd.env });
      return runProcess(cmd, opts);
    };
    process.env['GIT_DIR'] = join(base, 'elsewhere');
    try {
      await changedFiles(root, { base: 'HEAD' }, spy);
    } finally {
      delete process.env['GIT_DIR'];
    }
    assert.ok(calls.length >= 3);
    for (const c of calls) {
      assert.ok(c.args.join(' ').startsWith('-c core.quotePath=false -c core.fsmonitor=false'), c.args.join(' '));
      assert.equal(c.env['GIT_DIR'], undefined, 'an inherited GIT_DIR would read another repository');
    }
    const fake = (r: Partial<ProcessResult>): GitRunner => async () => ({ exitCode: 0, signal: null, stdout: 'true\n', stderr: '', timedOut: false, aborted: false, truncated: false, durationMs: 1, ...r });
    await assert.rejects(changedFiles(root, {}, fake({ truncated: true })), (e: unknown) => code('BAD_INPUT')(e) && /more than/.test((e as Error).message));
    await assert.rejects(changedFiles(root, {}, fake({ timedOut: true, exitCode: null })), (e: unknown) => code('BAD_INPUT')(e) && /did not finish/.test((e as Error).message));
  });

  test('nothing changed → NOTHING_TO_RUN; not a repository, unknown base or no git → BAD_INPUT; no run starts', async () => {
    const { root, fake, tools } = repo();
    await assert.rejects(runChanged(tools, {}), code('NOTHING_TO_RUN'));
    await assert.rejects(runChanged(tools, { base: 'no-such-branch' }), (e: unknown) => code('BAD_INPUT')(e) && /unknown base/.test((e as Error).message));
    await assert.rejects(runChanged(tools, { base: '--output=x' }), code('BAD_INPUT'));
    const noGit = async () => {
      throw new Error('spawn git ENOENT');
    };
    await assert.rejects(runChanged(tools, {}, undefined, undefined, noGit), (e: unknown) => code('BAD_INPUT')(e) && /git could not start/.test((e as Error).message));
    rmSync(join(root, '.git'), { recursive: true, force: true });
    // A temp folder may sit inside some other checkout; only assert when git says it is no repository.
    let inRepo = true;
    try {
      git(root, 'rev-parse', '--show-toplevel');
    } catch {
      inRepo = false;
    }
    if (!inRepo) await assert.rejects(changedFiles(root, {}), code('BAD_INPUT'));
    assert.equal(fake.runs.length, 0);
  });
});
