// One MCP tool as one module (VSF-043): name, description, input schema, output schema and handler in
// one `defineTool` call; `src/mcp/tools/index.ts` lists them. The output schema is typed against the
// tool's result (`outputOf<Result>`), so a property that is not a field of the result, or a required
// key that is optional, fails the typecheck. No vscode imports.
import type { AgentTools } from '../agent/runTools.ts';
import { AgentError } from '../agent/types.ts';
import type { JsonSchema } from './jsonSchema.ts';
import type { ToolContent, ToolContext, ToolDef, ToolResult } from './protocol.ts';

/** What the MCP layer knows about itself (get_server_status). */
export interface ServerSelf {
  name: string;
  version: string;
  protocolVersion?: string | undefined;
}

/** What a tool handler gets besides its arguments. */
export interface ToolEnv {
  tools: AgentTools;
  self: () => ServerSelf;
}

declare const result: unique symbol;
/**
 * A JSON Schema describing structured content of type S. The brand exists only for the checker and is
 * required, so a plain JsonSchema is not an output schema: only `outputOf` makes one.
 */
export type OutputSchema<S> = JsonSchema & { readonly [result]: S };

type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T] & string;

/**
 * The output schema of a result type, curried so the property keys are inferred:
 * `outputOf<Result>()(properties, required)`. A property that is not a field of Result fails the
 * typecheck however the object was built (literal, variable or spread); `required` may only name keys
 * that are in `properties` and that Result always has. Objects stay open (no additionalProperties:
 * false), as in VSF-026.
 */
export function outputOf<S>() {
  return <P extends Record<string, JsonSchema>>(properties: P & Record<Exclude<keyof P, keyof S>, never>, required: readonly (RequiredKeys<S> & keyof P)[]): OutputSchema<S> =>
    // The brand is type-only (declared, never emitted); this is the one place that adds it.
    ({ type: 'object', properties, required }) as JsonSchema as OutputSchema<S>;
}

type Annotations = NonNullable<ToolDef['annotations']>;
export const READ_ONLY: Annotations = { readOnlyHint: true, openWorldHint: false };
export const RUNS: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

interface Spec<I, O, S> {
  name: string;
  title: string;
  description: string;
  input: JsonSchema;
  output: OutputSchema<S>;
  annotations: Annotations;
  /** Called with arguments already validated against `input`. */
  run(args: I, ctx: ToolContext, env: ToolEnv): O | Promise<O>;
}

/** A tool with its types erased, ready for the server. */
export interface McpTool {
  readonly name: string;
  readonly output: JsonSchema;
  toDef(env: ToolEnv): ToolDef;
}

const text = (value: object): string => JSON.stringify(value);

/** Success: structured content plus the same JSON as text (spec guidance for older clients). */
function ok(value: object, extra: readonly ToolContent[] = []): ToolResult {
  return { content: [...extra, { type: 'text', text: text(value) }], structuredContent: { ...value } };
}

/** Error: JSON text only; clients validate structuredContent against outputSchema even on errors (VSF-026). */
export function fail(e: unknown): ToolResult {
  const error = e instanceof AgentError ? { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } : { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) };
  return { isError: true, content: [{ type: 'text', text: text(error) }] };
}

/** A tool whose result is its structured content. */
export function defineTool<I, O extends object>(spec: Spec<I, O, O>): McpTool;
/** A tool that presents its result differently, e.g. extra image content next to the structured part. */
export function defineTool<I, O extends object, S extends object>(spec: Spec<I, O, S> & { present(value: O): { structured: S; content?: ToolContent[] } }): McpTool;
export function defineTool<I, O extends object, S extends object>(spec: Spec<I, O, S> & { present?(value: O): { structured: S; content?: ToolContent[] } }): McpTool {
  return {
    name: spec.name,
    output: spec.output,
    toDef: (env) => ({
      name: spec.name,
      title: spec.title,
      description: spec.description,
      inputSchema: spec.input,
      outputSchema: spec.output,
      annotations: spec.annotations,
      run: async (args, ctx) => {
        try {
          // `args` matched `input` before this runs (McpCore validates), which makes this one cast sound.
          const value = await spec.run(args as I, ctx, env);
          if (!spec.present) return ok(value);
          const shown = spec.present(value);
          return ok(shown.structured, shown.content);
        } catch (e) {
          return fail(e);
        }
      },
    }),
  };
}
