// A minimal MCP server (ADR 0002 step 5): JSON-RPC 2.0 messages for initialize, ping, tools/list,
// tools/call, progress and cancellation, plus newline-delimited stdio framing. Hand-written because
// the official SDK bundled to 1.4 MB; the tests check it against the official SDK client.
import type { Readable, Writable } from 'node:stream';
import { validate, type JsonSchema } from './jsonSchema.ts';

/** Newest first. The newest version the client also speaks is chosen; otherwise ours. */
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

export interface ToolContext {
  signal: AbortSignal;
  /** Present when the client asked for progress (a progressToken in the request). */
  progress?: (message: string) => void;
}

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  /** Called with arguments already validated against inputSchema. */
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export interface ServerInfo {
  name: string;
  version: string;
  instructions: string;
}

type Id = string | number;
type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };

const isId = (v: unknown): v is Id => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

/** Message-level server: feed it parsed messages with handle(); it answers through send(). */
export class McpCore {
  private readonly info: ServerInfo;
  private readonly tools: ReadonlyMap<string, ToolDef>;
  private readonly send: (msg: object) => void;
  private readonly inFlight = new Map<Id, AbortController>();

  constructor(info: ServerInfo, tools: readonly ToolDef[], send: (msg: object) => void) {
    this.info = info;
    this.tools = new Map(tools.map((t) => [t.name, t]));
    this.send = send;
  }

  /** Aborts every running tool call (client gone). */
  close(): void {
    for (const c of this.inFlight.values()) c.abort();
    this.inFlight.clear();
  }

  handle(raw: unknown): void {
    if (Array.isArray(raw)) {
      for (const m of raw) this.handle(m);
      return;
    }
    const msg = record(raw) as Message;
    if (msg.jsonrpc !== '2.0') return this.error(isId(msg.id) ? msg.id : null, RPC.invalidRequest, 'not a JSON-RPC 2.0 message');
    if (typeof msg.method !== 'string') return; // a response to us: we send no requests, so ignore it
    const params = record(msg.params);
    if (msg.id === undefined) return this.notification(msg.method, params);
    if (!isId(msg.id)) return this.error(null, RPC.invalidRequest, 'invalid id');
    const id = msg.id;
    switch (msg.method) {
      case 'initialize':
        return this.result(id, this.initialize(params));
      case 'ping':
        return this.result(id, {});
      case 'tools/list':
        return this.result(id, {
          tools: [...this.tools.values()].map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: { title: t.title, ...t.annotations } } : {}) })),
        });
      case 'tools/call':
        return void this.call(id, params);
      default:
        return this.error(id, RPC.methodNotFound, `unknown method ${msg.method}`);
    }
  }

  private initialize(params: Record<string, unknown>): object {
    const asked = params['protocolVersion'];
    const version = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? (asked as string) : PROTOCOL_VERSIONS[0];
    return { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: this.info.name, version: this.info.version }, instructions: this.info.instructions };
  }

  private notification(method: string, params: Record<string, unknown>): void {
    if (method === 'notifications/cancelled' && isId(params['requestId'])) {
      const c = this.inFlight.get(params['requestId']);
      if (c) c.abort();
    }
    // notifications/initialized and others need no answer.
  }

  private async call(id: Id, params: Record<string, unknown>): Promise<void> {
    const name = params['name'];
    const tool = typeof name === 'string' ? this.tools.get(name) : undefined;
    if (!tool) return this.error(id, RPC.invalidParams, `unknown tool ${String(name)}`);
    const args = params['arguments'] === undefined ? {} : params['arguments'];
    const problem = validate(tool.inputSchema, args);
    if (problem) return this.result(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'BAD_INPUT', message: problem }) }], structuredContent: { error: { code: 'BAD_INPUT', message: problem } } });
    const controller = new AbortController();
    this.inFlight.set(id, controller);
    const token = record(params['_meta'])['progressToken'];
    let step = 0;
    const ctx: ToolContext = {
      signal: controller.signal,
      ...(isId(token) ? { progress: (message: string) => this.send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++step, message } }) } : {}),
    };
    try {
      const result = await tool.run(record(args), ctx);
      // A cancelled request gets no response (MCP cancellation).
      if (!controller.signal.aborted) this.result(id, result);
    } catch (e) {
      if (!controller.signal.aborted) this.result(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) }) }] });
    } finally {
      this.inFlight.delete(id);
    }
  }

  private result(id: Id, result: object): void {
    this.send({ jsonrpc: '2.0', id, result });
  }

  private error(id: Id | null, code: number, message: string): void {
    this.send({ jsonrpc: '2.0', id, error: { code, message } });
  }
}

/** Serves the core over newline-delimited JSON on the streams (MCP stdio transport). */
export function serveStdio(make: (send: (msg: object) => void) => McpCore, input: Readable, output: Writable, onClose: () => void): McpCore {
  const core = make((msg) => void output.write(`${JSON.stringify(msg)}\n`));
  let buffer = '';
  input.setEncoding('utf8');
  input.on('data', (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: RPC.parse, message: 'invalid JSON' } })}\n`);
        continue;
      }
      core.handle(parsed);
    }
  });
  input.on('end', () => {
    core.close();
    onClose();
  });
  return core;
}
