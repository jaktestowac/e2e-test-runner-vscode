// get_screenshot (VSF-025) over the agent core: pick one screenshot of a variant result and read it with
// src/artifacts/readImage.ts (inside the run folder only, ≤ 1 MB inline, otherwise the path).
import { basename } from 'node:path';
import { IMAGE_CAP_BYTES, readImage } from '../artifacts/readImage.ts';
import { runDir } from '../artifacts/runPaths.ts';
import type { AgentCore } from './core.ts';
import { AgentError, type GetScreenshotInput, type ScreenshotInfo, type ScreenshotResult } from './types.ts';

/** Screenshots above this are not sent inline (ADR 0002 decision 7 exception). */
export const SCREENSHOT_CAP_BYTES = IMAGE_CAP_BYTES;

export async function getScreenshot(core: AgentCore, input: GetScreenshotInput): Promise<ScreenshotResult> {
  const { info, r, evidence } = await core.variantResult(input.runId, input.variantId);
  const shots = evidence.screenshots;
  if (shots.length === 0) throw new AgentError('NO_SCREENSHOT', `${r.label} has no screenshots in run ${input.runId}`, { variantId: input.variantId });
  const index = input.index ?? shots.length - 1;
  if (!Number.isInteger(index) || index < 0 || index >= shots.length) throw new AgentError('BAD_INPUT', `index must be 0..${shots.length - 1}`);
  const path = shots[index]!;
  const read = readImage(runDir(info.rootPath, r.folder), path, SCREENSHOT_CAP_BYTES);
  if (read.kind === 'outside') throw new AgentError('NO_SCREENSHOT', 'the screenshot is outside the run folder or a symlink; it is not read', { path });
  if (read.kind === 'error') throw new AgentError('NO_SCREENSHOT', `the screenshot could not be read: ${read.message}`, { path });
  const base: ScreenshotInfo = { runId: input.runId, variantId: input.variantId, index, path, name: basename(path), sizeBytes: read.sizeBytes, screenshots: shots };
  if (read.kind === 'path-only') return { info: { ...base, notInline: read.reason } };
  return { info: base, image: { data: read.data, mimeType: read.mimeType } };
}
