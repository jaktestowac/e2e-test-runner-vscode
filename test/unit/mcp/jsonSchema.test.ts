import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { array, int, object, str, validate, type JsonSchema } from '../../../src/mcp/jsonSchema.ts';

test('src/mcp stays dependency-free: only relative and node: imports (ADR 0002 transport, VSF-026 AC4)', () => {
  const dir = new URL('../../../src/mcp/', import.meta.url);
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const text = readFileSync(new URL(name, dir), 'utf8');
    for (const m of text.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)) assert.ok(m[1]!.startsWith('.') || m[1]!.startsWith('node:'), `${name} imports ${m[1]}`);
  }
});

const schema = object({ name: str(), count: int(1, 10), tags: array(str(), 1), mode: { type: 'string', enum: ['a', 'b'] } }, ['name']);

test('accepts matching values and absent optional fields', () => {
  assert.equal(validate(schema, { name: 'x' }), undefined);
  assert.equal(validate(schema, { name: 'x', count: 10, tags: ['t'], mode: 'b' }), undefined);
});

test('reports the first problem with a path', () => {
  assert.equal(validate(schema, {}), 'arguments.name is required');
  assert.equal(validate(schema, { name: '' }), 'arguments.name must not be empty');
  assert.equal(validate(schema, { name: 'x', count: 1.5 }), 'arguments.count must be an integer');
  assert.equal(validate(schema, { name: 'x', count: 11 }), 'arguments.count must be <= 10');
  assert.equal(validate(schema, { name: 'x', tags: [] }), 'arguments.tags needs at least 1 item(s)');
  assert.equal(validate(schema, { name: 'x', tags: [3] }), 'arguments.tags[0] must be of type string');
  assert.equal(validate(schema, { name: 'x', mode: 'c' }), 'arguments.mode must be one of a, b');
  assert.equal(validate(schema, { name: 'x', extra: 1 }), 'arguments.extra is not a known argument');
  assert.equal(validate(schema, 'x'), 'arguments must be of type object');
});

test('anyOf accepts any one shape; const and exclusiveMinimum hold', () => {
  const s: JsonSchema = { anyOf: [object({ ids: array(str(), 1) }, ['ids']), object({ all: { type: 'boolean', const: true } }, ['all'])] };
  assert.equal(validate(s, { ids: ['a'] }), undefined);
  assert.equal(validate(s, { all: true }), undefined);
  assert.match(validate(s, { all: false }) ?? '', /matches none/);
  assert.equal(validate({ type: 'number', exclusiveMinimum: 0 }, 0), 'arguments must be > 0');
});
