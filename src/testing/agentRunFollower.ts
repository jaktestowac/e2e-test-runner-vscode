// Follows agent run progress files (VSF-050) and turns their events into test-run calls through a port,
// so the Test Explorer shows an agent's run as it happens. Pure: the VS Code side (agentRunMirror.ts)
// supplies the port, the file reader and the clock. No vscode imports.
import type { VariantId } from '../model/types.ts';
import type { ProgressEvent } from './agentProgress.ts';
import type { MappedResult } from './resultMapper.ts';

/** A run without new events for this long is taken as ended (the agent server crashed or was killed). */
export const STALE_MS = 30 * 60_000;

export interface MirroredRun {
  enqueued(id: VariantId): void;
  started(id: VariantId): void;
  result(id: VariantId, r: Omit<MappedResult, 'artifacts'>): void;
  skipped(id: VariantId): void;
  /** A line in the run's output. */
  note(text: string): void;
  end(): void;
}

export interface FollowerPorts {
  /** Whether this window shows a test with this id. */
  known(id: VariantId): boolean;
  /** Starts a test run for these (known) tests. */
  begin(label: string, ids: readonly VariantId[]): MirroredRun;
  /** Tests this window does not know (renamed, another project): told, never attached to a guess. */
  unknown(ids: readonly VariantId[], path: string): void;
  /**
   * Whether the agent server process that wrote a plan still runs. Asked only for files found at startup:
   * a file copied in, committed or left by a crashed server is history, not a live run.
   */
  alive?(pid: number): boolean;
}

interface Followed {
  read: () => ProgressEvent[];
  run?: MirroredRun;
  planned: Set<VariantId>;
  settled: Set<VariantId>;
  lastEventAt: number;
  ended: boolean;
  fromScan: boolean;
  /** The agent server's process id, from the plan. */
  pid?: number;
}

export class AgentRunFollower {
  private readonly files = new Map<string, Followed>();
  private readonly ports: FollowerPorts;

  constructor(ports: FollowerPorts) {
    this.ports = ports;
  }

  /**
   * Reads what is new in `path`. `fromScan`: found at startup, not created while we watched; a file that
   * already ended (or went stale) is history, not a run to show.
   */
  poll(path: string, read: () => ProgressEvent[], now: number, opts: { fromScan?: boolean; mtimeMs?: number } = {}): boolean {
    let f = this.files.get(path);
    if (!f) {
      if (opts.fromScan && opts.mtimeMs !== undefined && now - opts.mtimeMs > STALE_MS) return true;
      f = { read, planned: new Set(), settled: new Set(), lastEventAt: now, ended: false, fromScan: opts.fromScan === true };
      this.files.set(path, f);
    }
    if (f.ended) return true;
    const events = f.read();
    if (events.length === 0) return false;
    f.lastEventAt = now;
    if (opts.fromScan && !f.run && events.some((e) => e.t === 'end')) {
      this.finish(f); // finished before this window looked: the history import shows it
      return true;
    }
    for (const e of events) {
      this.apply(path, f, e);
      if (f.ended) break;
    }
    return f.ended;
  }

  /** Whether `path` is done (ended, stale, or never to be shown): its reader can go. */
  done(path: string): boolean {
    return this.files.get(path)?.ended === true;
  }

  /**
   * Ends runs whose writer is gone: its process no longer runs (when that can be checked), or, when it
   * cannot, no event for STALE_MS. A single slow test of a live agent server keeps its run open.
   */
  tick(now: number): void {
    for (const f of this.files.values()) {
      if (f.ended || !f.run) continue;
      const gone = f.pid !== undefined && this.ports.alive ? !this.ports.alive(f.pid) : now - f.lastEventAt > STALE_MS;
      if (!gone) continue;
      f.run.note('The coding agent stopped reporting progress (its server process ended); the run is shown as ended. The run history shows what was recorded.\n');
      this.finish(f);
    }
  }

  /** The window closes: open runs end, waiting tests left as they are. */
  dispose(): void {
    for (const f of this.files.values()) if (!f.ended) this.finish(f, 'leave');
  }

  get following(): number {
    return [...this.files.values()].filter((f) => f.run && !f.ended).length;
  }

  private apply(path: string, f: Followed, e: ProgressEvent): void {
    switch (e.t) {
      case 'plan': {
        if (f.run) return; // one plan per file
        if (f.fromScan && this.ports.alive && !this.ports.alive(e.pid)) {
          this.finish(f);
          return;
        }
        f.pid = e.pid;
        const known = e.ids.filter((id) => this.ports.known(id));
        const unknown = e.ids.filter((id) => !this.ports.known(id));
        if (unknown.length > 0) this.ports.unknown(unknown, path);
        f.run = this.ports.begin(e.label, known);
        for (const id of known) {
          f.planned.add(id);
          f.run.enqueued(id);
        }
        return;
      }
      case 'started':
        if (f.run && f.planned.has(e.id) && !f.settled.has(e.id)) f.run.started(e.id);
        return;
      case 'result':
        if (!f.run || !f.planned.has(e.id) || f.settled.has(e.id)) return;
        f.settled.add(e.id);
        f.run.result(e.id, e.r);
        return;
      case 'end':
        if (f.run && e.cancelled) f.run.note('The coding agent cancelled this run.\n');
        if (f.run && e.truncated) f.run.note('The progress file reached its size limit, so some results were not shown here; the run history has them all.\n');
        this.finish(f, e.truncated ? 'leave' : e.cancelled ? 'skip' : 'error');
        return;
    }
  }

  /**
   * Ends the run. Tests still waiting: skipped when the run was cancelled, errored otherwise (the rule
   * runHandler follows: a missing result is never a silent skip), left as they are when their results
   * were only cut off by the file's size limit.
   */
  private finish(f: Followed, waiting: 'skip' | 'error' | 'leave' = 'error'): void {
    f.ended = true;
    if (f.run) {
      for (const id of f.planned) {
        if (f.settled.has(id)) continue;
        if (waiting === 'skip') f.run.skipped(id);
        else if (waiting === 'error') f.run.result(id, { state: 'errored', message: 'The agent run ended without a result for this test.' });
      }
      f.run.end();
    }
    // Keep only the "ended" mark: a later change event must not replay the file.
    f.planned.clear();
    f.settled.clear();
    delete f.run;
    f.read = () => [];
  }
}
