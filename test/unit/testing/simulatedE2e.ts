// The fixture listing and a preflight that simulates e2e 0.26 selection semantics as measured in
// SPIKE-02 (positionals, any-of --grep on joined title path, --target, setups pulled in for sessions,
// serial groups run whole, NO_TESTS when no test remains). Shared by the planner tests.
import { readFileSync } from 'node:fs';
import type { TestVariant } from '../../../src/model/types.ts';
import type { Selection } from '../../../src/model/selection.ts';
import { parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';

export const variants = parseListOutput(readFileSync(new URL('../../fixtures/contracts/0.26.1/list.json', import.meta.url), 'utf8'), 'p');

export const v = (title: string, target = 'wide'): TestVariant => {
  const found = variants.find((x) => x.titlePath.join(' > ') === title && x.target === target);
  if (!found) throw new Error(`no variant ${target}:${title}`);
  return found;
};

export function simulate(selection: Selection): TestVariant[] {
  const pos = selection.files.map((f) => {
    const m = /^(.+):([1-9]\d*)$/.exec(f);
    return m ? { file: m[1]!, line: Number(m[2]) } : { file: f, line: undefined };
  });
  const greps = selection.greps.map((g) => new RegExp(g));
  let picked = variants.filter(
    (x) =>
      x.kind === 'test' &&
      (pos.length === 0 || pos.some((p) => p.file === x.file && (p.line === undefined || x.source?.line === p.line - 1))) &&
      (greps.length === 0 || greps.some((g) => g.test(x.titlePath.join(' ')))) &&
      (!selection.targets || selection.targets.includes(x.target)),
  );
  // serial groups run whole (after filters), per target
  const serial = variants.filter((x) => x.serialId && picked.some((p) => p.serialId === x.serialId && p.target === x.target));
  picked = [...new Set([...picked, ...serial])];
  if (picked.length === 0) throw new Error('NO_TESTS');
  const setups = variants.filter((x) => x.kind === 'setup' && x.sessions.some((s) => picked.some((p) => p.session === s && p.target === x.target)));
  return [...picked, ...setups];
}
