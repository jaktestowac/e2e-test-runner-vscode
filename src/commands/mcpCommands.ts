// VS Code glue for the agent MCP server (ADR 0002 step 5): installs the stable copy, offers the server
// to VS Code's own agents (mcpServerDefinitionProviders) and copies a config for other agents.
// Trusted workspaces only for anything that resolves Node or starts the server: it runs project code.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { COMMANDS, DISPLAY_NAME, settingKey } from '../identity.ts';
import { errorMessage } from '../model/errorMessage.ts';
import type { ProjectRegistry } from '../projects/projectRegistry.ts';
import { setting } from '../settings.ts';
import { claudeAddCommand, installServer, launchArgs, mcpJson, type McpLaunch } from './mcpConfig.ts';

export const MCP_PROVIDER_ID = 'e2eRunner.agentServer';

export interface McpDeps {
  context: vscode.ExtensionContext;
  output: vscode.LogOutputChannel;
  registry: ProjectRegistry;
}

export function registerAgentServer({ context, output, registry }: McpDeps): vscode.Disposable[] {
  const dir = join(context.globalStorageUri.fsPath, 'mcp');
  const server = join(dir, 'mcp.mjs');
  // Off by default (e2eRunner.agentServer): nothing is installed or offered until the user turns it on.
  const enabled = (): boolean => setting('agentServer');
  let installed: Promise<boolean> = Promise.resolve(false);
  let installStarted = false;
  const install = (): void => {
    if (installStarted || !enabled()) return;
    installStarted = true;
    installed = Promise.resolve().then(() => {
      try {
        if (installServer(context.asAbsolutePath('dist'), dir)) output.info(`agent MCP server installed at ${server}`);
        return true;
      } catch (e) {
        output.warn(`could not install the agent MCP server: ${errorMessage(e)}`);
        return existsSync(server);
      }
    });
  };
  install();

  const folders = (): vscode.WorkspaceFolder[] => (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
  const launchFor = async (folder: vscode.WorkspaceFolder): Promise<McpLaunch | undefined> => {
    if (!enabled() || !vscode.workspace.isTrusted || !(await installed)) return undefined;
    const node = await registry.resolvedNode();
    return node ? { node: node.executable, server, root: folder.uri.fsPath } : undefined;
  };

  const changed = new vscode.EventEmitter<void>();
  const disposables: vscode.Disposable[] = [
    changed,
    vscode.workspace.onDidGrantWorkspaceTrust(() => changed.fire()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => changed.fire()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(settingKey('agentServer'))) install();
      if (e.affectsConfiguration(settingKey('nodePath')) || e.affectsConfiguration(settingKey('agentServer'))) changed.fire();
    }),
    vscode.commands.registerCommand(COMMANDS.copyMcpConfig, () => copyConfig()),
  ];

  // VS Code's agents (Copilot agent mode and others) get one server per workspace folder.
  if (typeof vscode.lm?.registerMcpServerDefinitionProvider === 'function') {
    disposables.push(
      vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
        onDidChangeMcpServerDefinitions: changed.event,
        provideMcpServerDefinitions: async () => {
          const defs: vscode.McpStdioServerDefinition[] = [];
          const all = folders();
          for (const folder of all) {
            const l = await launchFor(folder);
            if (!l) continue;
            const def = new vscode.McpStdioServerDefinition(all.length > 1 ? `${DISPLAY_NAME}: ${folder.name}` : DISPLAY_NAME, l.node, launchArgs(l), {}, String(context.extension.packageJSON.version));
            def.cwd = folder.uri;
            defs.push(def);
          }
          return defs;
        },
      }),
    );
  }

  async function copyConfig(): Promise<void> {
    const all = folders();
    if (all.length === 0) {
      void vscode.window.showWarningMessage('Open a folder with an e2e project first.');
      return;
    }
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Trust this workspace first: the agent server runs project code (listing and running tests).');
      return;
    }
    if (!enabled()) {
      const pick = await vscode.window.showInformationMessage('The e2e agent MCP server is off (setting e2eRunner.agentServer).', 'Turn On and Copy');
      if (pick !== 'Turn On and Copy') return;
      await vscode.workspace.getConfiguration().update(settingKey('agentServer'), true, vscode.ConfigurationTarget.Workspace);
      install();
    }
    const folder = all.length === 1 ? all[0]! : (await vscode.window.showQuickPick(all.map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f })), { title: 'Folder for the agent server' }))?.folder;
    if (!folder) return;
    const l = await launchFor(folder);
    if (!l) {
      void vscode.window.showErrorMessage('No Node.js was found, or the server could not be installed. See the e2e output.');
      return;
    }
    const command = claudeAddCommand(l, process.platform);
    await vscode.env.clipboard.writeText(command);
    output.info(`agent MCP server, Claude Code (copied to the clipboard):\n${command}\nother MCP clients (mcpServers entry):\n${mcpJson(l)}`);
    // Not awaited: the command is done once the text is copied, whether or not the message is answered.
    void vscode.window.showInformationMessage('Copied a "claude mcp add" command for this folder. Run it in a terminal. The JSON form for other agents is in the e2e output.', 'Show JSON').then((pick) => {
      if (pick === 'Show JSON') output.show(true);
    });
  }

  return disposables;
}
