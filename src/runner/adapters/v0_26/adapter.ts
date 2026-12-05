// Adapter for e2e 0.26.x.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DiscoveryResult, E2eAdapter, RunHooks, RunOutcome, RunRequest, StepSupport } from '../../e2eAdapter.ts';
import { E2eCliError, parseCliError } from '../../errors.ts';
import { runProcess, type ProcessCommand, type ProcessResult } from '../../processSupervisor.ts';
import type { DoctorReport } from '../../../model/doctor.ts';
import { errorMessage } from '../../../model/errorMessage.ts';
import { selectionArgs, type Selection } from '../../../model/selection.ts';
import type { StepCommand } from '../../../model/step.ts';
import type { ProjectContext, TestVariant } from '../../../model/types.ts';
import { parseListOutput } from './listContract.ts';
import { parseReport } from './reportContract.ts';
import { parseDoctor } from './doctorContract.ts';
import { parseStepOutput } from './stepContract.ts';

export type RunProcess = (command: ProcessCommand, options: Parameters<typeof runProcess>[1]) => Promise<ProcessResult>;
export type ReadText = (path: string) => Promise<string | undefined>;

export const INTERRUPT_MESSAGE = { type: 'e2e-runner:interrupt' } as const;

/** Environment for every e2e invocation: the user's env with CI forced off for interactive use. */
export function e2eEnvironment(base: NodeJS.ProcessEnv, extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env = { ...base, ...extra };
  delete env['CI'];
  return env;
}

export function listCommand(project: ProjectContext, base: NodeJS.ProcessEnv, selection?: Selection): ProcessCommand {
  return {
    executable: project.nodeExecutable,
    args: [project.cliEntry, 'list', ...(selection ? selectionArgs(selection) : []), '--config', project.configPath, '--reporter', 'json'],
    cwd: project.rootPath,
    env: e2eEnvironment(base),
  };
}

export function runCommand(project: ProjectContext, request: RunRequest, base: NodeJS.ProcessEnv): ProcessCommand {
  return {
    executable: project.nodeExecutable,
    args: [
      '--import',
      // A file URL works for --import on every OS, including Windows drive paths.
      pathToFileURL(resolve(request.bridgePath)).href,
      project.cliEntry,
      'run',
      ...selectionArgs(request.selection),
      '--config',
      project.configPath,
      '--reporter',
      'list,json',
      '--output',
      request.outputDir,
      ...request.flags,
    ],
    cwd: project.rootPath,
    env: e2eEnvironment(base, request.env),
  };
}

const defaultRead: ReadText = (path) => readFile(path, 'utf8').catch(() => undefined);

export class AdapterV026 implements E2eAdapter {
  readonly supports = '0.26.x';
  // SPIKE-09: 0.26.1 has --update-snapshots; no global-setup, cache-update or setup-only flags.
  readonly capabilities = { updateSnapshots: true } as const;
  private readonly exec: RunProcess;
  private readonly env: NodeJS.ProcessEnv;
  private readonly read: ReadText;
  /** Interrupt ladder timing (M0: one rung usually suffices; 5 s between rungs). */
  rungIntervalMs = 5_000;

  constructor(exec: RunProcess = runProcess, env: NodeJS.ProcessEnv = process.env, read: ReadText = defaultRead) {
    this.exec = exec;
    this.env = env;
    this.read = read;
  }

  matches(version: string): boolean {
    return /^0\.26\.\d+(?:[-+].*)?$/.test(version);
  }

  private async list(project: ProjectContext, selection: Selection | undefined, signal: AbortSignal, timeoutMs: number): Promise<{ variants: TestVariant[]; durationMs: number }> {
    const result = await this.exec(listCommand(project, this.env, selection), { signal, timeoutMs });
    if (result.aborted) throw new E2eCliError('ABORTED', 'test listing was cancelled', result.exitCode, result.stderr);
    if (result.timedOut) throw new E2eCliError('TIMEOUT', `test listing took longer than ${timeoutMs} ms`, result.exitCode, result.stderr);
    if (result.truncated) throw new E2eCliError('OUTPUT_TOO_LARGE', 'test listing output exceeded the buffer limit', result.exitCode, result.stderr);
    if (result.exitCode !== 0) throw parseCliError(result.stderr, result.exitCode);
    return { variants: parseListOutput(result.stdout, project.id), durationMs: result.durationMs };
  }

