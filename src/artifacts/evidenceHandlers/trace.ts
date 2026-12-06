// e2e's trace.md. It is not in the report's artifacts: evidence.ts finds it in the test directory and
// passes it here as a synthetic { kind: 'trace' } artifact.
import type { EvidenceHandler } from './registry.ts';

export const traceHandler: EvidenceHandler = {
  id: 'trace',
  bucket: 'trace',
  pick: { icon: 'book', noun: 'Trace' },
  canHandle: (a) => a.kind === 'trace',
  open: (path, host) => host.openTrace(path),
};
