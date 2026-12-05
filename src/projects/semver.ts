// Minimal semver for the two things the extension needs: comparing e2e versions and checking a
// Node version against a package's `engines.node` range (e.g. "^22.22.3 || >=24.8.0").
// Supports: ||, space-separated AND, ^, ~, >=, >, <=, <, =, exact, x/* wildcards. Prereleases compare lower.

export interface Version {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
}

export function parseVersion(text: string): Version | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(text.trim());
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ?? '' };
}

export function compare(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch || (a.prerelease === b.prerelease ? 0 : a.prerelease === '' ? 1 : b.prerelease === '' ? -1 : a.prerelease < b.prerelease ? -1 : 1);
}

function partial(text: string): { major?: number; minor?: number; patch?: number } {
  const [ma, mi, pa] = text.replace(/^v/, '').split('.');
  const num = (s: string | undefined): number | undefined => (s === undefined || s === 'x' || s === 'X' || s === '*' || s === '' ? undefined : Number(s));
  const out: { major?: number; minor?: number; patch?: number } = {};
  const a = num(ma), b = num(mi), c = num(pa);
  if (a !== undefined) out.major = a;
  if (b !== undefined) out.minor = b;
  if (c !== undefined) out.patch = c;
  return out;
}

const v = (major: number, minor = 0, patch = 0): Version => ({ major, minor, patch, prerelease: '' });

function satisfiesComparator(version: Version, comp: string): boolean {
  const m = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(comp.trim());
  if (!m) return false;
  const op = m[1] ?? '=';
  const p = partial(m[2]!);
  if (p.major === undefined) return true; // "*" or "x"
  const low = v(p.major, p.minor ?? 0, p.patch ?? 0);
  const ge = (x: Version): boolean => compare(version, x) >= 0;
  const lt = (x: Version): boolean => compare(version, x) < 0;
  switch (op) {
    case '>=':
      return ge(low);
    case '>':
      return compare(version, low) > 0;
    case '<':
      return lt(low);
    case '<=':
      return compare(version, low) <= 0;
    case '^': {
      const high = p.major > 0 ? v(p.major + 1) : (p.minor ?? 0) > 0 ? v(0, (p.minor ?? 0) + 1) : v(0, 0, (p.patch ?? 0) + 1);
      return ge(low) && lt(high);
    }
    case '~':
      return ge(low) && lt(p.minor === undefined ? v(p.major + 1) : v(p.major, p.minor + 1));
    default: {
      // "=" or bare: partial versions act as wildcards ("24" = 24.x.x).
      if (p.minor === undefined) return ge(low) && lt(v(p.major + 1));
      if (p.patch === undefined) return ge(low) && lt(v(p.major, p.minor + 1));
      return compare(version, low) === 0;
    }
  }
}

export function satisfies(versionText: string, range: string): boolean {
  const version = parseVersion(versionText);
  if (!version) return false;
  return range.split('||').some((set) =>
    set
      .trim()
      .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
      .split(/\s+/)
      .filter(Boolean)
      .every((comp) => satisfiesComparator(version, comp)),
  );
}
