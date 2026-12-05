// Hosts the document webviews (report, comparison, insights, trace). One panel per key, reused when
// shown again. Strict CSP, local files only; images only from the folders the builder allowed. The
// webview can send nothing but an action id from the current document (parseDocMessage).
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { isStrictlyInside } from '../model/paths.ts';
import { errorMessage } from '../model/errorMessage.ts';
import { parseDocMessage, type ActionSpec, type Block, type BuiltDoc } from './doc.ts';

export interface DocContent {
  built: BuiltDoc;
  /** Absolute folders images may come from (e.g. a run's results folder). */
  imageRoots: readonly string[];
}

export interface DocPanelsDeps {
  extensionUri: vscode.Uri;
  log(message: string): void;
  perform(action: ActionSpec): Promise<void>;
}

interface Open {
  panel: vscode.WebviewPanel;
  build: () => Promise<DocContent>;
  content?: DocContent;
  ready: boolean;
}

export class DocPanels implements vscode.Disposable {
  private readonly deps: DocPanelsDeps;
  private readonly open = new Map<string, Open>();

  constructor(deps: DocPanelsDeps) {
    this.deps = deps;
  }

  /** Shows (or reuses) the panel for `key` and renders what `build` returns; `build` is kept for refresh(). */
  async show(key: string, title: string, build: () => Promise<DocContent>): Promise<void> {
    let entry = this.open.get(key);
    if (entry) {
      entry.build = build;
      entry.panel.title = title;
      entry.panel.reveal(undefined, false);
    } else {
      const media = vscode.Uri.joinPath(this.deps.extensionUri, 'dist', 'views');
      const panel = vscode.window.createWebviewPanel('e2eRunner.doc', title, vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: false });
      entry = { panel, build, ready: false };
      const current = entry;
      this.open.set(key, entry);
      const nonce = randomBytes(16).toString('base64');
      const w = panel.webview;
      const csp = [`default-src 'none'`, `style-src ${w.cspSource}`, `script-src 'nonce-${nonce}'`, `img-src ${w.cspSource}`, `font-src ${w.cspSource}`].join('; ');
      w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${w.asWebviewUri(vscode.Uri.joinPath(media, 'doc.css'))}"><title>e2e</title></head><body><main id="root" aria-live="polite"></main><script nonce="${nonce}" src="${w.asWebviewUri(vscode.Uri.joinPath(media, 'doc.js'))}"></script></body></html>`;
      const sub = w.onDidReceiveMessage((raw: unknown) => void this.receive(current, raw));
      panel.onDidDispose(() => {
        sub.dispose();
        if (this.open.get(key) === current) this.open.delete(key);
      });
    }
    await this.render(entry);
  }

  /** Rebuilds every open panel (the ledger changed). Never rejects. */
  async refresh(): Promise<void> {
    await Promise.all([...this.open.values()].map((e) => this.render(e)));
  }

  /** The current document of a panel (for tests). */
  docFor(key: string): BuiltDoc | undefined {
    return this.open.get(key)?.content?.built;
  }

  keys(): string[] {
    return [...this.open.keys()];
  }

  /** Runs an action of the panel's current document, as a click in the webview would (also for tests). */
  async trigger(key: string, actionId: string): Promise<void> {
    const entry = this.open.get(key);
    if (entry) await this.receive(entry, { type: 'action', id: actionId });
  }

  dispose(): void {
    for (const e of this.open.values()) e.panel.dispose();
    this.open.clear();
  }

  private async render(entry: Open): Promise<void> {
    try {
      entry.content = await entry.build();
    } catch (e) {
      this.deps.log(`document view: could not build (${errorMessage(e)})`);
      return;
    }
    const w = entry.panel.webview;
    const roots = entry.content.imageRoots.map((r) => vscode.Uri.file(r));
    w.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.deps.extensionUri, 'dist', 'views'), ...roots] };
    if (entry.ready) await this.post(entry);
  }

  private async post(entry: Open): Promise<void> {
    const content = entry.content;
    if (!content) return;
    const w = entry.panel.webview;
    const allowed = (p: string): boolean => content.imageRoots.some((r) => isStrictlyInside(r, p));
    const blocks = content.built.doc.blocks.map((b: Block) => (b.type === 'image' ? { ...b, src: allowed(b.path) ? w.asWebviewUri(vscode.Uri.file(b.path)).toString() : undefined, path: '' } : b));
    await w.postMessage({ type: 'doc', doc: { ...content.built.doc, blocks } });
  }

  private async receive(entry: Open, raw: unknown): Promise<void> {
    const msg = parseDocMessage(raw);
    if (!msg) {
      this.deps.log('document view: rejected a message');
      return;
    }
    if (msg.type === 'ready') {
      entry.ready = true;
      await this.post(entry);
      return;
    }
    const action = entry.content?.built.actions.get(msg.id);
    if (!action) {
      this.deps.log(`document view: unknown action ${msg.id}`);
      return;
    }
    try {
      await this.deps.perform(action);
    } catch (e) {
      void vscode.window.showErrorMessage(`e2e: ${errorMessage(e)}`);
    }
  }
}
