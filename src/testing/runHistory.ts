// Run history for reruns (FR-08), evidence lookup (FR-07) and run-folder cleanup. No vscode imports.
// Stored by the extension in workspace state; nothing is written into the user's project.
import type { ArtifactRef } from '../model/results.ts';
import type { ProjectId, VariantId } from '../model/types.ts';
import type { NativeState } from './resultMapper.ts';

export interface RunRecord {
  at: string;
  profileId: string;
  projects: Record<ProjectId, { include: VariantId[]; exclude: VariantId[] }>;
  results: Record<VariantId, NativeState>;
  cancelled: boolean;
}

export interface EvidenceRecord {
  runId: string;
  outputDir: string;
  frameworkId: string;
  artifacts: ArtifactRef[];
}

export interface OwnedRun {
  projectRoot: string;
  runId: string;
  /** Absolute run folder (<root>/.e2e/vscode-runs/<runId>). */
  dir: string;
  at: string;
}

export interface RerunSelection {
  byProject: Map<ProjectId, VariantId[]>;
  /** Variants from the record that no longer exist in the current tree. */
  unresolved: VariantId[];
  /** Variants that errored (infrastructure, run errors): not rerun automatically, reported. */
  errored: VariantId[];
}

const projectOf = (record: RunRecord, id: VariantId): ProjectId | undefined => Object.keys(record.projects).find((p) => record.projects[p]!.include.includes(id) || id.startsWith(`${p}|`));

function select(record: RunRecord, ids: readonly VariantId[], exists: (id: VariantId) => boolean): RerunSelection {
  const byProject = new Map<ProjectId, VariantId[]>();
  const unresolved: VariantId[] = [];
  for (const id of ids) {
    const project = projectOf(record, id);
    if (!project || !exists(id)) {
      unresolved.push(id);
      continue;
    }
    byProject.set(project, [...(byProject.get(project) ?? []), id]);
  }
  return { byProject, unresolved, errored: [] };
}

/** Same selection as the last run (its include set; excludes are re-applied by the caller). */
export function lastSelection(record: RunRecord, exists: (id: VariantId) => boolean): RerunSelection {
  return select(record, Object.values(record.projects).flatMap((p) => p.include), exists);
}

/** Failed (incl. timed-out) variants of the last run. Dependencies are added again by the planner. */
export function failedSelection(record: RunRecord, exists: (id: VariantId) => boolean): RerunSelection {
  const failed = Object.entries(record.results).filter(([, s]) => s === 'failed').map(([id]) => id);
  const sel = select(record, failed, exists);
  sel.errored = Object.entries(record.results).filter(([, s]) => s === 'errored').map(([id]) => id);
  return sel;
}

/** Owned run folders to delete so that each project keeps its newest `keep` runs. Never the `protect`ed ones. */
export function planCleanup(owned: readonly OwnedRun[], keep: number, protect: ReadonlySet<string>): OwnedRun[] {
  const byProject = new Map<string, OwnedRun[]>();
  for (const r of owned) byProject.set(r.projectRoot, [...(byProject.get(r.projectRoot) ?? []), r]);
  const out: OwnedRun[] = [];
  for (const runs of byProject.values()) {
    const sorted = [...runs].sort((a, b) => b.at.localeCompare(a.at));
    out.push(...sorted.slice(Math.max(0, keep)).filter((r) => !protect.has(r.runId)));
  }
  return out;
}

/** Keeps the evidence map bounded (newest entries win). */
export function trimEvidence(map: Record<VariantId, EvidenceRecord>, max: number): Record<VariantId, EvidenceRecord> {
  const entries = Object.entries(map);
  return entries.length <= max ? map : Object.fromEntries(entries.slice(entries.length - max));
}
