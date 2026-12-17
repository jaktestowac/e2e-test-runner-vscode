// e2e: Update e2e / e2e: Update e2e (Dry Run) — VSF-058. vscode glue over updateE2e.ts.
// Runs `e2e upgrade` in a terminal in the chosen project folder. The package manager detected here
// only picks the one-off runner (npx, pnpm dlx, bunx); e2e upgrade itself installs with the project's
// package manager. While an update runs it holds the project's run lock, so the agent server and
// other windows do not start a run while node_modules changes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { RunLocks } from '../artifacts/runLock.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { findE2ePackage } from '../projects/packageResolver.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import { pickProjectRoot, registryRoots } from './pickProjectRoot.ts';
import { packageManagerOf } from './projectSetup.ts';
import { atOrPast, latestFallbackCommand, listsE2e, redactUrl, registryInfo, registryUrl, updateCommand, updateTargets, type RegistryInfo, type UpdateCommand } from './updateE2e.ts';

export interface UpdateCommandDeps {
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
  locks: RunLocks;
  /** e.g. "0.26" — the e2e line this extension supports. */
  versionLine: string;
  /** Re-lists projects after an update (re-reads the installed e2e version). */
  refresh(): Promise<void>;
}

/** How long to wait for the terminal's shell integration before typing the command without it. */
const SHELL_INTEGRATION_WAIT_MS = 3_000;
const REGISTRY_TIMEOUT_MS = 15_000;

