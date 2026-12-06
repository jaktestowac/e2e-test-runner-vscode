// EvidenceHandler extension point (PRD §9.6, D13). No vscode imports: a handler decides how an artifact
// is classified and offered; opening goes through an EvidenceOpenHost that the vscode glue provides.
// Registries are ordered: the first handler whose canHandle answers true wins, and a handler that throws
// counts as declining and is logged, never as a match (same rule as resolveNode).
import { errorMessage } from '../../model/errorMessage.ts';
import type { ArtifactRef } from '../../model/results.ts';

/** Where a handled path lands in `Evidence` (the MCP / testApi shape). */
export type EvidenceBucket = 'trace' | 'screenshots' | 'logs' | 'other';

/** What a handler may ask the editor to do; implemented in the vscode layer. */
export interface EvidenceOpenHost {
  openFile(path: string): Promise<void>;
  openTrace(path: string): Promise<void>;
}

/**
 * One evidence type. Bucket `trace` is reserved for the trace.md that evidence.ts finds in the test
 * directory (passed as a synthetic `{ kind: 'trace' }` artifact): trace handlers are never asked about
 * report artifacts. A custom registry without a trace handler puts trace.md in `other`, not offered.
 */
export interface EvidenceHandler {
  readonly id: string;
  readonly bucket: EvidenceBucket;
  /** Shown in Open Test Evidence as `$(icon) Noun — <test>`. Without it the artifact is not offered. */
  readonly pick?: { readonly icon: string; readonly noun: string };
  canHandle(artifact: ArtifactRef): boolean;
  open(path: string, host: EvidenceOpenHost): Promise<void>;
}

/** A located artifact and the handler that claimed it (none: fallback bucket `other`, not offered). */
export interface EvidenceItem {
  path: string;
  handler?: EvidenceHandler;
  /** The handler's position in the registry; orders the picks. */
  rank: number;
}

/** First handler (in registry order) that accepts the artifact; `skip` leaves handlers out without changing ranks. */
export function classify(handlers: readonly EvidenceHandler[], artifact: ArtifactRef, log?: (msg: string) => void, skip?: (h: EvidenceHandler) => boolean): { handler: EvidenceHandler; rank: number } | undefined {
  for (const [rank, handler] of handlers.entries()) {
    if (skip?.(handler)) continue;
    try {
      if (handler.canHandle(artifact)) return { handler, rank };
    } catch (e) {
      log?.(`evidence handler "${handler.id}" failed: ${errorMessage(e)}`);
    }
  }
  return undefined;
}

export interface EvidencePick {
  label: string;
  description: string;
  path: string;
  handler: EvidenceHandler;
}

const basename = (p: string): string => p.split(/[\\/]/).pop() ?? '';

/** Open Test Evidence entries for one test, in registry order (stable within a handler). */
export function evidencePicks(items: readonly EvidenceItem[], testLabel: string, runId: string): EvidencePick[] {
  return items
    .filter((i): i is EvidenceItem & { handler: EvidenceHandler & { pick: NonNullable<EvidenceHandler['pick']> } } => i.handler?.pick !== undefined)
    .map((i, order) => ({ i, order }))
    .sort((a, b) => a.i.rank - b.i.rank || a.order - b.order)
    .map(({ i }) => ({
      label: `$(${i.handler.pick.icon}) ${i.handler.pick.noun} — ${testLabel}`,
      description: i.handler.bucket === 'trace' ? `run ${runId}` : basename(i.path),
      path: i.path,
      handler: i.handler,
    }));
}
