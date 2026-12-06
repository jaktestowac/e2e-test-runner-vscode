// The evidence handler registry. Order matters (first match wins): screenshot before log keeps an image
// that a report calls a log in the screenshots. To add an evidence type, add a handler file and one line here.
// The list lives here, not in extension.ts, because the agent server and testApi locate evidence too.
import { logHandler } from './log.ts';
import type { EvidenceHandler } from './registry.ts';
import { screenshotHandler } from './screenshot.ts';
import { traceHandler } from './trace.ts';

export const defaultEvidenceHandlers: readonly EvidenceHandler[] = [traceHandler, screenshotHandler, logHandler];
