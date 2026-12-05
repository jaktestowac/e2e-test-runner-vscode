import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { findE2ePackage, type FileReader } from '../../../src/projects/packageResolver.ts';
import { checkVersion } from '../../../src/projects/versionSupport.ts';
import type { E2eAdapter } from '../../../src/runner/e2eAdapter.ts';
import { LoginShellNodeResolver, PathNodeResolver, SettingNodeResolver, parseProbeOutput, resolveNode, type Exec, type NodeResolver } from '../../../src/projects/nodeResolvers.ts';
import { resolveProject, type RuntimeDeps } from '../../../src/projects/runtimeResolver.ts';

const ws = resolve('/ws');
const pkgJson = (version: string): string => JSON.stringify({ name: 'e2e', version, bin: { e2e: './dist/cli/bin.js' }, engines: { node: '^22.22.3 || >=24.8.0' } });
const files = (map: Record<string, string>): FileReader => ({ readFile: async (p) => map[resolve(p)] }) ;
const adapters = [new AdapterV026()];

describe('findE2ePackage', () => {
  test('finds a hoisted install above the project root', async () => {
    const fs = files({ [join(ws, 'node_modules', 'e2e', 'package.json')]: pkgJson('0.26.1') });
    const found = await findE2ePackage(join(ws, 'apps', 'shop'), ws, fs);
    assert.equal(found?.version, '0.26.1');
    assert.equal(found?.cliEntry, join(ws, 'node_modules', 'e2e', 'dist', 'cli', 'bin.js'));
    assert.equal(found?.enginesNode, '^22.22.3 || >=24.8.0');
  });

  test('prefers the nearest install and stops at the workspace root', async () => {
    const fs = files({
      [join(ws, 'apps', 'shop', 'node_modules', 'e2e', 'package.json')]: pkgJson('0.26.0'),
      [join(ws, 'node_modules', 'e2e', 'package.json')]: pkgJson('0.26.1'),
      [join(resolve('/'), 'node_modules', 'e2e', 'package.json')]: pkgJson('9.9.9'),
    });
    assert.equal((await findE2ePackage(join(ws, 'apps', 'shop'), ws, fs))?.version, '0.26.0');
    assert.equal(await findE2ePackage(join(ws, 'apps', 'shop'), join(ws, 'apps', 'shop'), files({ [join(ws, 'node_modules', 'e2e', 'package.json')]: pkgJson('0.26.1') })), undefined);
  });
});

describe('checkVersion (latest minor only)', () => {
  test('0.26.x is supported, 0.27+ warns, older is blocked', () => {
    assert.equal(checkVersion('0.26.1', adapters).kind, 'supported');
    const newer = checkVersion('0.27.0', adapters);
    assert.equal(newer.kind, 'newer');
    assert.equal(newer.kind === 'newer' && newer.diagnostic.code, 'E2E_VERSION_UNTESTED');
    assert.equal(checkVersion('1.0.0', adapters).kind, 'newer');
    const old = checkVersion('0.25.0', adapters);
    assert.equal(old.kind === 'blocked' && old.diagnostic.code, 'E2E_VERSION_UNSUPPORTED');
  });

  test('prereleases: a 0.26 nightly is supported, a 0.27 nightly is newer', () => {
    assert.equal(checkVersion('0.26.2-nightly-20261203030525', adapters).kind, 'supported');
    assert.equal(checkVersion('0.27.0-nightly-20261210030000', adapters).kind, 'newer');
    assert.equal(checkVersion('0.25.9-rc.1', adapters).kind, 'blocked');
  });

  test('a version that cannot be read is blocked, never treated as newer', () => {
    for (const v of ['', 'latest', 'workspace:*', '0.27', 'file:../e2e']) {
      const r = checkVersion(v, adapters);
      assert.equal(r.kind, 'blocked', v);
      assert.match(r.kind === 'blocked' ? r.diagnostic.message : '', /not supported; this extension supports 0\.26\.x/);
    }
  });

  test('no adapters is a programming error', () => {
    assert.throws(() => checkVersion('0.26.1', []), /no adapters/);
  });

  describe('after a bump with two adapters registered (oldest → newest)', () => {
    // Stand-in for a future v0_27 adapter: checkVersion only reads supports and matches().
    const minor = (supports: string, re: RegExp): E2eAdapter => Object.assign(Object.create(AdapterV026.prototype), { supports, matches: (v: string) => re.test(v) });
    const v026 = minor('0.26.x', /^0\.26\.\d+/);
    const v027 = minor('0.27.x', /^0\.27\.\d+/);
    const two = [v026, v027];

    test('each supported minor gets its own adapter', () => {
      const a = checkVersion('0.26.1', two);
      const b = checkVersion('0.27.3', two);
      assert.ok(a.kind === 'supported' && a.adapter === v026);
      assert.ok(b.kind === 'supported' && b.adapter === v027);
    });

    test('newer than the latest runs on the latest with a warning naming it', () => {
      const r = checkVersion('0.28.0', two);
      assert.ok(r.kind === 'newer' && r.adapter === v027);
      assert.match(r.kind === 'newer' ? r.diagnostic.message : '', /newer than the tested 0\.27\.x/);
    });

    test('a minor between registered adapters that none matches is blocked', () => {
      const gap = checkVersion('0.27.0', [v026, minor('0.28.x', /^0\.28\.\d+/)]);
      assert.equal(gap.kind, 'blocked');
    });
  });
});