export function createUpdateCommands(deps: UpdateCommandDeps) {
  /** Listeners and locks of updates still running; disposed with the extension. */
  const live = new Set<vscode.Disposable>();

  async function installedVersion(root: string): Promise<string | undefined> {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root))?.uri.fsPath ?? root;
    const pkg = await findE2ePackage(root, folder, { readFile: async (p) => (existsSync(p) ? readFileSync(p, 'utf8') : undefined) }).catch(() => undefined);
    return pkg?.version;
  }

  async function fetchRegistry(): Promise<RegistryInfo> {
    const url = registryUrl(process.env['npm_config_registry']);
    const res = await fetch(url, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${redactUrl(url)} answered HTTP ${res.status}`);
    return registryInfo(await res.json());
  }

  async function updateE2e(dryRun: boolean): Promise<void> {
    const name = dryRun ? 'e2e: Update e2e (Dry Run)' : 'e2e: Update e2e';
    // e2e upgrade installs packages, which runs their install scripts.
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Updating e2e needs a trusted workspace.');
      return;
    }
    const roots = registryRoots(deps.registry);
    if (roots.length === 0) {
      void vscode.window.showInformationMessage('No e2e project found in this workspace.');
      return;
    }
    const versions = new Map(await Promise.all(roots.map(async (r) => [r.rootPath, await installedVersion(r.rootPath)] as const)));
    const root = await pickProjectRoot(roots, `${name} — project`, (r) => {
      const v = versions.get(r.rootPath);
      return v ? `e2e ${v} installed` : 'e2e not installed';
    });
    if (!root) return;
    const installed = versions.get(root.rootPath);

    const manifest = join(root.rootPath, 'package.json');
    if (!existsSync(manifest) || !listsE2e(readFileSync(manifest, 'utf8'))) {
      void vscode.window.showWarningMessage(`${root.label}: its package.json does not list e2e, so e2e upgrade would not update this project.`);
      return;
    }
    if (busy(root.rootPath, root.label)) return;

    const pm = packageManagerOf(root.rootPath);
    let cmd: UpdateCommand | undefined;
    try {
      const info = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Looking up e2e versions…' }, fetchRegistry);
      cmd = await chooseCommand(info, installed, pm, dryRun);
    } catch (err) {
      const reason = redactUrl(errorMessage(err));
      deps.output.warn(`e2e version lookup failed: ${reason}`);
      const go = 'Update to latest';
      const answer = await vscode.window.showWarningMessage(
        `Could not look up e2e versions (${reason}). Let e2e update to its latest release? It may be a version this extension does not support yet (supported: ${deps.versionLine}.x).`,
        go,
      );
      if (answer === go) cmd = latestFallbackCommand(pm, dryRun);
    }
    if (!cmd) return;
    // The lookup and the picks took time: check again just before changing node_modules.
    if (busy(root.rootPath, root.label)) return;

    deps.output.info(`${name} in ${root.rootPath}: ${cmd.text}`);
    await runInTerminal(`${dryRun ? 'e2e update (dry run)' : 'e2e update'} — ${root.label}`, root.rootPath, cmd.text, dryRun);
  }

  function busy(rootPath: string, label: string): boolean {
    const lock = deps.locks.inspect(rootPath);
    if (!lock || lock.stale) return false;
    void vscode.window.showWarningMessage(`An e2e run or update is in progress in ${label}. Try again when it has finished.`);
    return true;
  }

  async function chooseCommand(info: RegistryInfo, installed: string | undefined, pm: ReturnType<typeof packageManagerOf>, dryRun: boolean): Promise<UpdateCommand | undefined> {
    const line = deps.versionLine;
    const { supported, newer } = updateTargets(info.versions, line);
    if (!supported && !newer) {
      void vscode.window.showErrorMessage('No e2e release found in the registry.');
      return undefined;
    }
    const make = (v: string): UpdateCommand => updateCommand(pm, v, dryRun, v === info.latest);
    if (!newer) {
      if (atOrPast(installed, supported!)) {
        void vscode.window.showInformationMessage(`e2e ${installed} is installed; ${supported} is the newest ${line}.x release, so there is nothing to update.`);
        return undefined;
      }
      return make(supported!);
    }
    const items: (vscode.QuickPickItem & { version: string })[] = [];
    if (supported && !atOrPast(installed, supported)) items.push({ label: `e2e ${supported}`, description: `newest ${line}.x release (supported by this extension)`, version: supported });
    items.push({ label: `e2e ${newer}`, description: 'newest release (not supported by this extension yet)', version: newer });
    const picked = await vscode.window.showQuickPick(items, {
      title: `A newer e2e release is out: ${newer}${installed ? ` (installed: ${installed})` : ''}`,
      placeHolder: `This extension supports e2e ${line}.x`,
    });
    return picked ? make(picked.version) : undefined;
  }

  async function runInTerminal(title: string, cwd: string, text: string, dryRun: boolean): Promise<void> {
    const terminal = vscode.window.createTerminal({ name: title, cwd });
    const disposables: vscode.Disposable[] = [];
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      for (const d of disposables) {
        d.dispose();
        live.delete(d);
      }
    };
    const own = (d: vscode.Disposable): void => {
      disposables.push(d);
      live.add(d);
    };
    // Registered first, so a terminal closed while waiting for shell integration still cleans up.
    own(vscode.window.onDidCloseTerminal((t) => t === terminal && finish()));
    if (!dryRun) {
      // Holds the run lock for other processes (agent server, other windows) while packages change.
      const lock = deps.locks.tryAcquire(cwd, `e2e-update-${Date.now()}`);
      if (lock.ok) own({ dispose: lock.release });
      // Re-list once the installed e2e changes, also without shell integration (no exit code then).
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(cwd), 'node_modules/e2e/package.json'));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const changed = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => void deps.refresh(), 2_000);
      };
      own(watcher);
      own(watcher.onDidChange(changed));
      own(watcher.onDidCreate(changed));
      own({ dispose: () => clearTimeout(timer) });
    }
    terminal.show();
    const integration = terminal.shellIntegration ?? (await waitForShellIntegration(terminal));
    if (done) return;
    if (!integration) {
      terminal.sendText(text);
      return;
    }
    const execution = integration.executeCommand(text);
    own(
      vscode.window.onDidEndTerminalShellExecution((e) => {
        if (e.execution !== execution) return;
        const code = e.exitCode;
        finish();
        if (code !== undefined && code !== 0) {
          deps.output.warn(`${title}: exit code ${code}`);
          void vscode.window.showWarningMessage(`${title} failed with exit code ${code}. See the terminal.`);
          return;
        }
        deps.output.info(`${title}: done${code === undefined ? ' (exit code unknown)' : ''}`);
        if (!dryRun) {
          void deps.refresh();
          void vscode.window.showInformationMessage(`${title}: done. Tests are re-listed with the installed e2e.`);
        }
      }),
    );
  }

  return {
    updateE2e,
    dispose(): void {
      for (const d of live) d.dispose();
      live.clear();
    },
  };
}

function waitForShellIntegration(terminal: vscode.Terminal): Promise<vscode.TerminalShellIntegration | undefined> {
  return new Promise((resolve) => {
    const subs: vscode.Disposable[] = [];
    const settle = (value: vscode.TerminalShellIntegration | undefined): void => {
      clearTimeout(timer);
      for (const s of subs) s.dispose();
      resolve(value);
    };
    const timer = setTimeout(() => settle(undefined), SHELL_INTEGRATION_WAIT_MS);
    subs.push(vscode.window.onDidChangeTerminalShellIntegration((e) => e.terminal === terminal && settle(e.shellIntegration)));
    subs.push(vscode.window.onDidCloseTerminal((t) => t === terminal && settle(undefined)));
  });
}
