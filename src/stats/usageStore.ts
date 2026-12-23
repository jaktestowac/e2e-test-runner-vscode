// Model usage for the settings panel (FR-15 "Model usage", FR-14 rules). No vscode imports.
// Fed with the same parsed RunUsage/TestUsage as the run summary — no second parser. Missing cost is
// unknown, never 0; once a run with model calls has unknown cost, the session total is unknown too.
import { mergeModels } from '../model/modelUsage.ts';
import type { RunUsage, TestUsage } from '../model/results.ts';

export interface TestCost {
  variantId: string;
  label: string;
  modelCalls: number;
  tokens: number;
  costUsd?: number;
}

export interface ProjectUsage {
  at: string;
  usage: RunUsage;
  /** Replayed vs live agent steps across the run. */
  replayedSteps: number;
  liveSteps: number;
  /** Most expensive tests of the last run (by cost, else tokens), at most 5. */
  topTests: TestCost[];
}

export interface SessionUsage {
  runs: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** Absent when any counted run with model calls had unknown cost. */
  costUsd?: number;
  upperBound: boolean;
}

/** Sums the usage of several invocations of one run (batched plans). Cost only if every part has it. */
export function combineRunUsage(parts: readonly RunUsage[]): RunUsage {
  const sum = (f: (u: RunUsage) => number | undefined): number | undefined => (parts.some((p) => f(p) !== undefined) ? parts.reduce((n, p) => n + (f(p) ?? 0), 0) : undefined);
  const out: RunUsage = {
    modelCalls: parts.reduce((n, p) => n + p.modelCalls, 0),
    inputTokens: parts.reduce((n, p) => n + p.inputTokens, 0),
    outputTokens: parts.reduce((n, p) => n + p.outputTokens, 0),
    upperBound: parts.some((p) => p.upperBound),
    incomplete: parts.some((p) => p.incomplete),
    models: mergeModels(parts.map((p) => p.models)),
  };
  const modelTokens = sum((p) => p.modelTokens);
  if (modelTokens !== undefined) out.modelTokens = modelTokens;
  const cached = sum((p) => p.modelCachedTokens);
  if (cached !== undefined) out.modelCachedTokens = cached;
  if (parts.length > 0 && parts.every((p) => p.costUsd !== undefined)) out.costUsd = parts.reduce((n, p) => n + p.costUsd!, 0);
  return out;
}

const emptySession = (): SessionUsage => ({ runs: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0, upperBound: false });

export class UsageStore {
  private readonly last = new Map<string, ProjectUsage>();
  private session: SessionUsage = emptySession();

  record(projectId: string, at: string, usage: RunUsage, tests: readonly { variantId: string; label: string; usage: TestUsage }[]): void {
    const topTests = tests
      .map(({ variantId, label, usage: u }): TestCost => ({ variantId, label, modelCalls: u.modelCalls, tokens: u.inputTokens + u.outputTokens, ...(u.costUsd !== undefined ? { costUsd: u.costUsd } : {}) }))
      .filter((t) => t.modelCalls > 0 || t.tokens > 0)
      .sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.tokens - a.tokens)
      .slice(0, 5);
    this.last.set(projectId, {
      at,
      usage,
      replayedSteps: tests.reduce((n, t) => n + t.usage.replayedSteps, 0),
      liveSteps: tests.reduce((n, t) => n + t.usage.liveSteps, 0),
      topTests,
    });
    const s = this.session;
    s.runs++;
    s.modelCalls += usage.modelCalls;
    s.inputTokens += usage.inputTokens;
    s.outputTokens += usage.outputTokens;
    s.cachedTokens += usage.modelCachedTokens ?? 0;
    s.upperBound ||= usage.upperBound;
    const hadCalls = usage.modelCalls > 0 || (usage.modelTokens ?? 0) > 0;
    if (usage.costUsd !== undefined && s.costUsd !== undefined) s.costUsd += usage.costUsd;
    else if (hadCalls) delete s.costUsd;
  }

  lastFor(projectId: string): ProjectUsage | undefined {
    return this.last.get(projectId);
  }

  sessionTotal(): SessionUsage {
    return { ...this.session };
  }

  resetSession(): void {
    this.session = emptySession();
  }
}
