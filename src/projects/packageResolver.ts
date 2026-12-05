// Finds the project-local e2e package: walks up from the project root (to the stop directory) looking
// for node_modules/e2e/package.json, so hoisted monorepo installs work. Never downloads anything.
import { dirname, join, resolve } from 'node:path';

export interface FileReader {
  readFile(path: string): Promise<string | undefined>;
}

export interface E2ePackage {
  packageDir: string;
  version: string;
  cliEntry: string;
  enginesNode?: string;
}

export async function findE2ePackage(projectRoot: string, stopAt: string, fs: FileReader): Promise<E2ePackage | undefined> {
  const stop = resolve(stopAt);
  let dir = resolve(projectRoot);
  for (;;) {
    const packageDir = join(dir, 'node_modules', 'e2e');
    const text = await fs.readFile(join(packageDir, 'package.json'));
    if (text !== undefined) {
      const pkg = JSON.parse(text) as { version?: unknown; bin?: unknown; engines?: { node?: unknown } };
      const bin = typeof pkg.bin === 'string' ? pkg.bin : typeof pkg.bin === 'object' && pkg.bin !== null ? (pkg.bin as Record<string, unknown>)['e2e'] : undefined;
      if (typeof pkg.version === 'string' && typeof bin === 'string') {
        const found: E2ePackage = { packageDir, version: pkg.version, cliEntry: join(packageDir, bin) };
        if (typeof pkg.engines?.node === 'string') found.enginesNode = pkg.engines.node;
        return found;
      }
    }
    const parent = dirname(dir);
    if (dir === stop || parent === dir) return undefined;
    dir = parent;
  }
}
