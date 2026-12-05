// Validates `e2e list --reporter json` output for e2e 0.26.x and normalizes it (ADR 0001, SPIKE-01).
// Shape: { pairs: ListedPair[] }. Unknown extra fields are ignored; missing or mistyped required
// fields reject the whole listing, so a changed contract can never produce a half-right tree.
import { variantId } from '../../../model/ids.ts';
import type { Disposition, ProjectId, TestVariant, VariantKind } from '../../../model/types.ts';

export class ContractError extends Error {
  constructor(message: string) {
    super(`e2e list output did not match the 0.26 contract: ${message}`);
    this.name = 'ContractError';
  }
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function str(o: Json, key: string, at: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw new ContractError(`${at}.${key} must be a string`);
  return v;
}

function optStr(o: Json, key: string, at: string): string | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ContractError(`${at}.${key} must be a string when present`);
  return v;
}

function oneOf<T extends string>(o: Json, key: string, allowed: readonly T[], at: string): T {
  const v = str(o, key, at);
  if (!(allowed as readonly string[]).includes(v)) throw new ContractError(`${at}.${key} is "${v}", expected one of ${allowed.join(', ')}`);
  return v as T;
}

export function parseListOutput(stdout: string, project: ProjectId): TestVariant[] {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch (e) {
    throw new ContractError(`not JSON (${(e as Error).message})`);
  }
  if (!isObject(doc) || !Array.isArray(doc['pairs'])) throw new ContractError('top level must be { pairs: [...] }');

  const seen = new Set<string>();
  return doc['pairs'].map((raw, i): TestVariant => {
    const at = `pairs[${i}]`;
    if (!isObject(raw)) throw new ContractError(`${at} must be an object`);
    const frameworkId = str(raw, 'id', at);
    if (!/^[0-9a-f]{64}$/.test(frameworkId)) throw new ContractError(`${at}.id is not a sha256 hex id`);
    if (seen.has(frameworkId)) throw new ContractError(`${at}.id is duplicated`);
    seen.add(frameworkId);

    const titlePath = raw['titlePath'];
    if (!isStringArray(titlePath) || titlePath.length === 0) throw new ContractError(`${at}.titlePath must be a non-empty string array`);
    const tags = raw['tags'] ?? [];
    if (!isStringArray(tags)) throw new ContractError(`${at}.tags must be a string array`);
    const sessions = raw['sessions'] ?? [];
    if (!isStringArray(sessions)) throw new ContractError(`${at}.sessions must be a string array`);

    const variant: TestVariant = {
      id: variantId(project, frameworkId),
      frameworkId,
      projectId: project,
      file: str(raw, 'file', at),
      titlePath,
      target: str(raw, 'target', at),
      agent: str(raw, 'agent', at),
      kind: oneOf<VariantKind>(raw, 'kind', ['test', 'setup'], at),
      tags,
      disposition: oneOf<Disposition>(raw, 'disposition', ['run', 'skip', 'filtered'], at),
      sessions,
    };

    const source = raw['source'];
    if (source !== undefined) {
      if (!isObject(source)) throw new ContractError(`${at}.source must be an object`);
      const line = source['line'];
      const column = source['column'];
      // e2e positions are 1-based (SPIKE-01); VS Code wants 0-based.
      if (!Number.isInteger(line) || (line as number) < 1) throw new ContractError(`${at}.source.line must be a positive integer`);
      if (!Number.isInteger(column) || (column as number) < 1) throw new ContractError(`${at}.source.column must be a positive integer`);
      variant.source = { file: str(source, 'file', `${at}.source`), line: (line as number) - 1, column: (column as number) - 1 };
    }
    const reason = optStr(raw, 'reason', at);
    if (reason !== undefined) variant.reason = reason;
    const serialId = optStr(raw, 'serialId', at);
    if (serialId !== undefined) variant.serialId = serialId;
    const session = optStr(raw, 'session', at);
    if (session !== undefined) variant.session = session;
    return variant;
  });
}
