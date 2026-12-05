import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { projectId } from '../../../src/model/ids.ts';
import { canonical, findConfigFiles, scanFolders } from '../../../src/projects/scan.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-scan-'));
after(() => rmSync(root, { recursive: true, force: true }));
const touch = (...parts: string[]): string => {
  const path = join(root, ...parts);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '');
  return path;
};

const rootConfig = touch('e2e.config.ts');
const appConfig = touch('apps', 'shop', 'e2e.config.mjs');
touch('node_modules', 'pkg', 'e2e.config.ts');
touch('.e2e', 'vscode-runs', 'e2e.config.ts');
touch('apps', 'shop', 'notes.e2e.config.ts');

test('findConfigFiles finds configs and skips excluded folders', () => {
  assert.deepEqual(findConfigFiles(root).sort(), [appConfig, rootConfig].sort());
});

test('scanFolders gives the same ids and labels as the extension registry', async () => {
  const r = await scanFolders([{ path: root, name: 'ws', configPaths: [] }], (f) => findConfigFiles(f.path));
  const byLabel = new Map(r.projects.map((p) => [p.info.label, p]));
  assert.deepEqual([...byLabel.keys()].sort(), ['apps/shop / e2e.config.mjs', 'e2e.config.ts']);
  const shop = byLabel.get('apps/shop / e2e.config.mjs')!;
  assert.equal(shop.info.id, projectId(canonical(join(root, 'apps', 'shop')), canonical(appConfig)));
  assert.equal(shop.folderPath, root);
});

test('explicit configPaths skip the search and resolve relative to the folder', async () => {
  let searched = false;
  const r = await scanFolders([{ path: root, name: 'ws', configPaths: ['apps/shop/e2e.config.mjs'] }], () => {
    searched = true;
    return [];
  });
  assert.equal(searched, false);
  assert.deepEqual(r.projects.map((p) => p.info.configPath), [appConfig]);
});

test('multi-root labels start with the folder name', async () => {
  const r = await scanFolders(
    [
      { path: root, name: 'a', configPaths: ['e2e.config.ts'] },
      { path: join(root, 'apps'), name: 'b', configPaths: ['shop/e2e.config.mjs'] },
    ],
    () => [],
  );
  assert.deepEqual(r.projects.map((p) => p.info.label), ['a / e2e.config.ts', 'b / shop / e2e.config.mjs']);
});
