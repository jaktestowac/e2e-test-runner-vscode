// One filter rule for variants (VSF-031): list_tests and the `{ projectId, tags?, grep? }` selection
// form use the same predicate, so "run what list_tests showed" always means the same variants.
// No vscode imports.
import type { TestVariant } from '../model/types.ts';

export interface VariantFilter {
  file?: string | undefined;
  target?: string | undefined;
  agent?: string | undefined;
  /** A variant must carry every listed tag. */
  tags?: string[] | undefined;
  /** Case-insensitive substring of the title path (joined with spaces). */
  grep?: string | undefined;
}

export function variantFilter(f: VariantFilter): (v: TestVariant) => boolean {
  const grep = f.grep?.toLowerCase();
  return (v) =>
    (f.file === undefined || v.file === f.file) &&
    (f.target === undefined || v.target === f.target) &&
    (f.agent === undefined || v.agent === f.agent) &&
    (!f.tags || f.tags.every((t) => v.tags.includes(t))) &&
    (grep === undefined || v.titlePath.join(' ').toLowerCase().includes(grep));
}
