// A minimal MCP server (ADR 0002 step 5): JSON-RPC 2.0 messages for initialize, ping, tools/list,
// tools/call, progress and cancellation, plus newline-delimited stdio framing. Hand-written because
// the official SDK bundled to 1.4 MB; the tests check it against the official SDK client.
import type { Readable, Writable } from 'node:stream';
import { validate, type JsonSchema } from './jsonSchema.ts';

/** Newest first. The newest version the client also speaks is chosen; otherwise ours. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export interface ToolContext {
  signal: AbortSignal;
  /**
   * Present when the client asked for progress (a progressToken in the request). `at` gives the
   * progress value and total; the value sent never decreases. Without `at` it counts notifications.
   */
  progress?: (message: string, at?: { progress: number; total?: number }) => void;
}

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  /** Shape of structuredContent on success (VSF-026). */
  outputSchema?: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  /** Called with arguments already validated against inputSchema. */
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** Resources (VSF-027): read-only views of stored data, addressed by URI. */
export interface ResourceProvider {
  list(cursor: string | undefined): Promise<{ resources: { uri: string; name: string; title?: string; description?: string; mimeType: string }[]; nextCursor?: string }>;
  templates: readonly { uriTemplate: string; name: string; title?: string; description?: string; mimeType: string }[];
  /** Throws ResourceNotFound for an unknown or unreadable URI. */
  read(uri: string): Promise<{ uri: string; mimeType: string; text: string }>;
}

export class ResourceNotFound extends Error {}

/** Prompts (VSF-027). */
export interface PromptProvider {
  list(): { name: string; title?: string; description?: string; arguments?: { name: string; description?: string; required?: boolean }[] }[];
  /** Throws InvalidParams for an unknown prompt or a missing required argument. */
  get(name: string, args: Record<string, string>): { description?: string; messages: { role: 'user' | 'assistant'; content: { type: 'text'; text: string } }[] };
}

/** A request parameter is wrong (JSON-RPC -32602): an unknown prompt, a missing argument, a bad cursor. */
export class InvalidParams extends Error {}

export interface ServerExtras {
  resources?: ResourceProvider;
  prompts?: PromptProvider;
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

export const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603, resourceNotFound: -32002 } as const;

/** MCP log levels (RFC 5424 order), lowest first. */
export const LOG_LEVELS = ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Message-level server: feed it parsed messages with handle(); it answers through send(). */
export class McpCore {
  private readonly info: ServerInfo;
  private readonly tools: ReadonlyMap<string, ToolDef>;
  private readonly send: (msg: object) => void;
  private readonly inFlight = new Map<Id, AbortController>();
  /** Index into LOG_LEVELS set by logging/setLevel; no log messages are sent before that. */
  private minLevel: number | undefined;
  /** The protocol version negotiated in initialize. */
  protocolVersion: string | undefined;
  private closed = false;

  private readonly extras: ServerExtras;

  constructor(info: ServerInfo, tools: readonly ToolDef[], send: (msg: object) => void, extras: ServerExtras = {}) {
    this.extras = extras;
    this.info = info;
    this.tools = new Map(tools.map((t) => [t.name, t]));
    this.send = send;
  }

  /** Sends a server log line as notifications/message when the client asked for this level or lower. */
  log(level: LogLevel, message: string): void {
    // After close the client is gone; writing would hit a closed pipe while runs are being stopped.
    if (this.closed || this.minLevel === undefined || LOG_LEVELS.indexOf(level) < this.minLevel) return;
    this.send({ jsonrpc: '2.0', method: 'notifications/message', params: { level, logger: this.info.name, data: message } });
  }

