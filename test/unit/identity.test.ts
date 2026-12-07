import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COMMANDS, DISPLAY_NAME, NAMESPACE } from '../../src/identity.ts';
import { fileNodeId, projectId, suiteNodeId, variantId } from '../../src/model/ids.ts';

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

test('display name matches the manifest', () => {
  assert.equal(manifest.displayName, DISPLAY_NAME);
});

test('every contributed command and setting uses the namespace', () => {
  for (const c of manifest.contributes.commands) assert.ok(c.command.startsWith(`${NAMESPACE}.`), c.command);
  for (const key of Object.keys(manifest.contributes.configuration.properties)) assert.ok(key.startsWith(`${NAMESPACE}.`), key);
});

test('every command in identity.ts is contributed, and vice versa', () => {
  const contributed = manifest.contributes.commands.map((c: { command: string }) => c.command).sort();
  assert.deepEqual(Object.values(COMMANDS).sort(), contributed);
});

test('the inline refresh icon matches project rows only (VS Code passes the item id as testId)', () => {
  const entry = manifest.contributes.menus['testing/item/context'].find((m: { command: string; group: string }) => m.command === COMMANDS.refreshItem && m.group === 'inline');
  const source = /testId =~ \/(.+)\/$/.exec(entry.when)?.[1];
  assert.ok(source, entry.when);
  const rows = new RegExp(source);
  // Names with the characters most likely to break the shape: "|", ":", spaces.
  const project = projectId('C:\\ws\\a|b c', 'C:\\ws\\a|b c\\e2e.config.ts');
  assert.equal(rows.test(project), true);
  assert.equal(rows.test(projectId('/ws/a', '/ws/a/e2e.config.ts')), true);
  assert.equal(rows.test(fileNodeId(project, 'tests/a.e2e.ts')), false);
  assert.equal(rows.test(suiteNodeId(project, 'tests/a.e2e.ts', ['group'])), false);
  assert.equal(rows.test(variantId(project, 'abc')), false);
});
