// The MCP tool registry (VSF-043): every tool is one module with its input and output schema; the output
// schema is typed against the tool's result. The @ts-expect-error lines are the compile-time proof
// (npm run typecheck fails if any of them stops being an error).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { CancelResult } from '../../../src/agent/types.ts';
import type { JsonSchema } from '../../../src/mcp/jsonSchema.ts';
import { outputOf, type OutputSchema } from '../../../src/mcp/tool.ts';
import { TOOLS } from '../../../src/mcp/tools/index.ts';

const s = { type: 'string' } as const;

test('typed output schemas reject unknown properties and optional fields marked required', () => {
  // @ts-expect-error `notAField` is not a field of CancelResult
  outputOf<CancelResult>()({ runId: s, notAField: s }, ['runId']);
  // @ts-expect-error `reason` is optional in CancelResult, so it cannot be required
  outputOf<CancelResult>()({ runId: s, reason: s }, ['runId', 'reason']);
  assert.deepEqual(outputOf<CancelResult>()({ runId: s }, ['runId']), { type: 'object', properties: { runId: s }, required: ['runId'] });
});

test('the check also holds for variables and spreads, a required key must be a property, and a plain schema is no output schema', () => {
  const withExtra = { runId: s, notAField: s };
  // @ts-expect-error extra key through a variable
  outputOf<CancelResult>()(withExtra, ['runId']);
  // @ts-expect-error extra key through a spread
  outputOf<CancelResult>()({ ...withExtra }, ['runId']);
  // @ts-expect-error `cancelled` is required but not among the properties
  outputOf<CancelResult>()({ runId: s }, ['runId', 'cancelled']);
  // @ts-expect-error a JsonSchema not made by outputOf is not an OutputSchema
  const plain: OutputSchema<CancelResult> = { type: 'object' };
  assert.ok(plain);
});

/** Every `required` key of an object schema is one of its `properties`, at every level. */
function requiredAreProperties(schema: JsonSchema, path: string): string[] {
  const problems: string[] = [];
  if (schema.type === 'object' && schema.properties) {
    for (const k of schema.required ?? []) if (!(k in schema.properties)) problems.push(`${path}.${k}`);
    for (const [k, v] of Object.entries(schema.properties)) problems.push(...requiredAreProperties(v, `${path}.${k}`));
  }
  if (schema.items) problems.push(...requiredAreProperties(schema.items, `${path}[]`));
  for (const s2 of schema.anyOf ?? []) problems.push(...requiredAreProperties(s2, path));
  return problems;
}

test('in every output schema, nested parts included, each required key is a property', () => {
  for (const t of TOOLS) assert.deepEqual(requiredAreProperties(t.output, t.name), []);
});

test('every module in src/mcp/tools is registered once, with an object output schema', () => {
  const files = readdirSync(new URL('../../../src/mcp/tools/', import.meta.url)).filter((f) => f.endsWith('.ts') && f !== 'index.ts' && f !== 'parts.ts');
  assert.equal(TOOLS.length, files.length, 'one index line per tool module');
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length, 'names are unique');
  for (const t of TOOLS) assert.equal(t.output.type, 'object', t.name);
});
