// Synthetic listings for performance checks: clones the real captured pairs into N unique variants.
import { readFileSync } from 'node:fs';

export function syntheticListing(n: number): string {
  const base = JSON.parse(readFileSync(new URL('../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8')).pairs as Record<string, unknown>[];
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const p = structuredClone(base[i % base.length]!) as Record<string, unknown> & { titlePath: string[]; title: string };
    const copy = Math.floor(i / base.length);
    p['id'] = i.toString(16).padStart(64, '0');
    p['file'] = `tests/area-${copy % 20}/${String(p['file']).split('/').pop()}`;
    p.titlePath = [...p.titlePath.slice(0, -1), `${p.titlePath.at(-1)} #${copy}`];
    p.title = p.titlePath.at(-1)!;
    pairs.push(p);
  }
  return JSON.stringify({ pairs });
}
