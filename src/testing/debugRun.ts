// Debug profile: runs one e2e invocation under the VS Code Node debugger and waits for it to end.
// The run command is the adapter's own (`--import <bridge> <cli> run …`), split into debug fields.
import * as vscode from 'vscode';
import type { ProcessCommand } from '../runner/processSupervisor.ts';

/** Debug configuration key that ties a debug session to its invocation. */
export const DEBUG_MARKER = '__e2eRunnerInvocation';
/** How long to wait for the started debug session's start event before giving up on tracking it. */
const DEBUG_SESSION_GRACE_MS = 10_000;

export interface DebugInvocation {
  folder: vscode.WorkspaceFolder;
  /** Shown as the debug session name. */
  name: string;
  command: ProcessCommand;
  /** Unique per invocation (the run's output dir); names can repeat across runs of the same project. */
  marker: string;
  testRun: vscode.TestRun;
  signal: AbortSignal;
}

export type DebugOutcome = { ok: true } | { ok: false; reason: string };


export function debugConfiguration(inv: Pick<DebugInvocation, 'name' | 'command' | 'marker'>): vscode.DebugConfiguration {
  const [importFlag, bridgeUrl, program, ...args] = inv.command.args;
  return {
    type: 'node',
    request: 'launch',
    name: inv.name,
    runtimeExecutable: inv.command.executable,
    runtimeArgs: [importFlag!, bridgeUrl!],
    program: program!,
    args,
    cwd: inv.command.cwd,
    env: { E2E_RUNNER_DEBUG: '1' },
    autoAttachChildProcesses: true,
    console: 'internalConsole',
    outputCapture: 'std',
    skipFiles: ['<node_internals>/**', '**/node_modules/**'],
    [DEBUG_MARKER]: inv.marker,
  };
}

/** Starts the session and resolves when it ends or is stopped through `signal`; never waits on a session it cannot track. */
export async function runUnderDebugger(inv: DebugInvocation): Promise<DebugOutcome> {
  const config = debugConfiguration(inv);
  let session: vscode.DebugSession | undefined;
  let sessionStarted!: () => void;
  let sessionEnded!: () => void;
  const startedP = new Promise<void>((r) => (sessionStarted = r));
  const ended = new Promise<void>((r) => (sessionEnded = r));
  const subs = [
    vscode.debug.onDidStartDebugSession((s) => {
      if (session || s.configuration[DEBUG_MARKER] !== inv.marker) return;
      session = s;
      sessionStarted();
    }),
    vscode.debug.onDidTerminateDebugSession((s) => {
      if (s === session) sessionEnded();
    }),
  ];
  const onAbort = (): void => {
    if (session) void vscode.debug.stopDebugging(session);
    sessionEnded();
  };
  inv.signal.addEventListener('abort', onAbort, { once: true });
  let grace: ReturnType<typeof setTimeout> | undefined;
  try {
    const started = await vscode.debug.startDebugging(inv.folder, config, { testRun: inv.testRun, suppressDebugToolbar: false });
    if (!started) return { ok: false, reason: 'the debugger could not start' };
    // startDebugging resolved, so the session exists; if its start event never arrives, do not wait forever.
    const timedOut = new Promise<false>((r) => (grace = setTimeout(() => r(false), DEBUG_SESSION_GRACE_MS)));
    const found = await Promise.race([startedP.then(() => true as const), ended.then(() => true as const), timedOut]);
    if (!found && !inv.signal.aborted) return { ok: false, reason: 'the debug session started but could not be tracked' };
    await ended;
    return { ok: true };
  } finally {
    clearTimeout(grace);
    for (const s of subs) s.dispose();
    inv.signal.removeEventListener('abort', onAbort);
  }
}
