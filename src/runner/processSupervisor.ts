// Spawns a child with an argument array (never a shell), bounds its output, and kills the whole
// process tree on abort or timeout. Graceful interrupt for runs (IPC bridge) is added in M2.
import { spawn as nodeSpawn, type ChildProcess, type Serializable, type SpawnOptions } from 'node:child_process';

export interface ProcessCommand {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface InterruptLadder {
  /** Message sent over IPC; the preloaded bridge turns it into the CLI's own SIGINT handling. */
  message: Serializable;
  /** Rungs to send (e2e: interrupt, force, exit). */
  rungs: number;
  /** Wait between rungs, and after the last rung before the tree kill. */
  rungIntervalMs: number;
}

export interface ProcessOptions {
  signal?: AbortSignal;
  /** Open an IPC channel to the child (needed for `ladder`). */
  ipc?: boolean;
  /** On abort: climb this ladder first, then kill the tree. Without it, abort kills the tree at once. */
  ladder?: InterruptLadder;
  timeoutMs?: number;
  /** Per-stream cap in characters (UTF-16 code units); extra output is dropped and `truncated` is set. */
  maxBufferChars?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  durationMs: number;
}

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

const DEFAULT_MAX_BUFFER_CHARS = 32 * 1024 * 1024;

export function killTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (platform === 'win32') {
    // Asynchronous, so the extension host never blocks on taskkill; the child's 'close' still settles the run.
    const killer = nodeSpawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.once('error', () => child.kill());
  } else {
    try {
      // The child leads its own process group (detached), so this reaches its descendants too.
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

export function runProcess(command: ProcessCommand, options: ProcessOptions = {}, spawn: SpawnFn = nodeSpawn): Promise<ProcessResult> {
  const started = Date.now();
  const max = options.maxBufferChars ?? DEFAULT_MAX_BUFFER_CHARS;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: null, signal: null, stdout: '', stderr: '', timedOut: false, aborted: true, truncated: false, durationMs: 0 });
      return;
    }
    const child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      env: command.env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: options.ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    const append = (current: string, chunk: string): string => {
      if (current.length >= max) {
        truncated = true;
        return current;
      }
      const room = max - current.length;
      if (chunk.length > room) truncated = true;
      return current + chunk.slice(0, room);
    };
    child.stdout?.setEncoding('utf8').on('data', (c: string) => {
      stdout = append(stdout, c);
      options.onStdout?.(c);
    });
    child.stderr?.setEncoding('utf8').on('data', (c: string) => {
      stderr = append(stderr, c);
      options.onStderr?.(c);
    });

    const ladderTimers: ReturnType<typeof setTimeout>[] = [];
    const onAbort = (): void => {
      aborted = true;
      const ladder = options.ladder;
      if (!ladder || !child.connected) {
        killTree(child);
        return;
      }
      const climb = (rung: number): void => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        if (rung >= ladder.rungs || !child.connected) {
          killTree(child);
          return;
        }
        try {
          // With a callback, a channel that closed between the check and the write (the child just
          // exited) reports here instead of as an 'error' event that would reject the whole run.
          child.send(ladder.message, (err) => {
            if (err && child.exitCode === null && child.signalCode === null) killTree(child);
          });
        } catch {
          killTree(child);
          return;
        }
        ladderTimers.push(setTimeout(() => climb(rung + 1), ladder.rungIntervalMs));
      };
      climb(0);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            killTree(child);
          }, options.timeoutMs);

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (timer) clearTimeout(timer);
      for (const t of ladderTimers) clearTimeout(t);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode, signal, stdout, stderr, timedOut, aborted, truncated, durationMs: Date.now() - started });
    };
    // Only a failure to start rejects; later errors (e.g. IPC write after exit) end with 'close'.
    let spawned = false;
    child.once('spawn', () => (spawned = true));
    child.on('error', (err) => {
      if (spawned) return;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.once('close', finish);
  });
}
