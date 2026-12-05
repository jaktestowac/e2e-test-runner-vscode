// Persists run history in workspace state (never in the user's project). No vscode imports:
// takes any Memento-like store, so it is unit-testable.
import { hasStrings, isRecord, stringArrayOr } from '../model/guards.ts';
import type { VariantId } from '../model/types.ts';
import { trimEvidence, type EvidenceRecord, type OwnedRun, type RunRecord } from './runHistory.ts';

const isEvidenceRecord = (v: unknown): v is EvidenceRecord =>
  hasStrings(v, 'runId', 'outputDir', 'frameworkId') && Array.isArray(v['artifacts']) && v['artifacts'].every((a) => hasStrings(a, 'path'));

export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

const KEYS = { lastRun: 'history.lastRun', evidence: 'history.evidence', owned: 'history.ownedRuns', ignoreNotice: 'history.gitignoreNoticeShown' } as const;
const MAX_EVIDENCE = 2000;
const MAX_OWNED = 1000;

export class HistoryStore {
  private readonly state: MementoLike;
  constructor(state: MementoLike) {
    this.state = state;
  }

  lastRun(): RunRecord | undefined {
    const r = this.state.get<unknown>(KEYS.lastRun);
    return hasStrings(r, 'at', 'profileId') && isRecord(r['projects']) && isRecord(r['results']) ? (r as unknown as RunRecord) : undefined;
  }

  /** Stored evidence map, without entries that are not valid records (older versions, hand edits). */
  private evidenceMap(): Record<VariantId, EvidenceRecord> {
    const raw = this.state.get<unknown>(KEYS.evidence);
    if (!isRecord(raw)) return {};
    const map: Record<VariantId, EvidenceRecord> = {};
    for (const [id, rec] of Object.entries(raw)) if (isEvidenceRecord(rec)) map[id] = rec;
    return map;
  }

  async setLastRun(record: RunRecord): Promise<void> {
    await this.state.update(KEYS.lastRun, record);
  }

  evidence(id: VariantId): EvidenceRecord | undefined {
    const raw = this.state.get<unknown>(KEYS.evidence);
    const rec = isRecord(raw) && Object.hasOwn(raw, id) ? raw[id] : undefined;
    return isEvidenceRecord(rec) ? rec : undefined;
  }

  async addEvidence(id: VariantId, record: EvidenceRecord): Promise<void> {
    const map = this.evidenceMap();
    delete map[id]; // re-insert so the newest entries stay last
    map[id] = record;
    await this.state.update(KEYS.evidence, trimEvidence(map, MAX_EVIDENCE));
  }

  ownedRuns(): OwnedRun[] {
    const raw = this.state.get<unknown>(KEYS.owned);
    // Clean Old Runs re-checks every folder before deleting (refuseReason); this only drops malformed entries.
    return Array.isArray(raw) ? raw.filter((r): r is OwnedRun => hasStrings(r, 'projectRoot', 'runId', 'dir', 'at')) : [];
  }

  async addOwnedRun(run: OwnedRun): Promise<void> {
    await this.state.update(KEYS.owned, [...this.ownedRuns(), run].slice(-MAX_OWNED));
  }

  async forgetOwnedRuns(runIds: ReadonlySet<string>): Promise<void> {
    await this.state.update(KEYS.owned, this.ownedRuns().filter((r) => !runIds.has(r.runId)));
  }

  private ignoreNotices(): string[] {
    return stringArrayOr(this.state.get<unknown>(KEYS.ignoreNotice), []);
  }

  ignoreNoticeShown(projectRoot: string): boolean {
    return this.ignoreNotices().includes(projectRoot);
  }

  async markIgnoreNoticeShown(projectRoot: string): Promise<void> {
    const shown = this.ignoreNotices();
    if (!shown.includes(projectRoot)) await this.state.update(KEYS.ignoreNotice, [...shown, projectRoot]);
  }
}
