// Plain-text logs listed in the report (e.g. attempt-<n>/screen-at-failure.txt).
import type { EvidenceHandler } from './registry.ts';

export const logHandler: EvidenceHandler = {
  id: 'log',
  bucket: 'logs',
  pick: { icon: 'output', noun: 'Log' },
  canHandle: (a) => a.kind === 'log' || a.mediaType === 'text/plain',
  open: (path, host) => host.openFile(path),
};
