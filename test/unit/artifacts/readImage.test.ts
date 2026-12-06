// Evidence images for agents (VSF-025, moved to src/artifacts/readImage.ts in VSF-043): inside the run
// folder only, inline up to the cap, otherwise path only with the reason.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readImage } from '../../../src/artifacts/readImage.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-img-'));
after(() => rmSync(base, { recursive: true, force: true }));
const dir = join(base, 'run');
mkdirSync(dir);
const png = Buffer.from('89504e470d0a1a0a', 'hex');

test('an image inside the folder comes back as base64 with its type', () => {
  writeFileSync(join(dir, 'a.png'), png);
  assert.deepEqual(readImage(dir, join(dir, 'a.png')), { kind: 'image', sizeBytes: png.length, data: png.toString('base64'), mimeType: 'image/png' });
  writeFileSync(join(dir, 'b.JPG'), png);
  assert.equal((readImage(dir, join(dir, 'b.JPG')) as { mimeType: string }).mimeType, 'image/jpeg');
});

test('above the cap or not an image type: path only, with the reason', () => {
  writeFileSync(join(dir, 'big.png'), Buffer.alloc(11));
  assert.deepEqual(readImage(dir, join(dir, 'big.png'), 10), { kind: 'path-only', sizeBytes: 11, reason: 'larger than 10 bytes; open the path with your own tools' });
  writeFileSync(join(dir, 'c.bmp'), png);
  assert.equal(readImage(dir, join(dir, 'c.bmp')).kind, 'path-only');
});

test('outside the folder or missing: never read', () => {
  writeFileSync(join(base, 'secret.png'), png);
  assert.deepEqual(readImage(dir, join(base, 'secret.png')), { kind: 'outside' });
  assert.deepEqual(readImage(dir, join(dir, '..', 'secret.png')), { kind: 'outside' });
  assert.deepEqual(readImage(dir, join(dir, 'missing.png')), { kind: 'outside' }, 'a missing file fails the containment check first');
});
