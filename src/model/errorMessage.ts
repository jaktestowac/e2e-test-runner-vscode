// Text of anything thrown or rejected. Code may throw non-Errors (strings, objects, undefined); reading
// `(e as Error).message` on those gives undefined, which once made a failed listing look successful.

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === 'string') return e || 'unknown error';
  if (e && typeof e === 'object' && 'message' in e && typeof e.message === 'string' && e.message) return e.message;
  try {
    const json = JSON.stringify(e);
    if (json !== undefined && json !== '{}') return json;
  } catch {
    // circular or BigInt: fall through
  }
  return String(e ?? 'unknown error');
}
