// Screenshots listed in the report (attempt-<n>/screenshots). Any image media type counts, whatever its kind.
import type { EvidenceHandler } from './registry.ts';

export const screenshotHandler: EvidenceHandler = {
  id: 'screenshot',
  bucket: 'screenshots',
  pick: { icon: 'file-media', noun: 'Screenshot' },
  canHandle: (a) => a.kind === 'screenshot' || a.mediaType?.startsWith('image/') === true,
  open: (path, host) => host.openFile(path),
};
