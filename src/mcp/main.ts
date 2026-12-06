// Entry of dist/mcp.mjs (ADR 0002 step 5): `node mcp.mjs [--root <dir>] [--budget <usd>] [--live-threshold <n>] [--node <path>]`.
// stdout carries the MCP protocol only; logs go to stderr. When the client goes away, every run this
// server started is stopped before the process exits.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentTools } from '../agent/runTools.ts';
import { readAgentSettings } from '../agent/settingsFile.ts';
import { AdapterV026 } from '../runner/adapters/v0_26/adapter.ts';
import { parseArgs, type CliOptions } from './args.ts';
import { serveStdio, type McpCore } from './protocol.ts';
import { createMcpCore } from './server.ts';

/** Set by the build (package.json version). */
declare const MCP_VERSION: string | undefined;

function main(): void {
  // stderr always; also to the client as notifications/message once it sets a log level (VSF-026).
  let core: McpCore | undefined;
  const log = (msg: string): void => {
    process.stderr.write(`e2e-runner-mcp: ${msg}\n`);
    core?.log('info', msg);
  };
  let opts: CliOptions;
  try {
    opts = parseArgs(process.argv.slice(2), process.cwd());
  } catch (e) {
    log(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const tools = new AgentTools({
    root: opts.root,
    adapters: [new AdapterV026()],
    settings: readAgentSettings(opts.root, opts.overrides),
    overrides: opts.overrides,
    bridgePath: join(here, 'interrupt-bridge.mjs'),
    log,
  });
  const version = typeof MCP_VERSION === 'string' ? MCP_VERSION : '0.0.0-dev';
  let closing = false;
  const shutdown = async (why: string): Promise<void> => {
    if (closing) return;
    closing = true;
    log(`${why}; stopping runs`);
    await tools.cancelAll();
    process.exit(0);
  };
  core = serveStdio((send) => createMcpCore(tools, version, send), process.stdin, process.stdout, () => void shutdown('client disconnected'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  log(`${version} serving ${opts.root}`);
}

main();
