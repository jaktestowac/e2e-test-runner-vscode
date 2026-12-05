// Evidence lookup on a real-shaped results tree in a temp dir (layout from e2e 0.26.1 runs).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { hasEvidence, locateEvidence, ownedPath } from '../../../src/artifacts/evidence.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-evidence-'));
after(() => rmSync(root, { recursive: true, force: true }));
const out = join(root, '.e2e', 'vscode-runs', 'r1');
const results = join(out, 'results');
const failed = '61ec727af7bebd70' + '0'.repeat(48);
const passed = 'aaaaaaaaaaaaaaaa' + '1'.repeat(48);
const failedDir = join(results, 'outcomes-fails-on-assertion-61ec727af7bebd70');
mkdirSync(join(failedDir, 'attempt-1', 'screenshots'), { recursive: true });
writeFileSync(join(failedDir, 'trace.md'), '# ✗ fails on assertion');
writeFileSync(join(failedDir, 'attempt-1', 'screen-at-failure.txt'), 'h1');
writeFileSync(join(failedDir, 'attempt-1', 'screenshots', '001-failure.png'), 'png');
const passedDir = join(results, 'outcomes-passes-aaaaaaaaaaaaaaaa');
mkdirSync(passedDir, { recursive: true });
writeFileSync(join(passedDir, 'trace.md'), '# ✓ passes');

const artifacts = [
  { kind: 'log', mediaType: 'text/plain', path: join(failedDir, 'attempt-1', 'screen-at-failure.txt') },
  { kind: 'screenshot', mediaType: 'image/png', path: join(failedDir, 'attempt-1', 'screenshots', '001-failure.png') },
];

describe('locateEvidence', () => {
  test('finds trace, screenshot and log for a failed test via report artifact paths', () => {
    const e = locateEvidence('r1', out, failed, artifacts);
    assert.equal(e.testDir, failedDir);
    assert.equal(e.trace, join(failedDir, 'trace.md'));
    assert.deepEqual(e.screenshots, [artifacts[1]!.path]);
    assert.deepEqual(e.logs, [artifacts[0]!.path]);
    assert.ok(hasEvidence(e));
  });

  test('falls back to the result-id suffix when the report lists no artifacts', () => {
    const e = locateEvidence('r1', out, passed, []);
    assert.equal(e.trace, join(passedDir, 'trace.md'));
  });

  test('no directory, no evidence — and no crash when the run folder was deleted', () => {
    assert.equal(hasEvidence(locateEvidence('r1', out, 'f'.repeat(64), [])), false);
    assert.equal(hasEvidence(locateEvidence('gone', join(root, 'missing'), failed, artifacts)), false);
  });

  test('paths outside the results dir are ignored', () => {
    const outside = join(root, 'secret.txt');
    writeFileSync(outside, 'x');
    const e = locateEvidence('r1', out, failed, [{ kind: 'log', path: outside }, { kind: 'screenshot', path: join(results, '..', '..', 'x.png') }]);
    assert.deepEqual(e.logs, []);
    assert.deepEqual(e.screenshots, []);
  });

  test('symlinks are never followed out of the results dir', (t) => {
    const link = join(results, 'evil-bbbbbbbbbbbbbbbb');
    try {
      symlinkSync(root, link, 'junction');
    } catch {
      t.skip('symlinks not permitted here');
      return;
    }
    assert.equal(ownedPath(results, link), false);
    assert.equal(locateEvidence('r1', out, 'b'.repeat(16) + '2'.repeat(48), []).trace, undefined);
  });
});
