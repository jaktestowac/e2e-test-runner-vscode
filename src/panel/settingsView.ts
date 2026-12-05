// The "e2e" webview view in the Testing sidebar (FR-15). Strict CSP, no remote resources; the client
// script and stylesheet are local files. Every incoming message is validated (panelModel.parseMessage)
// and checked against Restricted Mode before anything happens.
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { errorMessage } from '../model/errorMessage.ts';
import { allowedWhenUntrusted, parseMessage, type PanelMessage, type PanelState } from './panelModel.ts';

export const SETTINGS_VIEW_ID = 'e2eRunner.settingsView';

export interface SettingsViewDeps {
  extensionUri: vscode.Uri;
  getState(): Promise<PanelState>;
  handle(message: PanelMessage): Promise<void>;
  log(message: string): void;
}

export class SettingsViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private readonly deps: SettingsViewDeps;

  constructor(deps: SettingsViewDeps) {
    this.deps = deps;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.deps.extensionUri, 'dist', 'panel');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = randomBytes(16).toString('base64');
    const script = view.webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js'));
    const style = view.webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css'));
    const csp = [`default-src 'none'`, `style-src ${view.webview.cspSource}`, `script-src 'nonce-${nonce}'`, `img-src ${view.webview.cspSource}`, `font-src ${view.webview.cspSource}`].join('; ');
    view.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${style}"><title>e2e</title></head><body><main id="root" aria-label="e2e settings"></main><script nonce="${nonce}" src="${script}"></script></body></html>`;
    const subs = [
      view.webview.onDidReceiveMessage((raw: unknown) => void this.receive(raw)),
      view.onDidChangeVisibility(() => view.visible && void this.refresh()),
    ];
    // The view can be closed and resolved again; release its listeners and never post to a dead webview.
    view.onDidDispose(() => {
      for (const s of subs) s.dispose();
      if (this.view === view) this.view = undefined;
    });
  }

  /** Validates and dispatches a message (also used by tests). Never rejects: failures are logged and shown. */
  async receive(raw: unknown): Promise<void> {
    const msg = parseMessage(raw);
    if ('error' in msg) {
      this.deps.log(`settings panel: rejected message (${msg.error})`);
      return;
    }
    if (!vscode.workspace.isTrusted && !allowedWhenUntrusted(msg)) {
      this.deps.log(`settings panel: "${msg.type}" is not allowed in Restricted Mode`);
      return;
    }
    if (msg.type !== 'ready') {
      try {
        await this.deps.handle(msg);
      } catch (e) {
        this.deps.log(`settings panel: "${msg.type}" failed: ${errorMessage(e)}`);
        void vscode.window.showErrorMessage(`e2e: ${errorMessage(e)}`);
      }
    }
    await this.refresh();
  }

  private refreshing: Promise<void> | undefined;
  private refreshAgain = false;

  /** Posts the current state. Bursts of changes coalesce into at most one more refresh. Never rejects. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      try {
        do {
          this.refreshAgain = false;
          await this.postState();
        } while (this.refreshAgain);
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  private async postState(): Promise<void> {
    const view = this.view;
    if (!view) return;
    try {
      const state = await this.deps.getState();
      if (this.view === view) await view.webview.postMessage({ type: 'state', state });
    } catch (e) {
      this.deps.log(`settings panel: could not refresh (${errorMessage(e)})`);
    }
  }
}
