// Files changed in a project's git checkout (VSF-032, ADR 0002: the server may run read-only `git`).
// `git` runs as a child process with argument arrays (no shell), in the project folder, with a short
// timeout, NUL-separated output (no path quoting) and paths relative to the project folder (`--relative`,
// `-- .`), so junctions, symlinked or subst'ed folders and non-ASCII names work. Repository config that
// can run commands (core.fsmonitor) is switched off, and inherited GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE
// are dropped, so the call reads exactly this checkout and runs nothing else. No vscode imports.
import { isAbsolute } from 'node:path';
import { errorMessage } from '../model/errorMessage.ts';
import { runProcess, type ProcessCommand, type ProcessOptions, type ProcessResult } from '../runner/processSupervisor.ts';
import { AgentError } from './types.ts';

export type GitRunner = (command: ProcessCommand, options: ProcessOptions) => Promise<ProcessResult>;

const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_CHARS = 4 * 1024 * 1024;
/** Settings that keep git read-only and its output unquoted, whatever the repository config says. */
const SAFE = ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false'];

export interface ChangedFilesInput {
  /** Compare with this commit or branch (`<base>...HEAD`); default HEAD (only uncommitted changes count). */
  base?: string | undefined;
  /** Also staged, unstaged and untracked files (default true). */
  includeUncommitted?: boolean | undefined;
}

export interface ChangedFiles {
  /** Project-relative POSIX paths of added or modified files, sorted (deletions are left out). */
  files: string[];
  base: string;
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  // Set when the server was started from a git hook: they would point git at another repository.
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
  return env;
}

/** Changed files under `projectRoot`. Not a repository, no git, an unknown base, too many changes → BAD_INPUT. */
export async function changedFiles(projectRoot: string, input: ChangedFilesInput, run: GitRunner = runProcess, signal?: AbortSignal): Promise<ChangedFiles> {
  const env = gitEnv();
  const git = async (args: string[]): Promise<string> => {
    let r: ProcessResult;
    try {
      r = await run({ executable: 'git', args: [...SAFE, ...args], cwd: projectRoot, env }, { timeoutMs: GIT_TIMEOUT_MS, maxBufferChars: GIT_MAX_CHARS, ...(signal ? { signal } : {}) });
    } catch (e) {
      throw new AgentError('BAD_INPUT', `git could not start (is it installed and on PATH?): ${errorMessage(e)}`);
    }
    if (r.aborted) throw new AgentError('BAD_INPUT', 'cancelled');
    if (r.timedOut) throw new AgentError('BAD_INPUT', `git ${args[0]} did not finish within ${GIT_TIMEOUT_MS / 1000} s`);
    if (r.truncated) throw new AgentError('BAD_INPUT', `git ${args[0]} printed more than ${GIT_MAX_CHARS} characters (too many changed or untracked files; add them to .gitignore or give a closer base)`);
    if (r.exitCode !== 0) throw new AgentError('BAD_INPUT', `git ${args[0]} failed: ${(r.stderr || r.stdout).trim().split(/\r?\n/)[0] || `exit ${r.exitCode}`}`);
    return r.stdout;
  };
  const inside = (await git(['rev-parse', '--is-inside-work-tree'])).trim();
  if (inside !== 'true') throw new AgentError('BAD_INPUT', `${projectRoot} is not inside a git work tree`);
  const base = input.base?.trim() || 'HEAD';
  // Options cannot be smuggled in as a base ("--output=…"): refs never start with "-".
  if (base.startsWith('-')) throw new AgentError('BAD_INPUT', `invalid base: ${base}`);
  await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`]).catch(() => {
    throw new AgentError('BAD_INPUT', `unknown base "${base}" (not a commit or branch in this repository)`);
  });
  const names = new Set<string>();
  const add = (out: string): void => {
    for (const name of out.split('\0')) if (name) names.add(name);
  };
  // Added, copied, modified, renamed, type-changed; deletions are not tests to run.
  const diff = ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', '--relative'];
  if (base !== 'HEAD') add(await git([...diff, `${base}...HEAD`, '--', '.']));
  if (input.includeUncommitted !== false) {
    add(await git([...diff, 'HEAD', '--', '.']));
    add(await git(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']));
  }
  // Paths are relative to the project folder already; anything else is not ours.
  const files = [...names].map((n) => n.replaceAll('\\', '/')).filter((n) => !n.startsWith('../') && !isAbsolute(n));
  return { files: files.sort(), base };
}
