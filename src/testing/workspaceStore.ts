// The one store for per-workspace choices the panel, Quick Picks and runs share (FR-09, FR-15):
// disabled configs, enabled targets per project and the one-shot snapshot option. No vscode imports.
import type { ProjectId, TestVariant } from '../model/types.ts';
import { stringArrayOr } from '../model/guards.ts';
import type { MementoLike } from './historyStore.ts';

const DISABLED_KEY = 'configs.disabled';
const UPDATE_SNAPSHOTS_KEY = 'run.updateSnapshotsNextRun';
const targetsKey = (projectId: ProjectId): string => `targets:${projectId}`;

export class WorkspaceStore {
  private readonly state: MementoLike;
  private readonly variantsOf: (projectId: ProjectId) => readonly TestVariant[];
  private readonly onChange: () => void;

  /** `onChange` fires after every write (drives the panel refresh). */
  constructor(state: MementoLike, variantsOf: (projectId: ProjectId) => readonly TestVariant[], onChange: () => void) {
    this.state = state;
    this.variantsOf = variantsOf;
    this.onChange = onChange;
  }

  // ---- configs ----

  disabledProjects(): string[] {
    return stringArrayOr(this.state.get<unknown>(DISABLED_KEY), []);
  }

  isEnabled(projectId: ProjectId): boolean {
    return !this.disabledProjects().includes(projectId);
  }

  async setProjectEnabled(projectId: ProjectId, enabled: boolean): Promise<void> {
    const disabled = new Set(this.disabledProjects());
    if (enabled) disabled.delete(projectId);
    else disabled.add(projectId);
    await this.state.update(DISABLED_KEY, [...disabled]);
    this.onChange();
  }

  // ---- targets ----

  /** Every target of the project's latest listing, sorted. */
  allTargets(projectId: ProjectId): string[] {
    return [...new Set(this.variantsOf(projectId).map((v) => v.target))].sort();
  }

  /** The enabled targets, or undefined when all are enabled. */
  enabledTargets(projectId: ProjectId): string[] | undefined {
    // Unusable stored value (wrong type, or no target left) → all targets, never an empty selection.
    const stored = stringArrayOr(this.state.get<unknown>(targetsKey(projectId)), undefined);
    return stored && stored.length > 0 ? stored : undefined;
  }

  /** Enabled targets, with "all" spelled out. */
  effectiveTargets(projectId: ProjectId): string[] {
    return this.enabledTargets(projectId) ?? this.allTargets(projectId);
  }

  /** Stores the selection; all targets enabled is stored as undefined, unknown targets are dropped. */
  async setTargets(projectId: ProjectId, targets: readonly string[]): Promise<void> {
    const all = this.allTargets(projectId);
    const next = all.length > 0 && all.every((t) => targets.includes(t)) ? undefined : targets.filter((t) => all.includes(t));
    await this.writeTargets(projectId, next);
  }

  /** Writes the stored value as given (extension-host tests). */
  async writeTargets(projectId: ProjectId, targets: readonly string[] | undefined): Promise<void> {
    await this.state.update(targetsKey(projectId), targets === undefined ? undefined : [...targets]);
    this.onChange();
  }

  // ---- one-shot run option ----

  updateSnapshotsNextRun(): boolean {
    return this.state.get<unknown>(UPDATE_SNAPSHOTS_KEY) === true;
  }

  async setUpdateSnapshotsNextRun(enabled: boolean): Promise<void> {
    await this.state.update(UPDATE_SNAPSHOTS_KEY, enabled);
    this.onChange();
  }
}
