// Type guards for values read back from storage (workspace state may hold data from an older version
// or a hand edit). Pure; no vscode imports.

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** `v` if it is a string array, else `fallback`. */
export const stringArrayOr = <T>(v: unknown, fallback: T): string[] | T => (isStringArray(v) ? v : fallback);

/** True when every listed key of `v` holds a string. */
export const hasStrings = (v: unknown, ...keys: string[]): v is Record<string, unknown> => isRecord(v) && keys.every((k) => typeof v[k] === 'string');
