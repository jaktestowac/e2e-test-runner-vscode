// Initialize e2e Project (interactive / quick), Open e2e Repository, Open e2e Documentation (M5).
// Files are written only by e2e init, on the user's explicit command: the wizard asks in a terminal,
// and the quick variant lists what --yes writes and asks first.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { QUICK_INIT_EFFECTS, detectPackageManager, initCommand, installCommand, type PackageManager } from './initProject.ts';

export const E2E_REPOSITORY_URL = 'https://github.com/e2e-inc/e2e';
export const E2E_DOCS_URL = 'https://e2e.com/docs';

export interface SetupDeps {
  output: vscode.LogOutputChannel;
  /** e.g. "0.26" — the e2e line this extension supports. */
  versionLine: string;
}

export function packageManagerOf(folder: string): PackageManager {
  let names: string[] = [];
  let field: string | undefined;
  try {
    names = readdirSync(folder);
    if (names.includes('package.json')) {
      const raw: unknown = (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { packageManager?: unknown } | null)?.packageManager;
      // A hand-written package.json may hold anything here; only a string is a packageManager field.
      if (typeof raw === 'string') field = raw;
    }
  } catch {
    // unreadable folder or invalid package.json: detect from file names only
  }
  return detectPackageManager(names, field);
}

async function pickFolder(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const other = '$(folder-opened) Choose another folder…';
  const choice =
    folders.length === 1
      ? folders[0]!.uri.fsPath
      : (await vscode.window.showQuickPick([...folders.map((f) => ({ label: f.name, description: f.uri.fsPath, path: f.uri.fsPath })), { label: other, description: '', path: '' }], { title: 'e2e: where should the project be created?' }))?.path;
  if (choice === undefined) return undefined;
  if (choice !== '') return choice;
  const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Initialize e2e here' });
  return picked?.[0]?.fsPath;
}

const inWorkspace = (folder: string): boolean => (vscode.workspace.workspaceFolders ?? []).some((f) => folder.toLowerCase().startsWith(f.uri.fsPath.toLowerCase()));

export function createSetupCommands(deps: SetupDeps) {
  function trusted(): boolean {
    if (vscode.workspace.isTrusted) return true;
    void vscode.window.showWarningMessage('Initializing an e2e project downloads and runs the e2e CLI. Trust this workspace first.');
    return false;
  }

  async function afterCreate(folder: string, pm: PackageManager): Promise<void> {
    const install = 'Install Dependencies';
    const open = 'Open Folder';
    const actions = inWorkspace(folder) ? [install] : [install, open];
    const choice = await vscode.window.showInformationMessage(`e2e project created in ${folder}. Dependencies are not installed yet.`, ...actions);
    if (choice === install) {
      const t = vscode.window.createTerminal({ name: 'e2e install', cwd: folder });
      t.show();
      t.sendText(installCommand(pm));
    } else if (choice === open) {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
    }
  }

  async function initInteractive(): Promise<void> {
    if (!trusted()) return;
    const folder = await pickFolder();
    if (!folder) return;
    const pm = packageManagerOf(folder);
    const cmd = initCommand(pm, deps.versionLine, false);
    deps.output.info(`init (interactive) in ${folder}: ${cmd.text}`);
    const terminal = vscode.window.createTerminal({ name: 'e2e init', cwd: folder });
    terminal.show();
    terminal.sendText(cmd.text);
    void vscode.window.showInformationMessage(
      `e2e's setup wizard is running in the terminal (${pm}). ${inWorkspace(folder) ? 'The Testing view picks up the new project when the config is written.' : 'Open the folder afterwards to see its tests.'}`,
    );
  }

  async function initQuick(): Promise<void> {
    if (!trusted()) return;
    const folder = await pickFolder();
    if (!folder) return;
    const pm = packageManagerOf(folder);
    const cmd = initCommand(pm, deps.versionLine, true);
    const go = 'Initialize';
    const existing = ['e2e.config.ts', 'e2e.config.mts', 'e2e.config.js', 'e2e.config.mjs'].some((n) => existsSync(join(folder, n)));
    const choice = await vscode.window.showWarningMessage(
      `Initialize an e2e project in ${folder} with default answers?`,
      { modal: true, detail: `Runs: ${cmd.text}\n\nThis writes:\n• ${QUICK_INIT_EFFECTS.join('\n• ')}${existing ? '\n\nAn e2e config already exists here; e2e init keeps it.' : ''}` },
      go,
    );
    if (choice !== go) return;
    deps.output.info(`init (quick) in ${folder}: ${cmd.text}`);
    deps.output.show(true);
    const code = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `e2e: ${cmd.text}`, cancellable: false }, () =>
      new Promise<number | null>((resolve) => {
        const env = { ...process.env };
        delete env['CI'];
        // Fixed command built from constants (no user input); a shell is needed for npx/pnpm .cmd shims on Windows.
        const child = spawn(cmd.text, { cwd: folder, shell: true, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.setEncoding('utf8').on('data', (c: string) => deps.output.info(c.trimEnd()));
        child.stderr.setEncoding('utf8').on('data', (c: string) => deps.output.warn(c.trimEnd()));
        child.on('error', (e) => {
          deps.output.error(`could not start ${cmd.executable}: ${e.message}`);
          resolve(null);
        });
        child.on('close', resolve);
      }),
    );
    if (code !== 0) {
      void vscode.window.showErrorMessage(`e2e init failed (exit ${code}). See the e2e output for details.`);
      return;
    }
    await afterCreate(folder, pm);
  }

  return {
    initInteractive,
    initQuick,
    openRepository: () => vscode.env.openExternal(vscode.Uri.parse(E2E_REPOSITORY_URL)),
    openDocs: () => vscode.env.openExternal(vscode.Uri.parse(E2E_DOCS_URL)),
  };
}
