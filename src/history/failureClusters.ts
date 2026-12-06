// Failure clusters (VSF-029): failures of one run grouped by cause, so 30 failures with one cause read
// as one item. A message is normalized (values that change from run to run are replaced) and grouped
// with its error code. Pure; shared by the agent server and, later, the VS Code run report (P6) and
// cross-run search (VSF-041). No vscode imports.

/** Lines that report the value seen at run time ("observed:", "Received string:"); they differ between failures with one cause. */
const OBSERVED = /^\s*(observed|actual|received)\b[^:\n]{0,20}:/i;
/** Lines that say what was looked for or expected ("locator:", "Expected string:", a locator call). */
const KEPT = /^\s*(locator|expected|selector)\b[^:\n]{0,20}:|\b(locator|getBy[A-Z]\w*)\(/i;
/** A new labelled line ("Call log:", "expected: …"), which ends a multi-line observed value. */
const LABEL = /^\s*[A-Za-z][\w .-]{0,30}:(\s|$)/;
/** Stack frames: they name the test file, so they would split one cause into one cluster per test. */
const STACK = /^\s*at\s/;

/** Values in any line: ids, hashes, timestamps, hex numbers. */
function commonValues(line: string): string {
  return line
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?/g, '<time>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '<hash>');
}

/** A quoted value is dynamic when it holds a digit, whitespace, @ or is long; short words ('email', '#submit') stay. */
const quoted = (q: string): string => (/[\d\s@]/.test(q.slice(1, -1)) || q.length > 32 ? '<str>' : q);

function normalizeLine(line: string): string {
  if (KEPT.test(line)) {
    // What was looked for stays, except numbers of 3+ digits (#row-1842) and the common values.
    return commonValues(line).replace(/\d{3,}/g, '<n>').replace(/\s+/g, ' ').trim();
  }
  return commonValues(line)
    .replace(/"[^"\n]*"|(?<!\w)'[^'\n]*'|`[^`\n]*`/g, quoted)
    .replace(/\b\d+(?:\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The message without the values that change between failures with the same cause. */
export function normalizeError(message: string | undefined): string {
  if (!message || !message.trim()) return '(no error message)';
  const out: string[] = [];
  let inObserved = false;
  for (const line of message.split(/\r\n|\r|\n/)) {
    if (OBSERVED.test(line)) {
      inObserved = true;
      continue;
    }
    // A multi-line observed value ends at the next labelled or kept line.
    if (inObserved && !LABEL.test(line) && !KEPT.test(line)) continue;
    inObserved = false;
    if (!line.trim() || STACK.test(line)) continue;
    out.push(normalizeLine(line));
  }
  return out.length > 0 ? out.join('\n') : '(no error message)';
}

export interface ClusterInput {
  errorCode?: string | undefined;
  message?: string | undefined;
}

export interface Cluster<T> {
  code?: string;
  normalized: string;
  members: T[];
}

/** Groups by error code + normalized message; largest first, then in order of first appearance. Nothing is dropped. */
export function clusterFailures<T extends ClusterInput>(items: readonly T[]): Cluster<T>[] {
  const byKey = new Map<string, Cluster<T>>();
  for (const item of items) {
    const normalized = normalizeError(item.message);
    const key = `${item.errorCode ?? ''}\u0000${normalized}`;
    let c = byKey.get(key);
    if (!c) {
      c = { ...(item.errorCode ? { code: item.errorCode } : {}), normalized, members: [] };
      byKey.set(key, c);
    }
    c.members.push(item);
  }
  return [...byKey.values()].map((c, i) => ({ c, i })).sort((a, b) => b.c.members.length - a.c.members.length || a.i - b.i).map(({ c }) => c);
}
