// Exact alternatives to a selection that only runs widened or not at all (VSF-042): nearby variant sets
// the planner can run exactly or in batches, each re-planned with the exact strategies only, so none is
// ever widened. Costs preflight listings, so only for widened/blocked plans and at most MAX_CANDIDATES.
import type { TestVariant, VariantId } from '../model/types.ts';
import { batchByTarget, exactTests, planRun, wholeFiles, wholeProject, type PlanContext } from './selectionPlanner.ts';

export type AlternativeKind = 'describe' | 'files' | 'target' | 'file';

export interface Alternative {
  kind: AlternativeKind;
  /** One line: what this set is. */
  label: string;
  variantIds: VariantId[];
  tier: 'exact' | 'batched';
  strategy: string;
  /** Tests not in the request that it adds. */
  adds: VariantId[];
  /** Requested tests it leaves out. */
  drops: VariantId[];
}

/** No batch-by-test: it can start 50 preflights per candidate. No widening, by construction. */
const EXACT = [wholeProject, wholeFiles, exactTests, batchByTarget] as const;
export const MAX_CANDIDATES = 4;
export const MAX_ALTERNATIVES = 3;
/** Larger sets are not offered: their id list would dominate the answer (and the error data). */
export const MAX_ALTERNATIVE_SIZE = 500;

/**
 * Tests a file-level command reports: skipped ones included (e2e lists them as skipped, and the planner's
 * whole-files rule counts them, so a set without them cannot run exactly). They show in `adds`.
 */
const runnable = (v: TestVariant): boolean => v.kind === 'test' && v.disposition !== 'filtered';
const startsWith = (path: readonly string[], prefix: readonly string[]): boolean => prefix.every((p, i) => path[i] === p);

/** Candidate sets, nearest first: same describe, same files, the largest one-target part, the largest one-file part. */
export function candidates(variants: readonly TestVariant[], intended: readonly TestVariant[]): { kind: AlternativeKind; label: string; set: TestVariant[] }[] {
  const out: { kind: AlternativeKind; label: string; set: TestVariant[] }[] = [];
  const targets = new Set(intended.map((v) => v.target));
  const files = new Set(intended.map((v) => v.file));
  const describes = [...new Map(intended.filter((v) => v.titlePath.length > 1).map((v) => [`${v.file}\u0000${v.titlePath.slice(0, -1).join('\u0000')}`, v])).values()];
  if (describes.length > 0) {
    const set = variants.filter((v) => runnable(v) && targets.has(v.target) && describes.some((d) => v.file === d.file && startsWith(v.titlePath, d.titlePath.slice(0, -1))));
    out.push({ kind: 'describe', label: `the whole describe block(s) ${describes.map((d) => d.titlePath.slice(0, -1).join(' › ')).join(', ')}`, set });
  }
  out.push({ kind: 'files', label: `every test in ${[...files].join(', ')} on ${[...targets].join(', ')}`, set: variants.filter((v) => runnable(v) && files.has(v.file) && targets.has(v.target)) });
  const largest = <K>(key: (v: TestVariant) => K): [K, TestVariant[]] | undefined => {
    const groups = new Map<K, TestVariant[]>();
    for (const v of intended) groups.set(key(v), [...(groups.get(key(v)) ?? []), v]);
    if (groups.size < 2) return undefined;
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  };
  const byTarget = largest((v) => v.target);
  if (byTarget) out.push({ kind: 'target', label: `only the selected tests on ${byTarget[0]}`, set: byTarget[1] });
  const byFile = largest((v) => v.file);
  if (byFile) out.push({ kind: 'file', label: `only the selected tests in ${byFile[0]}`, set: byFile[1] });
  return out;
}

/** Up to 3 alternatives the planner runs exactly or batched, each re-checked by planning it. */
export async function alternatives(ctx: PlanContext, intended: readonly TestVariant[]): Promise<Alternative[]> {
  const want = new Set(intended.map((v) => v.id));
  const seen = new Set<string>([[...want].sort().join('\u0000')]);
  const found: Alternative[] = [];
  for (const c of candidates(ctx.variants, intended).slice(0, MAX_CANDIDATES)) {
    if (found.length >= MAX_ALTERNATIVES) break;
    const excluded = new Set(ctx.intent.exclude);
    const ids = c.set.map((v) => v.id).filter((id) => !excluded.has(id));
    const key = [...ids].sort().join('\u0000');
    if (ids.length === 0 || ids.length > MAX_ALTERNATIVE_SIZE || seen.has(key)) continue;
    seen.add(key);
    const { note: _ignored, ...quiet } = ctx;
    const plan = await planRun({ ...quiet, intent: { include: ids, exclude: [...ctx.intent.exclude] } }, EXACT);
    if (plan.kind !== 'exact' && plan.kind !== 'batched') continue;
    found.push({ kind: c.kind, label: c.label, variantIds: ids, tier: plan.kind, strategy: plan.strategy, adds: ids.filter((id) => !want.has(id)), drops: [...want].filter((id) => !ids.includes(id)) });
  }
  return found;
}
