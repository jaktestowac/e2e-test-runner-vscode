// Extension point (PRD §9.6): a chain of Node resolvers — setting, login-shell probe, PATH (D9).
// Each returns a Node executable plus a description of where it came from, or undefined to decline.
import { errorMessage } from '../model/errorMessage.ts';
import { runProcess } from '../runner/processSupervisor.ts';

export interface ResolvedNode {
  executable: string;
  version: string;
  source: string;
}

export interface NodeResolver {
  readonly id: string;
  resolve(): Promise<ResolvedNode | undefined>;
}

export interface ExecResult {
  /** Exit code; null when the program could not start or timed out. */
  status: number | null;
  stdout: string;
}

/** May be synchronous (test fakes) or asynchronous (the real one). */
export type Exec = (file: string, args: readonly string[], timeoutMs: number) => ExecResult | Promise<ExecResult>;

/**
 * Asynchronous, so a slow login shell never blocks the extension host; on timeout the whole process
 * tree is killed. A program that cannot start resolves with status null instead of rejecting.
 */
export const defaultExec: Exec = async (file, args, timeoutMs) => {
  try {
    const r = await runProcess({ executable: file, args, cwd: process.cwd(), env: process.env }, { timeoutMs, maxBufferChars: 1024 * 1024 });
    return { status: r.timedOut ? null : r.exitCode, stdout: r.stdout };
  } catch {
    return { status: null, stdout: '' };
  }
};

const START = '__E2E_RUNNER_NODE_START__';
const END = '__E2E_RUNNER_NODE_END__';

/** Reads `path` then `version` between the markers; banners from shell profiles are ignored. */
export function parseProbeOutput(stdout: string): { path: string; version: string } | undefined {
  const from = stdout.lastIndexOf(START);
  const to = stdout.lastIndexOf(END);
  if (from < 0 || to < from) return undefined;
  const lines = stdout.slice(from + START.length, to).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const version = lines.find((l) => /^v\d+\.\d+\.\d+/.test(l));
  const path = lines.find((l) => l !== version);
  if (!path || !version) return undefined;
  return { path, version };
}

export class SettingNodeResolver implements NodeResolver {
  readonly id = 'setting';
  private readonly path: string;
  private readonly exec: Exec;
  constructor(path: string, exec: Exec = defaultExec) {
    this.path = path;
    this.exec = exec;
  }
  async resolve(): Promise<ResolvedNode | undefined> {
    if (!this.path) return undefined;
    const r = await this.exec(this.path, ['-v'], 5_000);
    const version = r.stdout.trim();
    if (r.status !== 0 || !/^v\d+\./.test(version)) return undefined;
    return { executable: this.path, version, source: 'e2eRunner.nodePath setting' };
  }
}

/** POSIX only: `$SHELL -ilc`, so nvm/fnm/volta shims from shell profiles are visible. Cached by the caller. */
export class LoginShellNodeResolver implements NodeResolver {
  readonly id = 'loginShell';
  private readonly shell: string;
  private readonly platform: NodeJS.Platform;
  private readonly exec: Exec;
  constructor(shell = process.env['SHELL'] ?? '/bin/bash', platform: NodeJS.Platform = process.platform, exec: Exec = defaultExec) {
    this.shell = shell;
    this.platform = platform;
    this.exec = exec;
  }
  async resolve(): Promise<ResolvedNode | undefined> {
    if (this.platform === 'win32') return undefined;
    const script = `printf '%s\\n' '${START}'; command -v node; node -v; printf '%s\\n' '${END}'`;
    const parsed = parseProbeOutput((await this.exec(this.shell, ['-ilc', script], 10_000)).stdout);
    return parsed && { executable: parsed.path, version: parsed.version, source: `login shell (${this.shell})` };
  }
}

/** Inherited PATH: `where node` on Windows, `command -v` via /bin/sh elsewhere. */
export class PathNodeResolver implements NodeResolver {
  readonly id = 'path';
  private readonly platform: NodeJS.Platform;
  private readonly exec: Exec;
  constructor(platform: NodeJS.Platform = process.platform, exec: Exec = defaultExec) {
    this.platform = platform;
    this.exec = exec;
  }
  async resolve(): Promise<ResolvedNode | undefined> {
    const located = await (this.platform === 'win32' ? this.exec('where.exe', ['node'], 5_000) : this.exec('/bin/sh', ['-c', 'command -v node'], 5_000));
    const executable = located.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (located.status !== 0 || !executable) return undefined;
    const v = await this.exec(executable, ['-v'], 5_000);
    const version = v.stdout.trim();
    if (v.status !== 0 || !/^v\d+\./.test(version)) return undefined;
    return { executable, version, source: 'PATH' };
  }
}

/**
 * The Node running this process. Only for the agent server (ADR 0002), which always runs under Node:
 * MCP clients may start it with a reduced environment (the SDK's stdio client drops PATHEXT on
 * Windows, so `where node` finds nothing). Never in the extension, whose process is Electron.
 */
export class CurrentProcessNodeResolver implements NodeResolver {
  readonly id = 'current-process';
  async resolve(): Promise<ResolvedNode | undefined> {
    if (process.versions.electron !== undefined || !/^v\d+\./.test(process.version)) return undefined;
    return { executable: process.execPath, version: process.version, source: 'the agent server' };
  }
}

/** First resolver that answers wins; a throwing resolver counts as declining (PRD §9.6 rule). */
export async function resolveNode(chain: readonly NodeResolver[], log?: (msg: string) => void): Promise<ResolvedNode | undefined> {
  for (const r of chain) {
    try {
      const found = await r.resolve();
      if (found) return found;
      log?.(`node resolver "${r.id}" found nothing`);
    } catch (e) {
      log?.(`node resolver "${r.id}" failed: ${errorMessage(e)}`);
    }
  }
  return undefined;
}
