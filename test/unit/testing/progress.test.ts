import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestVariant } from '../../../src/model/types.ts';
import { LineSplitter, ResultDirWatcher, matchListLine, prefixIndex, variantForResultDir } from '../../../src/testing/progress.ts';

const mk = (id: string, target: string, file: string, titlePath: string[]): TestVariant => ({ id: `p|v:${id}`, frameworkId: id.padEnd(64, '0'), projectId: 'p', file, titlePath, target, agent: 'default', kind: 'test', tags: [], disposition: 'run', sessions: [] });
const variants = [
  mk('61ec727af7bebd70', 'wide', 'tests/outcomes.e2e.ts', ['fails on assertion']),
  mk('aaaaaaaaaaaaaaaa', 'narrow', 'tests/outcomes.e2e.ts', ['passes']),
  mk('bbbbbbbbbbbbbbbb', 'wide', 'tests/special.e2e.ts', ['price is']),
  mk('cccccccccccccccc', 'wide', 'tests/special.e2e.ts', ['price is $5 (approx.) [beta] *new*']),
  mk('dddddddddddddddd', 'wide', 'tests/structure.e2e.ts', ['checkout', 'pays']),
];

describe('progress signals', () => {
  test('result dir name maps to its variant by the 16-hex suffix', () => {
    const idx = prefixIndex(variants);
    assert.equal(variantForResultDir('outcomes-fails-on-assertion-61ec727af7bebd70', idx), variants[0]);
    assert.equal(variantForResultDir('something-else', idx), undefined);
  });

  test('list lines match on both badge styles; longest label wins; noise is ignored', () => {
    assert.equal(matchListLine('×  wide  tests/outcomes.e2e.ts > fails on assertion 5.48s', variants)?.variant, variants[0]);
    assert.deepEqual(matchListLine('✓ |narrow| tests/outcomes.e2e.ts > passes 2.69s', variants), { variant: variants[1], preview: 'passed' });
    assert.equal(matchListLine('✓ |wide| tests/special.e2e.ts > price is $5 (approx.) [beta] *new* 1ms', variants)?.variant, variants[3]);
    assert.equal(matchListLine('✓ |wide| tests/special.e2e.ts > price is 1ms', variants)?.variant, variants[2]);
    assert.equal(matchListLine('\x1b[32m✓\x1b[0m |wide| tests/structure.e2e.ts > checkout > pays 1ms', variants)?.variant, variants[4]);
    assert.equal(matchListLine('→ expect.toHaveText failed', variants), undefined);
    assert.equal(matchListLine('❯ |wide| tests/outcomes.e2e.ts (6 tests) 9.79s', variants), undefined);
  });

  test('line splitter keeps partial lines', () => {
    const s = new LineSplitter();
    assert.deepEqual(s.push('a\r\nb'), ['a']);
    assert.deepEqual(s.push('c\nd\n'), ['bc', 'd']);
  });

  test('watcher reports each new result dir once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-progress-'));
    try {
      const started: string[] = [];
      const w = new ResultDirWatcher(dir, prefixIndex(variants), (v) => started.push(v.titlePath.join()));
      w.poll();
      mkdirSync(join(dir, 'outcomes-fails-on-assertion-61ec727af7bebd70'));
      mkdirSync(join(dir, 'unrelated'));
      w.poll();
      w.poll();
      assert.deepEqual(started, ['fails on assertion']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
