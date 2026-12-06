// Selection planner (PRD FR-04, D4). Ordered SelectionStrategy tiers (PRD §9.6); every candidate
// is verified with a preflight listing, and the framework decides dependency expansion.
//   exact (whole project → whole files → exact tests) → independent batches → disclosed widening.
// Never runs more than intended without the user's explicit approval.
import type { TestVariant, VariantId } from '../model/types.ts';
import { exactTitleGrep, isSafeSelection, selectionLength, type Selection } from '../model/selection.ts';

export interface RunIntent {
  include: readonly VariantId[];
  exclude: readonly VariantId[];
}

export type Preflight = (selection: Selection) => Promise<readonly TestVariant[]>;

export interface PlanContext {
  /** All variants of the project from the latest listing. */
  variants: readonly TestVariant[];
  intent: RunIntent;
  preflight: Preflight;
  maxCommandLength?: number;
  /** Told why each strategy declined (VSF-042 `why`); never changes the plan. */
  note?: (strategy: string, reason: string) => void;
}

export interface Invocation {
  selection: Selection;
  /** Variants the preflight says this invocation runs (intended + dependencies). */
  variants: VariantId[];
}

export type Plan =
  | { kind: 'exact' | 'batched'; strategy: string; invocations: Invocation[]; dependencies: VariantId[] }
  | { kind: 'widened'; strategy: string; invocations: Invocation[]; dependencies: VariantId[]; extra: VariantId[]; excludedDependencies: VariantId[] }
  | { kind: 'empty'; reason: string }
  | { kind: 'blocked'; reason: string };

export interface SelectionStrategy {
  readonly id: string;
  plan(ctx: Resolved): Promise<Plan | undefined>;
}

/** Context after intent expansion. */
export interface Resolved extends PlanContext {
  byId: Map<VariantId, TestVariant>;
  intended: TestVariant[];
  intendedIds: Set<VariantId>;
  excluded: Set<VariantId>;
  allTargets: string[];
}

// ---------- verification ----------

interface Check {
  ok: boolean;
  /** Everything the selection would run. */
  ran: TestVariant[];
  dependencies: TestVariant[];
  extra: TestVariant[];
  missing: TestVariant[];
  excludedDependencies: TestVariant[];
  /** Why the selection could not even be checked. */
  problem?: string;
}

const label = (v: TestVariant): string => `${v.titlePath.join(' › ')} [${v.agent === 'default' ? v.target : `${v.target} · ${v.agent}`}]`;
const some = (vs: readonly TestVariant[]): string => `${vs.slice(0, 3).map(label).join(', ')}${vs.length > 3 ? ` and ${vs.length - 3} more` : ''}`;

/** Why a checked selection is not exact, in one line. */
function whyNot(c: Check, others = 'unselected test(s)'): string {
  if (c.problem) return c.problem;
  const parts: string[] = [];
  if (c.extra.length > 0) parts.push(`it would also run ${c.extra.length} ${others}: ${some(c.extra)}`);
  if (c.missing.length > 0) parts.push(`it would miss ${c.missing.length} selected test(s): ${some(c.missing)}`);
  if (c.excludedDependencies.length > 0) parts.push(`it needs excluded setup or serial tests: ${some(c.excludedDependencies)}`);
  return parts.join('; ') || 'not exact';
}

function isDependency(v: TestVariant, selected: readonly TestVariant[]): boolean {
  if (v.kind === 'setup') return v.sessions.some((s) => selected.some((t) => t.target === v.target && t.session === s));
  return v.serialId !== undefined && selected.some((t) => t.serialId === v.serialId && t.target === v.target);
}

