// The hand-written MCP server against the official SDK client (in-memory transport), with the agent
// tools on the real AdapterV026 and a fake e2e process. Checks the handshake, instructions, tool
// schemas, calls, argument validation, error codes, progress and cancellation.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AgentTools } from '../../../src/agent/runTools.ts';
import { readAgentSettings } from '../../../src/agent/settingsFile.ts';
import { serveStdio } from '../../../src/mcp/protocol.ts';
import { INSTRUCTIONS, createMcpCore } from '../../../src/mcp/server.ts';
import { AdapterV026 } from '../../../src/runner/adapters/v0_26/adapter.ts';
import { fakeE2e, makeProject, testNode } from '../agent/fakeE2e.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-mcp-'));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

async function connect(settings: Record<string, unknown> = {}) {
  const root = join(base, `p${n++}`);
  mkdirSync(root);
  makeProject(root, settings);
  const fake = fakeE2e();
  const tools = new AgentTools({ root, adapters: [new AdapterV026(fake.exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const core = createMcpCore(tools, '9.9.9', (m) => void serverSide.send(m as Parameters<typeof serverSide.send>[0]));
  serverSide.onmessage = (m) => core.handle(m);
  await serverSide.start();
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
  after(() => client.close());
  return { client, fake, root };
}

type Json = Record<string, any>;
const structured = (r: unknown): Json => (r as { structuredContent: Json }).structuredContent;

describe('MCP server (official SDK client)', () => {
  test('handshake: server info, tools capability and the usage instructions', async () => {
    const { client } = await connect();
    assert.deepEqual(client.getServerVersion(), { name: 'e2e-runner', version: '9.9.9' });
    assert.ok(client.getServerCapabilities()?.tools);
    assert.equal(client.getInstructions(), INSTRUCTIONS);
  });

  test('lists the fifteen tools with object input schemas and read-only hints', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'cancel_run',
      'compare_runs',
      'diagnose_project',
      'get_failure',
      'get_insights',
      'get_regressions',
      'get_run',
      'get_stats',
      'get_trace',
      'list_projects',
      'list_runs',
      'list_tests',
      'plan_run',
      'rerun_failed',
      'run_tests',
    ]);
    for (const t of tools) assert.equal(t.inputSchema.type, 'object', t.name);
    for (const name of ['list_tests', 'list_runs', 'get_trace', 'get_regressions', 'diagnose_project', 'get_stats']) assert.equal(tools.find((t) => t.name === name)!.annotations?.readOnlyHint, true, name);
    assert.equal(tools.find((t) => t.name === 'run_tests')!.annotations?.readOnlyHint, false);
  });

  test('list_runs shows an agent run; diagnose_project and get_stats answer; bad arguments are refused by the schema', async () => {
    const { client } = await connect();
    const page = structured(await client.callTool({ name: 'list_tests', arguments: { grep: 'passes', target: 'wide' } }));
    const projectId = page['items'][0].projectId as string;
    const run = structured(await client.callTool({ name: 'run_tests', arguments: { selection: { variantIds: [page['items'][0].variantId] } } }));
    const runs = structured(await client.callTool({ name: 'list_runs', arguments: { source: 'agent' } }));
    assert.deepEqual(runs['items'].map((r: Json) => r['runId']), [run['runs'][0].runId]);
    const d = structured(await client.callTool({ name: 'diagnose_project', arguments: { projectId } }));
    assert.equal(d['doctor'].ok, true);
    const s = structured(await client.callTool({ name: 'get_stats', arguments: { projectId, breakdowns: ['tag'] } }));
    assert.ok(s['projects'][0].byTag);
    const bad = await client.callTool({ name: 'get_trace', arguments: { runId: 'x', variantId: 'y', maxSteps: 0 } });
    assert.equal(bad.isError, true);
  });

  test('list_projects → list_tests → run_tests → get_failure over the protocol, with progress', async () => {
    const { client } = await connect();
    const projects = structured(await client.callTool({ name: 'list_projects', arguments: {} }));
    assert.equal(projects['projects'][0].status, 'ok');
    const page = structured(await client.callTool({ name: 'list_tests', arguments: { grep: 'fails on assertion', target: 'wide' } }));
    const id = page['items'][0].variantId as string;
    const progress: string[] = [];
    const run = structured(await client.callTool({ name: 'run_tests', arguments: { selection: { variantIds: [id] } } }, undefined, { onprogress: (p) => void progress.push(String(p.message)) }));
    assert.equal(run['runs'][0].summary.failed, 1);
    assert.ok(progress.some((m) => m.startsWith('failed fails on assertion')), progress.join(' | '));
    const failure = structured(await client.callTool({ name: 'get_failure', arguments: { runId: run['runs'][0].runId, variantId: id } }));
    assert.ok(failure['error'].message);
    assert.deepEqual(failure['rerun'], { selection: { variantIds: [id] } });
  });

  test('a refusal is a tool error with the code and the plan; no process starts', async () => {
    const { client, fake } = await connect({ 'e2eRunner.liveConfirmThreshold': 0 });
    const page = structured(await client.callTool({ name: 'list_tests', arguments: { grep: 'passes', target: 'wide' } }));
    const r = await client.callTool({ name: 'run_tests', arguments: { selection: { variantIds: [page['items'][0].variantId] }, profile: 'live' } });
    assert.equal(r.isError, true);
    assert.equal(structured(r)['error'].code, 'LIVE_CONFIRM_REQUIRED');
    assert.ok(structured(r)['error'].data.plan);
    assert.equal(fake.runs.length, 0);
  });

  test('arguments are validated against the schema before the service runs', async () => {
    const { client, fake } = await connect();
    const bad = [
      { name: 'run_tests', arguments: {} },
      { name: 'run_tests', arguments: { selection: { variantIds: [] } } },
      { name: 'run_tests', arguments: { selection: { variantIds: ['x'] }, profile: 'debug' } },
      { name: 'run_tests', arguments: { selection: { variantIds: ['x'] }, maxCostUsd: 0 } },
      { name: 'list_tests', arguments: { limit: 0 } },
      { name: 'list_tests', arguments: { surprise: true } },
      { name: 'get_failure', arguments: { runId: 'r' } },
    ];
    for (const call of bad) {
      const r = await client.callTool(call);
      assert.equal(r.isError, true, JSON.stringify(call));
      assert.equal(structured(r)['error'].code, 'BAD_INPUT', JSON.stringify(call));
    }
    assert.equal(fake.runs.length + fake.lists.length, 0);
  });

  test('an unknown tool is a JSON-RPC error', async () => {
    const { client } = await connect();
    await assert.rejects(client.callTool({ name: 'nope', arguments: {} }), /unknown tool nope/);
  });

  test('a client-side cancel stops the run', async () => {
    const { client, fake } = await connect();
    fake.runDelayMs = 10_000;
    const page = structured(await client.callTool({ name: 'list_tests', arguments: { grep: 'passes', target: 'wide' } }));
    const ac = new AbortController();
    const pending = client.callTool({ name: 'run_tests', arguments: { selection: { variantIds: [page['items'][0].variantId] } } }, undefined, { signal: ac.signal });
    while (fake.runs.length === 0) await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await assert.rejects(pending);
    // The server aborted the session: the stored run is cancelled, and nothing is left running.
    let stored: Json | undefined;
    for (let i = 0; i < 100 && !stored; i++) {
      const r = await client.callTool({ name: 'get_run', arguments: {} });
      if (!r.isError) stored = structured(r);
      else await new Promise((res) => setTimeout(res, 20));
    }
    assert.equal(stored?.['status'], 'cancelled');
  });
});

describe('stdio framing', () => {
  test('one JSON message per line; bad JSON gets a parse error; end of input closes', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let closed = false;
    const lines: Json[] = [];
    output.on('data', (c: Buffer) => {
      for (const l of c.toString('utf8').split('\n')) if (l.trim()) lines.push(JSON.parse(l));
    });
    const root = join(base, `p${n++}`);
    mkdirSync(root);
    makeProject(root);
    const tools = new AgentTools({ root, adapters: [new AdapterV026(fakeE2e().exec, {})], settings: readAgentSettings(root), bridgePath: '', nodeResolvers: testNode });
    serveStdio((send) => createMcpCore(tools, '1', send), input, output, () => (closed = true));
    input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}\n{not json}\n');
    input.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n{"jsonrpc":"2.0","id":3,"method":"nope"}\n');
    input.end();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(lines[0]!['result'].protocolVersion, '2024-11-05', 'an older client version is accepted');
    assert.equal(lines[1]!['error'].code, -32700);
    assert.deepEqual(lines[2], { jsonrpc: '2.0', id: 2, result: {} });
    assert.equal(lines[3]!['error'].code, -32601);
    assert.equal(closed, true);
  });
});
