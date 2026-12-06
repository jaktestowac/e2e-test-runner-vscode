// get_test_details (VSF-036): everything about one variant in one place — where it is declared, why it
// does (not) run, its serial group and sessions, the setups it needs or the tests it serves (the
// panel's rule, src/model/setups.ts), and its last stored result. No vscode imports.
import { variantBelongsTo } from '../model/ids.ts';
import type { Verdict } from '../model/results.ts';
import { latestResults } from '../history/ledger.ts';
import { serialMates, setupConsumers, setupsFor } from '../model/setups.ts';
import type { ProjectId, VariantId } from '../model/types.ts';
import { agentBackedMap, variantRef, type AgentCore } from './core.ts';
import { AgentError, type VariantRef } from './types.ts';

export interface TestDetailsInput {
  variantId: VariantId;
}

export interface TestDetails extends VariantRef {
  projectId: ProjectId;
  titlePath: string[];
  target: string;
  agent: string;
  kind: 'test' | 'setup';
  tags: string[];
  disposition: 'run' | 'skip' | 'filtered';
  /** Why the variant is skipped or filtered (as e2e reports it). */
  reason?: string;
  serialGroup?: string;
  /** The other tests of its serial group on this target: running this test runs them too. */
  serialMates: VariantRef[];
  /** Session this test consumes. */
  consumesSession?: string;
  /** Sessions this setup produces. */
  producesSessions: string[];
  /** For a test: the setups that produce its session. */
  needsSetups: VariantRef[];
  /** For a setup: the tests that consume one of its sessions. */
  usedBy: VariantRef[];
  agentBacked: boolean | 'unknown';
  lastVerdict?: Verdict;
  lastRunId?: string;
}

export async function getTestDetails(core: AgentCore, input: TestDetailsInput): Promise<TestDetails> {
  const info = (await core.projects()).find((p) => variantBelongsTo(input.variantId, p.id));
  const unknown = (): AgentError => new AgentError('UNKNOWN_VARIANT', `no listed test with id ${input.variantId}; call list_tests (the test may have been renamed or moved)`, { variantId: input.variantId });
  if (!info) throw unknown();
  const variants = await core.listedVariants(info.id);
  const v = variants.find((x) => x.id === input.variantId);
  if (!v) throw unknown();
  const runs = core.runs(info);
  // Verdict and run id from one pick, the CodeLens rule (a cancelled run's interrupted result does not count).
  const last = latestResults(runs).get(v.id);
  return {
    ...variantRef(v),
    projectId: info.id,
    titlePath: [...v.titlePath],
    target: v.target,
    agent: v.agent,
    kind: v.kind,
    tags: [...v.tags],
    disposition: v.disposition,
    ...(v.reason ? { reason: v.reason } : {}),
    ...(v.serialId ? { serialGroup: v.serialId } : {}),
    serialMates: serialMates(v, variants).map(variantRef),
    ...(v.session ? { consumesSession: v.session } : {}),
    producesSessions: [...v.sessions],
    needsSetups: v.kind === 'test' ? setupsFor(v, variants).map(variantRef) : [],
    usedBy: v.kind === 'setup' ? setupConsumers(v, variants).map(variantRef) : [],
    agentBacked: agentBackedMap(runs).get(v.id) ?? 'unknown',
    ...(last ? { lastVerdict: last.result.verdict, lastRunId: last.run.id } : {}),
  };
}