async function verify(ctx: Resolved, selection: Selection, intended: readonly TestVariant[]): Promise<Check> {
  const unusable = (problem: string): Check => ({ ok: false, ran: [], dependencies: [], extra: [], missing: [...intended], excludedDependencies: [], problem });
  const max = ctx.maxCommandLength ?? 24_000;
  if (selectionLength(selection) > max) return unusable(`the command would be longer than ${max} characters`);
  // A file or target starting with "-" would be read by the CLI as an option; never pass one.
  if (!isSafeSelection(selection)) return unusable('a file or target name starts with "-"');
  let listed: readonly TestVariant[];
  try {
    listed = await ctx.preflight(selection);
  } catch (e) {
    return unusable(`the preflight listing failed: ${e instanceof Error ? e.message : typeof e === 'string' ? e : 'unknown error'}`);
  }
  const ran = listed.filter((v) => v.disposition !== 'filtered').map((v) => ctx.byId.get(v.id) ?? v);
  const ranIds = new Set(ran.map((v) => v.id));
  const intendedIds = new Set(intended.map((v) => v.id));
  const others = ran.filter((v) => !intendedIds.has(v.id));
  const dependencies = others.filter((v) => isDependency(v, intended));
  const extra = others.filter((v) => !isDependency(v, intended));
  const missing = intended.filter((v) => !ranIds.has(v.id));
  const excludedDependencies = dependencies.filter((v) => ctx.excluded.has(v.id));
  return { ok: extra.length === 0 && missing.length === 0 && excludedDependencies.length === 0, ran, dependencies, extra, missing, excludedDependencies };
}

const ids = (vs: readonly TestVariant[]): VariantId[] => vs.map((v) => v.id);
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

function targetsFor(ctx: Resolved, vs: readonly TestVariant[]): string[] | undefined {
  const ts = uniq(vs.map((v) => v.target)).sort();
  return ts.length === ctx.allTargets.length ? undefined : ts;
}

function fineSelection(ctx: Resolved, vs: readonly TestVariant[]): Selection {
  const files = uniq(vs.map((v) => (v.source && v.source.file === v.file ? `${v.file}:${v.source.line + 1}` : v.file)));
  const s: Selection = { files, greps: uniq(vs.map((v) => exactTitleGrep(v.titlePath))) };
  const t = targetsFor(ctx, vs);
  if (t) s.targets = t;
  return s;
}

async function single(ctx: Resolved, strategy: string, selection: Selection): Promise<Plan | undefined> {
  const check = await verify(ctx, selection, ctx.intended);
  if (!check.ok) {
    ctx.note?.(strategy, whyNot(check));
    return undefined;
  }
  return { kind: 'exact', strategy, invocations: [{ selection, variants: ids(check.ran) }], dependencies: ids(check.dependencies) };
}

// ---------- strategies ----------

export const wholeProject: SelectionStrategy = {
  id: 'whole-project',
  async plan(ctx) {
    const all = ctx.variants.filter((v) => v.disposition !== 'filtered' && v.kind === 'test');
    if (!all.every((v) => ctx.intendedIds.has(v.id))) {
      ctx.note?.(this.id, 'the selection is not every test of the project');
      return undefined;
    }
    return single(ctx, this.id, { files: [], greps: [] });
  },
};

export const wholeFiles: SelectionStrategy = {
  id: 'whole-files',
  async plan(ctx) {
    const files = uniq(ctx.intended.map((v) => v.file));
    const targets = targetsFor(ctx, ctx.intended);
    const covered = ctx.variants.filter((v) => v.kind === 'test' && files.includes(v.file) && (!targets || targets.includes(v.target)));
    const unselected = covered.filter((v) => !ctx.intendedIds.has(v.id));
    if (unselected.length > 0) {
      ctx.note?.(this.id, `the selected files also hold ${unselected.length} unselected test(s): ${some(unselected)}`);
      return undefined;
    }
    const s: Selection = { files, greps: [] };
    if (targets) s.targets = targets;
    return single(ctx, this.id, s);
  },
};

export const exactTests: SelectionStrategy = {
  id: 'exact-tests',
  plan: (ctx) => single(ctx, 'exact-tests', fineSelection(ctx, ctx.intended)),
};

