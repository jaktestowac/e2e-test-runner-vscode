import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { chooseRoot, projectRoots, type ProjectRoot, type RootPickItem } from '../../../src/projects/projectRoots.ts';

/** A fake quick pick: records what it was shown and returns the item at `choose` (or undefined). */
function fakePick(choose: number | undefined) {
  const shown: { items: RootPickItem<ProjectRoot>[]; title: string }[] = [];
  const show = async (items: RootPickItem<ProjectRoot>[], o: { title: string }) => (shown.push({ items, title: o.title }), choose === undefined ? undefined : items[choose]);
  return { shown, show };
}

describe('chooseRoot', () => {
  const a = { rootPath: '/ws/a', label: 'ws/a' };
  const b = { rootPath: '/ws/b', label: 'ws/b' };

  test('no roots → undefined, one root → that root, and no pick is shown', async () => {
    const f = fakePick(0);
    assert.equal(await chooseRoot([], 't', f.show), undefined);
    assert.equal(await chooseRoot([a], 't', f.show), a);
    assert.equal(f.shown.length, 0);
  });

  test('several roots → one pick with label, root path and detail; the chosen root is returned', async () => {
    const f = fakePick(1);
    const got = await chooseRoot([a, b], 'title', f.show, (r) => (r === b ? 'e2e 0.26.1' : undefined));
    assert.equal(got, b);
    assert.equal(f.shown.length, 1);
    assert.equal(f.shown[0]!.title, 'title');
    assert.deepEqual(
      f.shown[0]!.items.map(({ label, description, detail }) => ({ label, description, detail })),
      [
        { label: 'ws/a', description: '/ws/a', detail: undefined },
        { label: 'ws/b', description: '/ws/b', detail: 'e2e 0.26.1' },
      ],
    );
  });

  test('pick cancelled → undefined', async () => {
    assert.equal(await chooseRoot([a, b], 't', fakePick(undefined).show), undefined);
  });
});

const ws = join('/', 'ws');
const app = join(ws, 'app');

describe('projectRoots', () => {
  test('empty → empty', () => {
    assert.deepEqual(projectRoots([]), []);
  });

  test('several configs in one folder are one root', () => {
    const roots = projectRoots([
      { rootPath: app, folderName: 'app', folderPath: app },
      { rootPath: app, folderName: 'app', folderPath: app },
    ]);
    assert.deepEqual(roots, [{ rootPath: app, label: 'app' }]);
  });

  test('a subfolder root is labelled folder/sub, with forward slashes', () => {
    const roots = projectRoots([{ rootPath: join(ws, 'packages', 'web'), folderName: 'ws', folderPath: ws }]);
    assert.deepEqual(roots, [{ rootPath: join(ws, 'packages', 'web'), label: 'ws/packages/web' }]);
  });

  test('roots are sorted by label; distinct roots stay distinct', () => {
    const roots = projectRoots([
      { rootPath: join(ws, 'b'), folderName: 'ws', folderPath: ws },
      { rootPath: join(ws, 'a'), folderName: 'ws', folderPath: ws },
    ]);
    assert.deepEqual(
      roots.map((r) => r.label),
      ['ws/a', 'ws/b'],
    );
  });

  test('a root outside its folder (configPaths on another drive or above) is labelled by its own name', () => {
    const roots = projectRoots([{ rootPath: join('/', 'other', 'proj'), folderName: 'ws', folderPath: ws }]);
    assert.deepEqual(roots, [{ rootPath: join('/', 'other', 'proj'), label: 'proj' }]);
  });

  test('Windows: roots differing only in case are one root', { skip: process.platform !== 'win32' }, () => {
    const roots = projectRoots([
      { rootPath: 'C:\\ws\\App', folderName: 'ws', folderPath: 'C:\\ws' },
      { rootPath: 'c:\\WS\\app', folderName: 'ws', folderPath: 'C:\\ws' },
    ]);
    assert.equal(roots.length, 1);
  });
});
