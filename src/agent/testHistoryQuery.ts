// get_test_history (VSF-030) over the agent core: the project from the id, the variant's stored results
// with aggregates per profile (src/history/testHistory.ts), and the listing check for a never-run id.
import { testHistory } from '../history/testHistory.ts';
import { variantBelongsTo } from '../model/ids.ts';
import type { TestVariant } from '../model/types.ts';
import { variantRef, type AgentCore } from './core.ts';
import { AgentError, type TestHistoryInput, type TestHistoryResult } from './types.ts';

const MAX_HISTORY = 50;

/**
 * One variant's stored results, newest first, with aggregates per profile. A variant with no stored
 * result returns an empty history when it is still in the listing; an id in neither is UNKNOWN_VARIANT.
 */
export async function getTestHistory(core: AgentCore, input: TestHistoryInput): Promise<TestHistoryResult> {
  const limit = Math.max(1, Math.min(MAX_HISTORY, Math.floor(input.limit ?? 20)));
  const info = (await core.projects()).find((p) => variantBelongsTo(input.variantId, p.id));
  const unknown = (): AgentError => new AgentError('UNKNOWN_VARIANT', `no stored result and no listed test with id ${input.variantId}`, { variantId: input.variantId });
  if (!info) throw unknown();
  const runs = core.runs(info);
  const { entries, byProfile, total } = testHistory(runs, input.variantId, limit, input.profile);
  const notes: string[] = [];
  let label = runs.findLast((r) => r.results[input.variantId])?.results[input.variantId]?.label;
  if (entries.length === 0 && total > 0) notes.push(`no stored result with profile ${input.profile}; ${total} with other profiles`);
  // The listing is checked only when nothing at all is stored for the id (a deleted test with history is known).
  if (total === 0) {
    let listed: TestVariant | undefined;
    try {
      listed = (await core.listedVariants(info.id)).find((v) => v.id === input.variantId);
    } catch (e) {
      if (!(e instanceof AgentError)) throw e;
      notes.push(`the listing could not be checked (${e.code}); the history is empty`);
    }
    if (!listed && notes.length === 0) throw unknown();
    if (listed) label = variantRef(listed).label;
    notes.push('no stored result yet');
  }
  return { variantId: input.variantId, projectId: info.id, ...(label ? { label } : {}), entries, byProfile, notes };
}