  /** Aborts every running tool call (client gone). */
  close(): void {
    this.closed = true;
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
          tools: [...this.tools.values()].map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
            ...(t.annotations ? { annotations: { title: t.title, ...t.annotations } } : {}),
          })),
        });
      case 'logging/setLevel': {
        const level = LOG_LEVELS.indexOf(params['level'] as LogLevel);
        if (level < 0) return this.error(id, RPC.invalidParams, `level must be one of ${LOG_LEVELS.join(', ')}`);
        this.minLevel = level;
        return this.result(id, {});
      }
      case 'resources/list':
      case 'resources/templates/list':
      case 'resources/read':
        return void this.resources(id, msg.method, params);
      case 'prompts/list':
      case 'prompts/get':
        return this.prompts(id, msg.method, params);
      case 'tools/call':
        return void this.call(id, params);
      default:
        return this.error(id, RPC.methodNotFound, `unknown method ${msg.method}`);
    }
  }

  private initialize(params: Record<string, unknown>): object {
    const asked = params['protocolVersion'];
    const version = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? (asked as string) : PROTOCOL_VERSIONS[0];
    this.protocolVersion = version;
    const capabilities = {
      tools: { listChanged: false },
      logging: {},
      ...(this.extras.resources ? { resources: { subscribe: false, listChanged: false } } : {}),
      ...(this.extras.prompts ? { prompts: { listChanged: false } } : {}),
    };
    return { protocolVersion: version, capabilities, serverInfo: { name: this.info.name, version: this.info.version }, instructions: this.info.instructions };
  }

  private async resources(id: Id, method: string, params: Record<string, unknown>): Promise<void> {
    const r = this.extras.resources;
    if (!r) return this.error(id, RPC.methodNotFound, `unknown method ${method}`);
    try {
      if (method === 'resources/templates/list') return this.result(id, { resourceTemplates: r.templates });
      if (method === 'resources/list') {
        const cursor = params['cursor'];
        return this.result(id, await r.list(typeof cursor === 'string' ? cursor : undefined));
      }
      const uri = params['uri'];
      if (typeof uri !== 'string') return this.error(id, RPC.invalidParams, 'uri is required');
      this.result(id, { contents: [await r.read(uri)] });
    } catch (e) {
      if (e instanceof ResourceNotFound) return this.error(id, RPC.resourceNotFound, e.message);
      if (e instanceof InvalidParams) return this.error(id, RPC.invalidParams, e.message);
      this.error(id, RPC.internal, e instanceof Error ? e.message : String(e));
    }
  }

  private prompts(id: Id, method: string, params: Record<string, unknown>): void {
    const p = this.extras.prompts;
    if (!p) return this.error(id, RPC.methodNotFound, `unknown method ${method}`);
    if (method === 'prompts/list') return this.result(id, { prompts: p.list() });
    const name = params['name'];
    // Arguments are strings in MCP; a number or boolean a client sends anyway is taken as its text.
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(record(params['arguments']))) if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') args[k] = String(v);
    try {
      if (typeof name !== 'string') throw new InvalidParams('name is required');
      this.result(id, p.get(name, args));
    } catch (e) {
      this.error(id, e instanceof InvalidParams ? RPC.invalidParams : RPC.internal, e instanceof Error ? e.message : String(e));
    }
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
    // Errors carry their JSON as text only: a client validates structuredContent against outputSchema.
    if (problem) return this.result(id, { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'BAD_INPUT', message: problem }) }] });
    const controller = new AbortController();
    this.inFlight.set(id, controller);
    const token = record(params['_meta'])['progressToken'];
    let last = 0;
    const progress = (message: string, at?: { progress: number; total?: number }): void => {
      last = at ? Math.max(last, at.progress) : last + 1;
      const total = at?.total !== undefined && at.total >= last ? { total: at.total } : {};
      this.send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: last, ...total, message } });
    };
    const ctx: ToolContext = { signal: controller.signal, ...(isId(token) ? { progress } : {}) };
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
  // A client that closed its end makes writes fail (EPIPE); that must not kill the server before it
  // has stopped its runs.
  output.on('error', () => {});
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
