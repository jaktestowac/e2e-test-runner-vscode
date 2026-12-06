// Agent MCP server registration (ADR 0002 step 5), without vscode: the stable copy of the server and the
// config text for agents. The extension never edits .mcp.json; it copies text the user pastes or runs.
import { copyFileSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { commandLine } from '../runner/cliText.ts';

export const MCP_SERVER_KEY = 'e2e-runner';
export const SERVER_FILES = ['mcp.mjs', 'interrupt-bridge.mjs'] as const;

/**
 * Copies the server from the extension's dist folder to `targetDir` (global storage), so configs that
 * point at it survive extension updates. Each file is replaced via rename, never half-written.
 * @returns true when something changed
 */
export function installServer(distDir: string, targetDir: string): boolean {
  mkdirSync(targetDir, { recursive: true });
  let changed = false;
  for (const name of SERVER_FILES) {
    const from = join(distDir, name);
    const to = join(targetDir, name);
    let same = false;
    try {
      same = readFileSync(from).equals(readFileSync(to));
    } catch {}
    if (same) continue;
    const tmp = `${to}.${process.pid}.tmp`;
    copyFileSync(from, tmp);
    renameSync(tmp, to);
    changed = true;
  }
  return changed;
}

export interface McpLaunch {
  /** Node executable (the one the extension resolved, D9). */
  node: string;
  /** Absolute path of the installed mcp.mjs. */
  server: string;
  /** Folder the server serves. */
  root: string;
}

export const launchArgs = (l: McpLaunch): string[] => [l.server, '--root', l.root];

/** `claude mcp add` line, local scope: the paths are machine-specific, so they stay out of a committed .mcp.json. */
export function claudeAddCommand(l: McpLaunch, platform: NodeJS.Platform): string {
  return commandLine(['claude', 'mcp', 'add', '--scope', 'local', MCP_SERVER_KEY, '--', l.node, ...launchArgs(l)], platform);
}

/** The same server as an `mcpServers` entry (Claude Code, Cursor and others read this shape). */
export function mcpJson(l: McpLaunch): string {
  return JSON.stringify({ mcpServers: { [MCP_SERVER_KEY]: { command: l.node, args: launchArgs(l) } } }, null, 2);
}
