import { getScreenshot } from '../../agent/screenshot.ts';
import type { GetScreenshotInput, ScreenshotInfo, ScreenshotResult } from '../../agent/types.ts';
import { int, object, str } from '../jsonSchema.ts';
import { READ_ONLY, defineTool, outputOf } from '../tool.ts';
import { arr, i, s } from './parts.ts';

export default defineTool<GetScreenshotInput, ScreenshotResult, ScreenshotInfo>({
  name: 'get_screenshot',
  title: 'Get a screenshot',
  description: "One screenshot of a variant result as an image (PNG/JPEG/WebP/GIF up to 1 MB; larger ones come back as a path only), with its path, size and the list of the variant's other screenshots. Default: the last one, usually taken at the failure.",
  input: object({ runId: str(), variantId: str(), index: int(0, undefined, '0-based index into screenshots (default: the last)') }, ['runId', 'variantId']),
  output: outputOf<ScreenshotInfo>()({ runId: s, variantId: s, index: i, path: s, name: s, sizeBytes: i, screenshots: arr(s), notInline: s }, ['runId', 'variantId', 'index', 'path', 'name', 'sizeBytes', 'screenshots']),
  annotations: READ_ONLY,
  run: (a, _ctx, env) => getScreenshot(env.tools, a),
  // The image block (when sent inline) comes first; the details are the structured content.
  present: (r) => ({ structured: r.info, content: r.image ? [{ type: 'image', data: r.image.data, mimeType: r.image.mimeType }] : [] }),
});
