// The subset of JSON Schema the agent tools use, and a validator for exactly that subset. The schemas
// are sent to clients in tools/list and checked on every tools/call, so arguments match the types the
// service expects. No dependencies (ADR 0002: the official SDK + zod made the bundle 1.4 MB).

export interface JsonSchema {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: readonly (string | number)[];
  const?: string | number | boolean;
  minItems?: number;
  minLength?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  anyOf?: readonly JsonSchema[];
}

const typeOk = (type: JsonSchema['type'], v: unknown): boolean => {
  switch (type) {
    case undefined:
      return true;
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    case 'array':
      return Array.isArray(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    default:
      return typeof v === type;
  }
};

/** The first problem with `value`, or undefined when it matches. */
export function validate(schema: JsonSchema, value: unknown, path = 'arguments'): string | undefined {
  if (schema.anyOf) {
    const problems = schema.anyOf.map((s) => validate(s, value, path));
    if (problems.some((p) => p === undefined)) return undefined;
    return `${path} matches none of the allowed shapes (${problems.join(' | ')})`;
  }
  if (!typeOk(schema.type, value)) return `${path} must be ${schema.type === 'integer' ? 'an integer' : `of type ${schema.type}`}`;
  if (schema.const !== undefined && value !== schema.const) return `${path} must be ${JSON.stringify(schema.const)}`;
  if (schema.enum && !schema.enum.includes(value as string | number)) return `${path} must be one of ${schema.enum.join(', ')}`;
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} must be >= ${schema.minimum}`;
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return `${path} must be > ${schema.exclusiveMinimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} must be <= ${schema.maximum}`;
  }
  if (typeof value === 'string' && schema.minLength !== undefined && value.length < schema.minLength) return `${path} must not be empty`;
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${path} needs at least ${schema.minItems} item(s)`;
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const p = validate(schema.items, value[i], `${path}[${i}]`);
        if (p) return p;
      }
    }
  }
  if (schema.type === 'object' && typeof value === 'object' && value !== null) {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (obj[key] === undefined) return `${path}.${key} is required`;
    for (const [key, v] of Object.entries(obj)) {
      const sub = schema.properties?.[key];
      if (!sub) {
        if (schema.additionalProperties === false) return `${path}.${key} is not a known argument`;
        continue;
      }
      if (v === undefined) continue;
      const p = validate(sub, v, `${path}.${key}`);
      if (p) return p;
    }
  }
  return undefined;
}

// ---- builders (keep the tool definitions short) ----

export const str = (description?: string): JsonSchema => ({ type: 'string', minLength: 1, ...(description ? { description } : {}) });
export const bool = (description?: string): JsonSchema => ({ type: 'boolean', ...(description ? { description } : {}) });
export const int = (min: number, max?: number, description?: string): JsonSchema => ({ type: 'integer', minimum: min, ...(max !== undefined ? { maximum: max } : {}), ...(description ? { description } : {}) });
export const array = (items: JsonSchema, minItems?: number, description?: string): JsonSchema => ({ type: 'array', items, ...(minItems !== undefined ? { minItems } : {}), ...(description ? { description } : {}) });

export function object(properties: Record<string, JsonSchema>, required: readonly string[] = [], description?: string): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false, ...(description ? { description } : {}) };
}
