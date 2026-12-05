// Launches VS Code against the e2e fixture and runs the in-host suites.
// Suites:
//   trusted   — extension from the repo, workspace trusted (--disable-workspace-trust)
//   untrusted — extension from the repo, Restricted Mode (trust prompt off, fresh profile)
//   vsix      — extension installed from e2e-test-runner.vsix; an empty harness hosts the tests
// VS Code: the installed one, or VSCODE_EXECUTABLE, or a downloaded VSCODE_VERSION (cached in the OS
// temp dir and removed afterwards unless E2E_KEEP_VSCODE=1). Profiles live in the OS temp dir and are
// removed after the run.
// Usage: node test/extension-host/run.mjs [trusted|untrusted|vsix ...]   (default: trusted untrusted)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } from '@vscode/test-electron';
import { prepare } from '../../fixture/harness.mjs';

// When launched from a VS Code terminal or extension, this is set and would make Code.exe act as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE;

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const runner = join(repo, 'test', 'extension-host', 'runner.cjs');
const harness = join(repo, 'test', 'extension-host', 'smoke-harness');
const vsixFile = join(repo, 'e2e-test-runner.vsix');
const workspace = process.env.E2E_HOST_WORKSPACE ?? prepare('0.26.1'); // fixture copy with e2e 0.26.1 installed
const PROFILES = join(tmpdir(), 'e2e-runner-vscode-test');
// E2E_VSCODE_CACHE lets the Linux container keep downloaded VS Code builds in its work volume.
const VSCODE_CACHE = process.env.E2E_VSCODE_CACHE ?? join(tmpdir(), 'e2e-runner-vscode-cache');

function findInstalledCode() {
  if (process.env.VSCODE_EXECUTABLE) return process.env.VSCODE_EXECUTABLE;
  const candidates =
    process.platform === 'win32'
      ? [join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe']
      : process.platform === 'darwin'
        ? ['/Applications/Visual Studio Code.app/Contents/MacOS/Electron']
        : ['/usr/share/code/code', '/usr/bin/code'];
  // Also derive it from the `code` CLI on PATH (<install>/bin/code → <install>/Code.exe).
  const located = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['code'], { encoding: 'utf8' });
  for (const cli of (located.stdout ?? '').split(/\r?\n/).filter(Boolean)) {
    const install = dirname(dirname(cli));
    candidates.push(process.platform === 'win32' ? join(install, 'Code.exe') : join(install, 'code'));
  }
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error('VS Code executable not found; set VSCODE_EXECUTABLE or VSCODE_VERSION');
  return found;
}

const code = process.env.VSCODE_VERSION ? await downloadAndUnzipVSCode({ version: process.env.VSCODE_VERSION, cachePath: VSCODE_CACHE }) : findInstalledCode();
console.log(`VS Code: ${code}${process.env.VSCODE_VERSION ? ` (downloaded ${process.env.VSCODE_VERSION})` : ''}`);

function profile(name) {
  const dir = join(PROFILES, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'user-data', 'User'), { recursive: true });
  const settings = { 'security.workspace.trust.startupPrompt': 'never', 'security.workspace.trust.emptyWindow': false, 'telemetry.telemetryLevel': 'off', 'extensions.autoUpdate': false };
  writeFileSync(join(dir, 'user-data', 'User', 'settings.json'), JSON.stringify(settings, null, 2));
  return { userData: join(dir, 'user-data'), extensions: join(dir, name === 'vsix' ? 'vsix-extensions' : 'extensions') };
}

const BASE_FLAGS = ['--new-window', '--no-sandbox', '--disable-gpu-sandbox', '--disable-updates', '--skip-welcome', '--skip-release-notes', '--no-cached-data'];

function launch(suite, args, target = workspace) {
  return new Promise((resolvePromise, reject) => {
    const env = { ...process.env, E2E_RUNNER_SUITE: suite, E2E_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(code, [target, ...BASE_FLAGS, ...args, `--extensionTestsPath=${runner}`], { env, stdio: 'inherit' });
    child.on('exit', (c) => (c === 0 ? resolvePromise() : reject(new Error(`${suite} suite exited with ${c}`))));
  });
}

function installVsix(extensionsDir, userDataDir) {
  if (!existsSync(vsixFile)) throw new Error('e2e-test-runner.vsix not found; run npm run package first');
  // reuseMachineInstall: only the CLI path; otherwise it adds profile dirs under .vscode-test/ in the repo.
  const [cli] = resolveCliArgsFromVSCodeExecutablePath(code, { platform: process.platform, reuseMachineInstall: true });
  const args = ['--extensions-dir', extensionsDir, '--user-data-dir', userDataDir, '--install-extension', vsixFile];
  // The CLI is a .cmd on Windows, which needs a shell; every argument is a fixed path we built, quoted.
  const r = cli.endsWith('.cmd')
    ? spawnSync(`"${cli}" ${args.map((a) => `"${a}"`).join(' ')}`, { shell: true, encoding: 'utf8' })
    : spawnSync(cli, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`VSIX install failed (${r.status}): ${r.stderr || r.stdout}`);
  console.log(`installed ${vsixFile} into ${extensionsDir}`);
}

const suites = {
  trusted: () => {
    const p = profile('trusted');
    return launch('trusted', ['--user-data-dir', p.userData, '--extensions-dir', p.extensions, '--disable-extensions', '--disable-workspace-trust', `--extensionDevelopmentPath=${repo}`]);
  },
  untrusted: () => {
    const p = profile('untrusted');
    return launch('untrusted', ['--user-data-dir', p.userData, '--extensions-dir', p.extensions, '--disable-extensions', `--extensionDevelopmentPath=${repo}`]);
  },
  multiroot: () => {
    const p = profile('multiroot');
    const pnpm = prepare('0.26.1', { pm: 'pnpm' });
    const file = join(dirname(p.userData), 'fixtures.code-workspace');
    writeFileSync(file, JSON.stringify({ folders: [{ path: workspace }, { path: pnpm }] }, null, 2));
    return launch('multiroot', ['--user-data-dir', p.userData, '--extensions-dir', p.extensions, '--disable-extensions', '--disable-workspace-trust', `--extensionDevelopmentPath=${repo}`], file);
  },
  vsix: () => {
    const p = profile('vsix');
    installVsix(p.extensions, p.userData);
    // No --disable-extensions: the installed VSIX must load. The harness only hosts the test runner.
    return launch('vsix', ['--user-data-dir', p.userData, '--extensions-dir', p.extensions, '--disable-workspace-trust', `--extensionDevelopmentPath=${harness}`]);
  },
};

const requested = process.argv.slice(2).length ? process.argv.slice(2) : ['trusted', 'untrusted', 'multiroot'];
try {
  for (const name of requested) {
    if (!suites[name]) throw new Error(`unknown suite ${name}`);
    console.log(`== ${name}`);
    await suites[name]();
  }
} catch (e) {
  console.error(e.message ?? e);
  process.exitCode = 1;
} finally {
  // Only our own throwaway folders under the OS temp dir.
  if (PROFILES.startsWith(tmpdir())) rmSync(PROFILES, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  if (process.env.VSCODE_VERSION && !process.env.E2E_KEEP_VSCODE && VSCODE_CACHE.startsWith(tmpdir())) rmSync(VSCODE_CACHE, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
