import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COMMANDS, DISPLAY_NAME, NAMESPACE } from '../../src/identity.ts';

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