describe('node resolvers', () => {
  const execMap = (map: Record<string, { status: number; stdout: string }>): Exec => (file, args) => map[[file, ...args].join(' ')] ?? { status: 1, stdout: '' };

  test('parseProbeOutput ignores banners and needs both path and version', () => {
    const wrap = (s: string): string => `hello\n__E2E_RUNNER_NODE_START__\n${s}\n__E2E_RUNNER_NODE_END__\nbye`;
    assert.deepEqual(parseProbeOutput(wrap('/n/node\nv24.1.0')), { path: '/n/node', version: 'v24.1.0' });
    assert.equal(parseProbeOutput(wrap('')), undefined);
    assert.equal(parseProbeOutput('nothing'), undefined);
  });

  test('setting resolver checks the executable', async () => {
    const exec = execMap({ '/opt/node -v': { status: 0, stdout: 'v24.18.0\n' } });
    assert.deepEqual(await new SettingNodeResolver('/opt/node', exec).resolve(), { executable: '/opt/node', version: 'v24.18.0', source: 'e2eRunner.nodePath setting' });
    assert.equal(await new SettingNodeResolver('', exec).resolve(), undefined);
    assert.equal(await new SettingNodeResolver('/missing', exec).resolve(), undefined);
  });

  test('login shell is skipped on Windows and parses on POSIX', async () => {
    const exec: Exec = () => ({ status: 0, stdout: 'banner\n__E2E_RUNNER_NODE_START__\n/home/u/.nvm/node\nv24.1.0\n__E2E_RUNNER_NODE_END__\n' });
    assert.equal(await new LoginShellNodeResolver('/bin/zsh', 'win32', exec).resolve(), undefined);
    assert.equal((await new LoginShellNodeResolver('/bin/zsh', 'darwin', exec).resolve())?.executable, '/home/u/.nvm/node');
  });

  test('PATH resolver uses where.exe on Windows and keeps the first hit', async () => {
    const exec = execMap({ 'where.exe node': { status: 0, stdout: 'C:\\a\\node.exe\r\nC:\\b\\node.exe\r\n' }, 'C:\\a\\node.exe -v': { status: 0, stdout: 'v24.18.0' } });
    assert.equal((await new PathNodeResolver('win32', exec).resolve())?.executable, 'C:\\a\\node.exe');
  });

  test('chain: first answer wins, throwing resolvers decline', async () => {
    const throws: NodeResolver = { id: 'boom', resolve: async () => { throw new Error('x'); } };
    const none: NodeResolver = { id: 'none', resolve: async () => undefined };
    const yes: NodeResolver = { id: 'yes', resolve: async () => ({ executable: 'n', version: 'v24.0.0', source: 's' }) };
    const logs: string[] = [];
    assert.equal((await resolveNode([throws, none, yes], (m) => logs.push(m)))?.source, 's');
    assert.equal(logs.length, 2);
    assert.equal(await resolveNode([none]), undefined);
  });
});

describe('resolveProject', () => {
  const config = join(ws, 'apps', 'shop', 'e2e.config.ts');
  const deps = (over: Partial<RuntimeDeps> = {}): RuntimeDeps => ({
    fs: files({ [join(ws, 'node_modules', 'e2e', 'package.json')]: pkgJson('0.26.1') }),
    node: async () => ({ executable: '/n', version: 'v24.18.0', source: 'PATH' }),
    adapters,
    ...over,
  });

  test('builds a context with the project root, CLI entry and node', async () => {
    const r = await resolveProject(config, ws, deps());
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.project.context.rootPath, join(ws, 'apps', 'shop'));
    assert.equal(r.project.context.nodeExecutable, '/n');
    assert.equal(r.project.context.e2eVersion, '0.26.1');
    assert.deepEqual(r.project.diagnostics, []);
  });

  const failing: [string, Partial<RuntimeDeps>, string][] = [
    ['not installed', { fs: files({}) }, 'E2E_NOT_INSTALLED'],
    ['old version', { fs: files({ [join(ws, 'node_modules', 'e2e', 'package.json')]: pkgJson('0.25.0') }) }, 'E2E_VERSION_UNSUPPORTED'],
    ['no node', { node: async () => undefined }, 'NODE_NOT_FOUND'],
    ['node too old', { node: async () => ({ executable: '/n', version: 'v20.0.0', source: 'PATH' }) }, 'NODE_VERSION_UNSUPPORTED'],
  ];
  for (const [name, over, code] of failing) {
    test(name, async () => {
      const r = await resolveProject(config, ws, deps(over));
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.diagnostics[0]?.code, code);
    });
  }

  test('uses the caller-provided project id, so tree and results agree', async () => {
    const r = await resolveProject(config, ws, deps(), 'registry-id');
    assert.ok(r.ok && r.project.context.id === 'registry-id');
  });

  test('newer e2e resolves with a warning', async () => {
    const r = await resolveProject(config, ws, deps({ fs: files({ [join(ws, 'node_modules', 'e2e', 'package.json')]: pkgJson('0.27.0') }) }));
    assert.ok(r.ok && r.project.diagnostics[0]?.code === 'E2E_VERSION_UNTESTED');
  });
});
