import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { findHtmlReport, withHtmlReports } from '../../../src/artifacts/htmlReport.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-htmlreport-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const project = (): string => {
  const root = join(base, `p${n++}`);
  mkdirSync(join(root, '.e2e'), { recursive: true });
  return root;
};
const write = (root: string, name: string, mtimeSec: number): string => {
  const p = join(root, '.e2e', name);
  writeFileSync(p, '<html></html>');
  utimesSync(p, mtimeSec, mtimeSec);
  return p;
};

describe('findHtmlReport', () => {
  test('no .e2e folder or no report → undefined', () => {
    assert.equal(findHtmlReport(join(base, 'missing')), undefined);
    const root = project();
    writeFileSync(join(root, '.e2e', 'report.json'), '{}');
    assert.equal(findHtmlReport(root), undefined);
  });

  test('finds index.html and report.html', () => {
    const a = project();
    const index = write(a, 'index.html', 1_000);
    assert.equal(findHtmlReport(a)?.path, index);
    const b = project();
    const report = write(b, 'report.html', 1_000);
    assert.equal(findHtmlReport(b)?.path, report);
  });

  test('both present → the newer one wins, in either order', () => {
    const a = project();
    write(a, 'index.html', 1_000);
    const newer = write(a, 'report.html', 2_000);
    assert.equal(findHtmlReport(a)?.path, newer);
    const b = project();
    const newerB = write(b, 'index.html', 3_000);
    write(b, 'report.html', 2_000);
    assert.equal(findHtmlReport(b)?.path, newerB);
    assert.equal(findHtmlReport(b)?.mtimeMs, 3_000_000);
  });

  test('a folder with a report name is not a report', () => {
    const a = project();
    mkdirSync(join(a, '.e2e', 'index.html'));
    assert.equal(findHtmlReport(a), undefined);
  });

  test('.e2e as a junction or directory link out of the project is not followed (runs on Windows without rights)', () => {
    const target = join(base, 'linked-target');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'index.html'), '<html></html>');
    const root = join(base, `p${n++}`);
    mkdirSync(root, { recursive: true });
    symlinkSync(target, join(root, '.e2e'), 'junction');
    assert.equal(findHtmlReport(root), undefined);
  });

  test('withHtmlReports keeps only roots with a report, in order, with the report attached', () => {
    const a = project();
    const b = project();
    const c = project();
    const pa = write(a, 'index.html', 1_000);
    const pc = write(c, 'report.html', 1_000);
    const out = withHtmlReports([
      { rootPath: a, label: 'a' },
      { rootPath: b, label: 'b' },
      { rootPath: c, label: 'c' },
    ]);
    assert.deepEqual(
      out.map((r) => [r.label, r.report.path]),
      [
        ['a', pa],
        ['c', pc],
      ],
    );
    assert.deepEqual(withHtmlReports([{ rootPath: b }]), []);
  });

  test('a symbolic link is not followed', (t) => {
    const a = project();
    const outside = join(base, 'outside.html');
    writeFileSync(outside, '<html></html>');
    try {
      symlinkSync(outside, join(a, '.e2e', 'index.html'), 'file');
    } catch {
      t.skip('symbolic links need extra rights on this machine');
      return;
    }
    assert.equal(findHtmlReport(a), undefined);
  });
});
