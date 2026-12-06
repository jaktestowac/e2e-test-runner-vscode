// Failure location (VSF-040): the failing step's place from the report (Linux capture), the declaration
// when e2e gives none (Windows capture), helper files, places outside the project, source lines.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { failureLocation } from '../../../src/agent/failureLocation.ts';
import type { NormalizedResult } from '../../../src/model/results.ts';
import { parseReport } from '../../../src/runner/adapters/v0_26/reportContract.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-location-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'tests', 'helpers'), { recursive: true });
writeFileSync(join(root, 'tests', 'a.e2e.ts'), Array.from({ length: 20 }, (_, i) => `// a line ${i + 1}`).join('\n'));
writeFileSync(join(root, 'tests', 'helpers', 'login.ts'), 'export async function login() {\n  await page.click("#go");\n  expect(x).toBe(1);\n}\n');

const failed = (extra: Partial<NormalizedResult>): NormalizedResult => ({ frameworkId: 'f', verdict: 'failed', attempts: [], artifacts: [], declaredAt: { file: 'tests/a.e2e.ts', line: 10, column: 1 }, ...extra });

test('the failing step in the test file, with source lines centred on it', () => {
  const v = failureLocation(root, failed({ failedAt: { file: 'tests/a.e2e.ts', line: 12, column: 39 } }), 'tests/a.e2e.ts', 5);
  assert.deepEqual(v.location, { file: 'tests/a.e2e.ts', line: 12, column: 39, inTest: true, from: 'step' });
  assert.deepEqual(v.declaration, { file: 'tests/a.e2e.ts', line: 10 });
  assert.deepEqual(v.sourceLines!.map((l) => `${l.n}${l.at ? '*' : ''}`), ['10', '11', '12*', '13', '14']);
  assert.equal(v.sourceLines![2]!.text, '// a line 12');
  assert.deepEqual(v.notes, []);
  // Clamped at the end of the file and to 30 lines.
  const end = failureLocation(root, failed({ failedAt: { file: 'tests/a.e2e.ts', line: 20 } }), undefined, 99);
  assert.deepEqual([end.sourceLines!.length, end.sourceLines![0]!.n, end.sourceLines!.at(-1)!.n], [20, 1, 20]);
});

test('no step source (Windows 0.26.1): the declaration, said so', () => {
  const v = failureLocation(root, failed({}), 'tests/a.e2e.ts');
  assert.deepEqual(v.location, { file: 'tests/a.e2e.ts', line: 10, column: 1, inTest: true, from: 'declaration' });
  assert.match(v.notes.join(), /no source for the failing step/);
});

test('a helper file: inTest false, no call site (e2e gives no stack)', () => {
  const v = failureLocation(root, failed({ failedAt: { file: 'tests/helpers/login.ts', line: 3 } }), 'tests/a.e2e.ts', 3);
  assert.deepEqual([v.location!.file, v.location!.inTest], ['tests/helpers/login.ts', false]);
  assert.match(v.notes.join(), /helper file/);
  assert.equal(v.sourceLines!.find((l) => l.at)!.text, '  expect(x).toBe(1);');
});

test('places outside the project are never shown or read', () => {
  for (const file of ['../secret.ts', 'C:/Windows/win.ini', '/etc/passwd']) {
    const v = failureLocation(root, failed({ failedAt: { file, line: 1 } }), 'tests/a.e2e.ts', 3);
    assert.equal(v.location!.from, 'declaration', file);
    assert.match(v.notes.join(), /outside the project/, file);
  }
  const none = failureLocation(root, failed({ declaredAt: { file: '../x.ts', line: 1 } }), undefined);
  assert.deepEqual([none.location, none.declaration], [undefined, undefined]);
  assert.match(none.notes.join(), /no place/);
});

test('a missing source file is a note; a passing result has no location', () => {
  const v = failureLocation(root, failed({ failedAt: { file: 'tests/gone.e2e.ts', line: 2 } }), 'tests/gone.e2e.ts', 3);
  assert.equal(v.sourceLines, undefined);
  assert.match(v.notes.join(), /was not read/);
  const ok = failureLocation(root, { ...failed({ failedAt: { file: 'tests/a.e2e.ts', line: 2 } }), verdict: 'passed' }, undefined, 3);
  assert.deepEqual([ok.location, ok.notes], [undefined, []]);
});

test('from the Linux capture: each failing result gets the place e2e blames', () => {
  const raw = readFileSync(new URL('../../fixtures/contracts/0.26.1/run-report-linux.json', import.meta.url), 'utf8');
  const titles = new Map<string, string>((JSON.parse(raw).run.results as { id: string; titlePath: string[] }[]).map((r) => [r.id, r.titlePath.join(' > ')]));
  const results = parseReport(raw, root).results;
  const at = (title: string) => {
    const r = results.find((x) => titles.get(x.frameworkId) === title)!;
    const v = failureLocation(root, r, 'tests/outcomes.e2e.ts');
    return [v.location!.line, v.location!.from, v.declaration!.line];
  };
  assert.deepEqual(at('fails on assertion'), [12, 'step', 10], 'the failed assertion step');
  assert.deepEqual(at('is flaky'), [30, 'step', 25], "the deciding attempt's error.source (no failed step source)");
  assert.deepEqual(at('times out'), [19, 'declaration', 19], 'no step and no error source: the declaration');
});

test('non-source files are not read back; a stale line is said; CR-only files split; one note per cause', () => {
  writeFileSync(join(root, '.env'), 'SECRET=1\n');
  const env = failureLocation(root, failed({ failedAt: { file: '.env', line: 1 } }), 'tests/a.e2e.ts', 5);
  assert.equal(env.sourceLines, undefined);
  assert.match(env.notes.join(), /only \.js\/\.ts source files/);
  const stale = failureLocation(root, failed({ failedAt: { file: 'tests/a.e2e.ts', line: 40 } }), 'tests/a.e2e.ts', 3);
  assert.match(stale.notes.join(), /has 20 lines now; it changed since the run/);
  writeFileSync(join(root, 'tests', 'cr.ts'), 'one\rtwo\rthree');
  const cr = failureLocation(root, failed({ failedAt: { file: 'tests/cr.ts', line: 2 } }), 'tests/cr.ts', 1);
  assert.deepEqual(cr.sourceLines, [{ n: 2, text: 'two', at: true }]);
  const outside = failureLocation(root, failed({ failedAt: { file: '../x.ts', line: 1 } }), 'tests/a.e2e.ts');
  assert.equal(outside.notes.length, 1, outside.notes.join(' | '));
  assert.match(outside.notes[0]!, /outside the project/);
});

test('inTest compares paths with either separator', () => {
  const { declaredAt: _drop, ...noDeclaration } = failed({ failedAt: { file: 'tests/a.e2e.ts', line: 2 } });
  const v = failureLocation(root, noDeclaration, 'tests\\a.e2e.ts');
  assert.equal(v.location!.inTest, true);
});
