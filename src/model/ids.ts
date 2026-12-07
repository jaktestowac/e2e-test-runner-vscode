// Unambiguous identities (PRD §9.3): components are percent-encoded, so no delimiter can collide.
import type { ProjectId, VariantId } from './types.ts';

const enc = (s: string): string => encodeURIComponent(s);

/**
 * The inline refresh icon in package.json (`testing/item/context`, `testId =~ …`) tells project rows from
 * the rest by this shape: `p:` and no `|` (x7C). Change both together; test/unit/identity.test.ts checks it.
 */
export function projectId(rootPath: string, configPath: string): ProjectId {
  return `p:${enc(rootPath)}:${enc(configPath)}`;
}

export function variantId(project: ProjectId, frameworkId: string): VariantId {
  return `${project}|v:${enc(frameworkId)}`;
}

/** True when the variant id was made for this project (ids from outside, e.g. agent input). */
export function variantBelongsTo(id: string, project: ProjectId): boolean {
  return id.startsWith(`${project}|v:`);
}

/** Container ids for the tree: project › file › describe path. */
export function fileNodeId(project: ProjectId, file: string): string {
  return `${project}|f:${enc(file)}`;
}

export function suiteNodeId(project: ProjectId, file: string, titlePath: readonly string[]): string {
  return `${fileNodeId(project, file)}|s:${titlePath.map(enc).join('/')}`;
}
