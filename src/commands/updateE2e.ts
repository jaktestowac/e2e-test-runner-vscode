// "Update e2e" (VSF-058): which version to offer and the command line that installs it. No vscode imports.
// `e2e upgrade [version]` (alias `update`, docs: cli.mdx "e2e upgrade") moves e2e and the `@e2e-dev/*`
// packages in the nearest package.json that lists e2e and installs them with the project's package
// manager; `--dry-run` only prints the plan. A named version is saved exactly; a dist-tag keeps the
// old `^`/`~` ("The saved range"), so the newest release is passed as `latest`.
// The command runs from a one-off runner pinned to the target version, so it works even when the
// installed e2e is older than the `upgrade` command (the docs' `e2e@latest upgrade`).
import type { PackageManager } from './initProject.ts';

export const NPM_REGISTRY = 'https://registry.npmjs.org/';

type Triple = [number, number, number];

/** "0.26.1" → [0, 26, 1]; anything else (pre-releases, nightlies, ranges) → undefined. */
export function parseStable(version: string): Triple | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** The release part of any version ("0.26.2-nightly-2026…" → [0, 26, 2]). */
function parseBase(version: string): Triple | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

const compare = (a: Triple, b: Triple): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * True when the installed version is the target or past it: the same release, or a pre-release of a
 * later one (a 0.26.2 nightly is past 0.26.1). Updating would then do nothing or go back.
 */
export function atOrPast(installed: string | undefined, target: string): boolean {
  const i = installed === undefined ? undefined : parseBase(installed);
  const t = parseStable(target);
  if (!i || !t) return false;
  const c = compare(i, t);
  return c > 0 || (c === 0 && parseStable(installed!) !== undefined);
}

export interface UpdateTargets {
  /** Newest stable release in the supported line ("0.26" → 0.26.x). */
  supported?: string;
  /** Newest stable release overall, only when it is newer than `supported`. */
  newer?: string;
}

/** @param line the supported line, e.g. "0.26" (versionLineOf of the latest adapter) */
export function updateTargets(versions: readonly string[], line: string): UpdateTargets {
  const [maj, min] = line.split('.').map(Number);
  let supported: Triple | undefined;
  let newest: Triple | undefined;
  for (const v of versions) {
    const t = parseStable(v);
    if (!t) continue;
    if (!newest || compare(t, newest) > 0) newest = t;
    if (t[0] === maj && t[1] === min && (!supported || compare(t, supported) > 0)) supported = t;
  }
  const str = (t: Triple): string => t.join('.');
  const out: UpdateTargets = {};
  if (supported) out.supported = str(supported);
  if (newest && (!supported || compare(newest, supported) > 0)) out.newer = str(newest);
  return out;
}

export interface RegistryInfo {
  /** Versions that are not deprecated. */
  versions: string[];
  /** The `latest` dist-tag, when the registry sent one. */
  latest?: string;
}

/** From the registry's package document (full or abbreviated form); malformed → empty. */
export function registryInfo(doc: unknown): RegistryInfo {
  if (typeof doc !== 'object' || doc === null) return { versions: [] };
  const { versions, 'dist-tags': tags } = doc as { versions?: unknown; 'dist-tags'?: unknown };
  const list =
    typeof versions === 'object' && versions !== null
      ? Object.entries(versions as Record<string, unknown>)
          .filter(([, meta]) => !(typeof meta === 'object' && meta !== null && typeof (meta as { deprecated?: unknown }).deprecated === 'string'))
          .map(([v]) => v)
      : [];
  const latest = typeof tags === 'object' && tags !== null ? (tags as { latest?: unknown }).latest : undefined;
  return { versions: list, ...(typeof latest === 'string' ? { latest } : {}) };
}

/** The package document URL; `registry` comes from `npm_config_registry` when set. */
export function registryUrl(registry: string | undefined, name = 'e2e'): string {
  const base = registry && /^https?:\/\//.test(registry) ? registry : NPM_REGISTRY;
  return `${base.endsWith('/') ? base : `${base}/`}${name}`;
}

/** A URL with its user and password removed, for messages and logs. */
export function redactUrl(text: string): string {
  return text.replace(/(https?:\/\/)[^/@\s]+@/g, '$1***@');
}

/** True when a package.json text lists e2e in any dependency section (what `e2e upgrade` looks for). */
export function listsE2e(packageJson: string): boolean {
  try {
    const pkg = JSON.parse(packageJson) as Record<string, unknown>;
    return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((k) => {
      const deps = pkg[k];
      return typeof deps === 'object' && deps !== null && Object.hasOwn(deps, 'e2e');
    });
  } catch {
    return false;
  }
}

export interface UpdateCommand {
  executable: string;
  args: string[];
  /** For the terminal; built from fixed strings and versions that passed parseStable. */
  text: string;
}

/**
 * @param version the release to install
 * @param asLatest pass `latest` to e2e upgrade (keeps the saved `^`); only when `version` is the `latest` dist-tag
 */
export function updateCommand(pm: PackageManager, version: string, dryRun: boolean, asLatest = false): UpdateCommand {
  if (!parseStable(version)) throw new Error(`not a release version: ${version}`);
  const pkg = `e2e@${version}`;
  const tail = ['upgrade', asLatest ? 'latest' : version, ...(dryRun ? ['--dry-run'] : [])];
  // Yarn 1 has no `dlx`; npx comes with Node. e2e upgrade still installs with yarn (from the lockfile).
  const byPm: Record<PackageManager, [string, string[]]> = {
    npm: ['npx', ['--yes', pkg, ...tail]],
    yarn: ['npx', ['--yes', pkg, ...tail]],
    pnpm: ['pnpm', ['dlx', pkg, ...tail]],
    bun: ['bunx', [pkg, ...tail]],
  };
  const [executable, args] = byPm[pm];
  return { executable, args, text: [executable, ...args].join(' ') };
}

/** When the version list cannot be read: let e2e pick `latest` itself (the docs' own fallback). */
export function latestFallbackCommand(pm: PackageManager, dryRun: boolean): UpdateCommand {
  const tail = ['upgrade', 'latest', ...(dryRun ? ['--dry-run'] : [])];
  const byPm: Record<PackageManager, [string, string[]]> = {
    npm: ['npx', ['--yes', 'e2e@latest', ...tail]],
    yarn: ['npx', ['--yes', 'e2e@latest', ...tail]],
    pnpm: ['pnpm', ['dlx', 'e2e@latest', ...tail]],
    bun: ['bunx', ['e2e@latest', ...tail]],
  };
  const [executable, args] = byPm[pm];
  return { executable, args, text: [executable, ...args].join(' ') };
}
