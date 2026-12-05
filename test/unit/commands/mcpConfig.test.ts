import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { claudeAddCommand, installServer, mcpJson } from '../../../src/commands/mcpConfig.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-mcpcfg-'));
after(() => rmSync(base, { recursive: true, force: true }));

test('installServer copies both files, then only when they change', () => {
  const dist = join(base, 'dist');
  const target = join(base, 'storage', 'mcp');
  mkdirSync(dist);
  writeFileSync(join(dist, 'mcp.mjs'), 'v1');
  writeFileSync(join(dist, 'interrupt-bridge.mjs'), 'bridge');
  assert.equal(installServer(dist, target), true);
  assert.equal(readFileSync(join(target, 'mcp.mjs'), 'utf8'), 'v1');
  assert.equal(installServer(dist, target), false);
  writeFileSync(join(dist, 'mcp.mjs'), 'v2');
  assert.equal(installServer(dist, target), true);
  assert.equal(readFileSync(join(target, 'mcp.mjs'), 'utf8'), 'v2');
});

const launch = { node: 'C:\\Program Files\\nodejs\\node.exe', server: 'C:\\Users\\k\\storage\\mcp\\mcp.mjs', root: 'E:\\work\\app' };

test('the claude command uses local scope and quotes paths for the shell', () => {
  assert.equal(
    claudeAddCommand(launch, 'win32'),
    "claude mcp add --scope local e2e-runner -- 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Users\\k\\storage\\mcp\\mcp.mjs' --root 'E:\\work\\app'",
  );
  assert.equal(claudeAddCommand({ node: '/usr/bin/node', server: '/s/mcp.mjs', root: '/w/app' }, 'linux'), 'claude mcp add --scope local e2e-runner -- /usr/bin/node /s/mcp.mjs --root /w/app');
});

test('the JSON form is a standard mcpServers entry', () => {
  assert.deepEqual(JSON.parse(mcpJson(launch)), { mcpServers: { 'e2e-runner': { command: launch.node, args: [launch.server, '--root', launch.root] } } });
});
