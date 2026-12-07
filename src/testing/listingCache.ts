// The last successful listing of each project, kept across window reloads so the tree can show at once
// while a fresh listing runs. No vscode imports.
// - Only successful listings are stored; a failed one never replaces a stored one.
// - An entry written by another extension version is ignored (the variant shape may have changed).
import type { ProjectId, TestVariant } from '../model/types.ts';
import type { MementoLike } from './historyStore.ts';

interface Entry {
  version: string;
  variants: readonly TestVariant[];
}

const key = (projectId: ProjectId): string => `listing:${projectId}`;

/** Listings above this size are not stored: workspace state is not meant for megabytes per key. */
export const MAX_CACHED_VARIANTS = 5000;

export class ListingCache {
  private readonly state: MementoLike;
  private readonly version: string;

  constructor(state: MementoLike, version: string) {
    this.state = state;
    this.version = version;
  }

  /** The stored listing of the project, or undefined when there is none this version can use. */
  get(projectId: ProjectId): readonly TestVariant[] | undefined {
    const entry = this.state.get<Entry>(key(projectId));
    if (!entry || entry.version !== this.version || !Array.isArray(entry.variants)) return undefined;
    // Ids carry the project id; an entry of another project under this key would break run results.
    return entry.variants.every((v) => v?.projectId === projectId) ? entry.variants : undefined;
  }

  async set(projectId: ProjectId, variants: readonly TestVariant[]): Promise<void> {
    if (variants.length > MAX_CACHED_VARIANTS) return this.delete(projectId);
    await this.state.update(key(projectId), { version: this.version, variants } satisfies Entry);
  }

  async delete(projectId: ProjectId): Promise<void> {
    if (this.state.get(key(projectId)) !== undefined) await this.state.update(key(projectId), undefined);
  }
}
