// Command lines for "Initialize e2e Project" (M5). No vscode imports.
// e2e init scaffolds a project (docs: cli.mdx "e2e init"); without a terminal it requires --yes.
// The CLI is fetched by the package manager's one-off runner, pinned to the e2e line this
// extension supports, so the new project works with it.

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** From the folder's file names and package.json `packageManager` field (lockfiles win). */
export function detectPackageManager(fileNames: readonly string[], packageManagerField?: string): PackageManager {
  const has = (n: string): boolean => fileNames.includes(n);
  if (has('pnpm-lock.yaml') || has('pnpm-workspace.yaml')) return 'pnpm';
  if (has('yarn.lock')) return 'yarn';
  if (has('bun.lockb') || has('bun.lock')) return 'bun';
  if (has('package-lock.json')) return 'npm';
  const declared = packageManagerField?.split('@')[0];
  if (declared === 'pnpm' || declared === 'yarn' || declared === 'bun') return declared;
  return 'npm';
}

export interface InitCommand {
  executable: string;
  args: string[];
  /** For display and terminals; built from fixed strings only. */
  text: string;
}

/**
 * @param versionLine e.g. "0.26" (from the latest adapter's "0.26.x")
 * @param quick true → `--yes` (no prompts) and the runner's own confirmation skipped (the user confirmed in VS Code)
 */
export function initCommand(pm: PackageManager, versionLine: string, quick: boolean): InitCommand {
  const pkg = `e2e@${versionLine}`;
  const tail = ['init', ...(quick ? ['--yes'] : [])];
  const byPm: Record<PackageManager, [string, string[]]> = {
    npm: ['npx', [...(quick ? ['--yes'] : []), pkg, ...tail]],
    pnpm: ['pnpm', ['dlx', pkg, ...tail]],
    yarn: ['yarn', ['dlx', pkg, ...tail]],
    bun: ['bunx', [pkg, ...tail]],
  };
  const [executable, args] = byPm[pm];
  return { executable, args, text: [executable, ...args].join(' ') };
}

export function installCommand(pm: PackageManager): string {
  return pm === 'npm' ? 'npm install' : `${pm} install`;
}

/** "0.26.x" → "0.26" */
export const versionLineOf = (supports: string): string => supports.replace(/\.x$/, '');

/** What `e2e init --yes` writes (e2e 0.26 docs), shown before a quick init runs. */
export const QUICK_INIT_EFFECTS = [
  'e2e.config.ts with a Web (Playwright) target and tests/example.e2e.ts (existing config and tests are kept)',
  'package.json: dev dependencies e2e, @e2e-dev/web, @e2e-dev/core, ai and zod, and a test:e2e script (seen with e2e 0.26.1)',
  '.gitignore: e2e output folders',
  'Model gateway: Vercel AI Gateway (no API key is asked for)',
  'Agent skill in .agents/skills and .claude/skills, plus a line in AGENTS.md and CLAUDE.md',
  'MCP server registered in .mcp.json, .cursor/mcp.json and .codex/config.toml',
  'No CI pipeline and no dependency install (you are offered the install afterwards)',
];