  discover(project: ProjectContext, signal: AbortSignal, timeoutMs: number): Promise<DiscoveryResult> {
    return this.list(project, undefined, signal, timeoutMs);
  }

  async preflight(project: ProjectContext, selection: Selection, signal: AbortSignal, timeoutMs: number): Promise<TestVariant[]> {
    return (await this.list(project, selection, signal, timeoutMs)).variants;
  }

  runCommand(project: ProjectContext, request: RunRequest): ProcessCommand {
    return runCommand(project, request, this.env);
  }

  async doctor(project: ProjectContext, signal: AbortSignal, timeoutMs: number): Promise<DoctorReport> {
    const cmd: ProcessCommand = {
      executable: project.nodeExecutable,
      args: [project.cliEntry, 'doctor', '--config', project.configPath, '--json'],
      cwd: project.rootPath,
      env: e2eEnvironment(this.env),
    };
    const result = await this.exec(cmd, { signal, timeoutMs });
    if (result.aborted) throw new E2eCliError('ABORTED', 'doctor was cancelled', result.exitCode, result.stderr);
    if (result.timedOut) throw new E2eCliError('TIMEOUT', `doctor took longer than ${timeoutMs} ms`, result.exitCode, result.stderr);
    // doctor prints a doctor-1 report even when a check fails; only fall back to the error text without one.
    if (result.stdout.trim().startsWith('{')) return parseDoctor(result.stdout);
    throw parseCliError(result.stderr, result.exitCode);
  }

  stepStartCommand(project: ProjectContext, selection: Selection, outputDir: string, flags: readonly string[]): ProcessCommand {
    return {
      executable: project.nodeExecutable,
      args: [project.cliEntry, 'run', ...selectionArgs(selection), '--config', project.configPath, '--output', outputDir, ...flags, '--step'],
      cwd: project.rootPath,
      env: e2eEnvironment(this.env),
    };
  }

  stepControlCommand(project: ProjectContext, command: StepCommand): ProcessCommand {
    // "Run each command from the directory the run started in" (e2e docs): same cwd, no other flags.
    return { executable: project.nodeExecutable, args: [project.cliEntry, 'run', '--step', command], cwd: project.rootPath, env: e2eEnvironment(this.env) };
  }

  readonly step: StepSupport = {
    start: async (project, selection, outputDir, flags, signal) => {
      // stdin is ignored (not a terminal), so e2e uses command mode and returns at the first held step.
      const r = await this.exec(this.stepStartCommand(project, selection, outputDir, flags), { signal, timeoutMs: 10 * 60_000 });
      return parseStepOutput(r.stdout, r.stderr, r.exitCode);
    },
    control: async (project, command, signal) => {
      const r = await this.exec(this.stepControlCommand(project, command), { signal, timeoutMs: 30 * 60_000 });
      return parseStepOutput(r.stdout, r.stderr, r.exitCode);
    },
  };

  async readReport(project: ProjectContext, outputDir: string, aborted: boolean, exitCode: number | null): Promise<Pick<RunOutcome, 'report' | 'reportError'>> {
    const text = await this.read(join(project.rootPath, outputDir, 'report.json'));
    if (text === undefined) return { reportError: aborted ? 'cancelled before a report was written' : `no report was written (exit code ${exitCode})` };
    try {
      return { report: parseReport(text, join(project.rootPath, outputDir)) };
    } catch (e) {
      return { reportError: errorMessage(e) };
    }
  }

  async run(project: ProjectContext, request: RunRequest, hooks: RunHooks): Promise<RunOutcome> {
    const opts: Parameters<RunProcess>[1] = {
      signal: hooks.signal,
      ipc: true,
      ladder: { message: INTERRUPT_MESSAGE, rungs: 3, rungIntervalMs: this.rungIntervalMs },
      // Console output is for people; the report is read from disk, so keep the buffer modest.
      maxBufferChars: 4 * 1024 * 1024,
    };
    if (hooks.onStdout) opts.onStdout = hooks.onStdout;
    if (hooks.onStderr) opts.onStderr = hooks.onStderr;
    const result = await this.exec(this.runCommand(project, request), opts);
    const outcome: RunOutcome = { exitCode: result.exitCode, aborted: result.aborted, durationMs: result.durationMs, stderrTail: result.stderr.slice(-4000) };
    return { ...outcome, ...(await this.readReport(project, request.outputDir, result.aborted, result.exitCode)) };
  }
}
