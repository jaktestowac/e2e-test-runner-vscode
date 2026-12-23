// VS Code side of VSF-050: watches the agent server's progress files and shows each agent run as a test
// run in the Test Explorer, live. The event logic is in agentRunFollower.ts (pure, unit-tested); this file
// only connects it to the file watcher, a startup scan, a stale timer and `createTestRun`.
import { statSync } from 'node:fs';
import * as vscode from 'vscode';
import type { VariantId } from '../model/types.ts';
import { PROGRESS_DIR, ProgressTail } from './agentProgress.ts';
import { AgentRunFollower, type MirroredRun } from './agentRunFollower.ts';
import { resultMessage } from './runHandler.ts';
import { itemsById } from './testItems.ts';

const GLOB = `**/.e2e/vscode-runs/${PROGRESS_DIR}/*.jsonl`;

export interface AgentRunMirrorDeps {
  controller: vscode.TestController;
  output: { info(msg: string): void };
  /** Root folder of the project a test belongs to. */
  rootOf(id: VariantId): string | undefined;
  /** Every state applied to a test (enqueued, started, passed, …); the host tests read it. */
  onState?: (id: VariantId, state: string) => void;
  /** The first discovery: files found at startup are read after it, so their tests are known. */
  ready: Promise<unknown>;
}

/** Whether a process runs (signal 0 checks without sending; EPERM means it exists but is not ours). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function createAgentRunMirror(deps: AgentRunMirrorDeps): vscode.Disposable {
  const crlf = (text: string): string => text.replace(/\r?\n/g, '\r\n');
  // One walk of the test tree per poll, not one per test id.
  let snapshot: Map<string, vscode.TestItem> | undefined;
  const items = (): Map<string, vscode.TestItem> => (snapshot ??= itemsById(deps.controller));
  const follower = new AgentRunFollower({
    alive,
    known: (id) => items().has(id),
    unknown: (ids, path) => deps.output.info(`agent run ${path}: ${ids.length} test(s) not shown in this window (renamed or in another project): ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', …' : ''}`),
    begin: (label, ids): MirroredRun => {
      // Items of this run, fixed when it starts (a refresh during the run may replace tree nodes).
      const byId = new Map(ids.flatMap((id) => (items().has(id) ? [[id, items().get(id)!] as const] : [])));
      const item = (id: VariantId): vscode.TestItem | undefined => byId.get(id);
      const included = ids.map(item).filter((i): i is vscode.TestItem => i !== undefined);
      const run = deps.controller.createTestRun(new vscode.TestRunRequest(included), `e2e: Coding agent run (${label})`, true);
      run.appendOutput(crlf('Started by a coding agent through the e2e-runner MCP server. Stop it from the agent (cancel_run).\n'));
      const state = (id: VariantId, s: string): void => deps.onState?.(id, s);
      return {
        enqueued: (id) => void (item(id) && (run.enqueued(item(id)!), state(id, 'enqueued'))),
        started: (id) => void (item(id) && (run.started(item(id)!), state(id, 'started'))),
        skipped: (id) => void (item(id) && (run.skipped(item(id)!), state(id, 'skipped'))),
        result: (id, r) => {
          const it = item(id);
          if (!it) return;
          state(id, r.state);
          if (r.note) run.appendOutput(crlf(`${it.label}: ${r.note}\n`), undefined, it);
          if (r.state === 'passed') run.passed(it, r.durationMs);
          else if (r.state === 'skipped') run.skipped(it);
          else if (r.state === 'failed') run.failed(it, resultMessage(r, deps.rootOf(id)), r.durationMs);
          else run.errored(it, resultMessage(r, deps.rootOf(id)), r.durationMs);
        },
        note: (text) => run.appendOutput(crlf(text)),
        end: () => run.end(),
      };
    },
  });

  const tails = new Map<string, ProgressTail>();
  const poll = (uri: vscode.Uri, fromScan = false): void => {
    snapshot = undefined;
    const path = uri.fsPath;
    const tail = tails.get(path) ?? new ProgressTail(path);
    tails.set(path, tail);
    let mtimeMs: number | undefined;
    if (fromScan) {
      try {
        mtimeMs = statSync(path).mtimeMs;
      } catch {
        return;
      }
    }
    if (follower.poll(path, () => tail.read(), Date.now(), { fromScan, ...(mtimeMs !== undefined ? { mtimeMs } : {}) })) tails.delete(path);
  };

  const watcher = vscode.workspace.createFileSystemWatcher(GLOB);
  // A window opened while an agent runs picks the run up from the start of its file, once the first
  // discovery has filled the test tree (before it, every test would look unknown).
  void deps.ready.then(
    () => vscode.workspace.findFiles(GLOB, '**/node_modules/**', 200),
    () => vscode.workspace.findFiles(GLOB, '**/node_modules/**', 200),
  ).then(
    (uris) => uris.forEach((u) => poll(u, true)),
    () => undefined,
  );
  const timer = setInterval(() => follower.tick(Date.now()), 60_000);
  return vscode.Disposable.from(watcher, watcher.onDidCreate((u) => poll(u)), watcher.onDidChange((u) => poll(u)), {
    dispose: () => {
      clearInterval(timer);
      follower.dispose();
    },
  });
}