/** Splits into groups and verifies each; groups must not share a setup or serial group. */
async function batches(ctx: Resolved, strategy: string, groups: TestVariant[][], oneGroupReason: string): Promise<Plan | undefined> {
  if (groups.length < 2) {
    ctx.note?.(strategy, oneGroupReason);
    return undefined;
  }
  const invocations: Invocation[] = [];
  const deps: TestVariant[] = [];
  const shared = new Set<VariantId>();
  for (const group of groups) {
    const selection = fineSelection(ctx, group);
    const check = await verify(ctx, selection, group);
    if (!check.ok) {
      // Measured against this batch: the "other" tests may be selected for another batch.
      ctx.note?.(strategy, `the batch ${some(group)}: ${whyNot(check, 'test(s) outside this batch')}`);
      return undefined;
    }
    for (const d of check.dependencies) {
      if (shared.has(d.id)) {
        // setup or serial group would run twice
        ctx.note?.(strategy, `${label(d)} would run in two batches`);
        return undefined;
      }
      shared.add(d.id);
    }
    deps.push(...check.dependencies);
    invocations.push({ selection, variants: ids(check.ran) });
  }
  return { kind: 'batched', strategy, invocations, dependencies: ids(deps) };
}

export const batchByTarget: SelectionStrategy = {
  id: 'batch-by-target',
  plan(ctx) {
    const groups = new Map<string, TestVariant[]>();
    for (const v of ctx.intended) groups.set(v.target, [...(groups.get(v.target) ?? []), v]);
    return batches(ctx, this.id, [...groups.values()], 'all selected tests are on one target');
  },
};

export const batchByTest: SelectionStrategy = {
  id: 'batch-by-test',
  plan(ctx) {
    if (ctx.intended.length > 50) {
      ctx.note?.(this.id, `${ctx.intended.length} tests would need ${ctx.intended.length} invocations (the limit is 50)`);
      return Promise.resolve(undefined); // too many processes; widen instead
    }
    return batches(ctx, this.id, ctx.intended.map((v) => [v]), 'only one test is selected');
  },
};

export const disclosedWidening: SelectionStrategy = {
  id: 'disclosed-widening',
  async plan(ctx) {
    for (const selection of [fineSelection(ctx, ctx.intended), { files: uniq(ctx.intended.map((v) => v.file)), greps: [] }]) {
      const check = await verify(ctx, selection, ctx.intended);
      if (check.missing.length > 0) continue;
      return {
        kind: 'widened',
        strategy: this.id,
        invocations: [{ selection, variants: ids(check.ran) }],
        dependencies: ids(check.dependencies),
        extra: ids(check.extra),
        excludedDependencies: ids(check.excludedDependencies),
      };
    }
    return { kind: 'blocked', reason: 'No e2e command can run the selected tests; try selecting the whole file.' };
  },
};

export const DEFAULT_STRATEGIES: readonly SelectionStrategy[] = [wholeProject, wholeFiles, exactTests, batchByTarget, batchByTest, disclosedWidening];

export async function planRun(ctx: PlanContext, strategies: readonly SelectionStrategy[] = DEFAULT_STRATEGIES): Promise<Plan> {
  const byId = new Map(ctx.variants.map((v) => [v.id, v]));
  const excluded = new Set(ctx.intent.exclude);
  const intended = uniq(ctx.intent.include)
    .filter((id) => !excluded.has(id))
    .map((id) => byId.get(id))
    .filter((v): v is TestVariant => v !== undefined && v.disposition !== 'filtered');
  if (intended.length === 0) return { kind: 'empty', reason: 'Nothing to run: the selection is empty after exclusions.' };
  if (intended.every((v) => v.kind === 'setup')) return { kind: 'blocked', reason: 'Setup tests run only for the tests that need them; select a test that uses the session.' };
  // Setups selected alongside tests are run by the framework when needed; plan for the tests.
  const tests = intended.filter((v) => v.kind === 'test');
  const resolved: Resolved = {
    ...ctx,
    byId,
    intended: tests,
    intendedIds: new Set(tests.map((v) => v.id)),
    excluded,
    allTargets: uniq(ctx.variants.map((v) => v.target)).sort(),
  };
  for (const s of strategies) {
    const plan = await s.plan(resolved);
    if (plan) return plan;
  }
  return { kind: 'blocked', reason: 'No selection strategy produced a plan.' };
}
