// Human-readable usage lines (PRD FR-14). Cost that e2e did not report is "unknown", never 0.
import { modelNames } from '../model/modelUsage.ts';
import type { RunUsage, TestUsage } from '../model/results.ts';

const n = (x: number): string => x.toLocaleString('en-US');
const usd = (x: number): string => `$${x < 0.01 ? x.toFixed(4) : x.toFixed(2)}`;

/** "$0.0123" / "$1.50"; undefined is "unknown" (FR-14: never 0). */
export const formatUsd = (x: number | undefined): string => (x === undefined ? 'unknown' : usd(x));

export function formatRunUsage(u: RunUsage | undefined): string {
  if (!u || (u.modelCalls === 0 && !u.modelTokens && u.costUsd === undefined)) return `Model usage: no model calls${u?.models.length ? ` · ${modelNames(u.models)}` : ''}.`;
  const bound = u.upperBound ? '≤' : '';
  const parts = [`${n(u.modelCalls)} model call(s)`, `${bound}${n(u.inputTokens)} in / ${bound}${n(u.outputTokens)} out tokens`];
  if (u.modelTokens !== undefined) parts.push(`run total ${n(u.modelTokens)} tokens`);
  if (u.modelCachedTokens !== undefined) parts.push(`${n(u.modelCachedTokens)} cached`);
  parts.push(u.costUsd !== undefined ? `estimated cost ${usd(u.costUsd)}` : 'cost unknown');
  if (u.models.length) parts.push(modelNames(u.models));
  return `Model usage: ${parts.join(' · ')}${u.incomplete ? ' (some usage fields were missing)' : ''}.`;
}

export function formatTestUsage(u: TestUsage): string {
  const bound = u.upperBound ? '≤' : '';
  const parts = [
    `${u.agentSteps} agent step(s): ${u.replayedSteps} replayed, ${u.liveSteps} live`,
    `${n(u.modelCalls)} model call(s)`,
    `${bound}${n(u.inputTokens)} in / ${bound}${n(u.outputTokens)} out tokens`,
  ];
  if (u.cacheReadTokens || u.cacheWriteTokens) parts.push(`prompt cache ${n(u.cacheReadTokens)} read / ${n(u.cacheWriteTokens)} written`);
  parts.push(u.costUsd !== undefined ? `estimated ${usd(u.costUsd)}` : 'cost unknown');
  if (u.models.length) parts.push(modelNames(u.models));
  return `usage: ${parts.join(' · ')}${u.incomplete ? ' (incomplete)' : ''}`;
}
