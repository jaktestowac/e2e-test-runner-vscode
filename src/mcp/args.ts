// Command-line arguments of dist/mcp.mjs. Separate from main.ts so it is testable without starting a server.
import { resolve } from 'node:path';
import type { SettingOverrides } from '../agent/settingsFile.ts';

export const USAGE = 'usage: mcp.mjs [--root <dir>] [--budget <usd>] [--live-threshold <n>] [--node <path>]';

export interface CliOptions {
  root: string;
  overrides: SettingOverrides;
}

/** Parses the arguments; throws with a usage message on anything unknown or malformed. */
export function parseArgs(argv: readonly string[], cwd: string): CliOptions {
  const out: CliOptions = { root: cwd, overrides: {} };
  const num = (flag: string, v: string | undefined): number => {
    const n = Number(v);
    if (v === undefined || v.trim() === '' || !Number.isFinite(n) || n < 0) throw new Error(`${flag} needs a number >= 0; ${USAGE}`);
    return n;
  };
  const text = (flag: string, v: string | undefined): string => {
    if (!v || v.startsWith('--')) throw new Error(`${flag} needs a value; ${USAGE}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    switch (flag) {
      case '--root':
        out.root = resolve(cwd, text(flag, value));
        break;
      case '--budget':
        out.overrides.costBudgetPerRun = num(flag, value);
        break;
      case '--live-threshold':
        out.overrides.liveConfirmThreshold = num(flag, value);
        break;
      case '--node':
        out.overrides.nodePath = text(flag, value);
        break;
      default:
        throw new Error(`unknown argument ${flag}; ${USAGE}`);
    }
    i++;
  }
  return out;
}
